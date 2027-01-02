import { open, realpath, stat } from "node:fs/promises"
import { basename, extname, isAbsolute, join, relative } from "node:path"

import { RequestContextError } from "../app-runtime"
import { requestScoped } from "../runtime/request-scope"

import { bootstrapAgentWorkspace } from "./bootstrap-agent-workspace"
import {
  AGENT_WORKSPACE_DIRECTORY,
  isWorkspaceContractTopLevelName,
} from "./workspace-contract"
import { createLocalWorkspaceFS } from "./workspace-fs"

import type { AppRuntimeContext } from "../app-runtime"
import type { WorkspaceFS } from "./workspace-fs"
import type {
  WorkspaceFileResponse,
  WorkspaceTreeNode,
  WorkspaceTreeResponse,
} from "@workspace/pi-protocol/chat-protocol"

const WORKSPACE_PREVIEW_MAX_BYTES = 256 * 1024
const BINARY_SAMPLE_BYTES = 8 * 1024
const SANDBOX_BOOTSTRAP_TTL_MS = 30_000
const SANDBOX_BOOTSTRAP_MAX_ENTRIES = 256
const IN_FLIGHT_BOOTSTRAP_KEY = Symbol("fleet-pi.in-flight-workspace-bootstrap")

type BootstrapHealth = Awaited<ReturnType<typeof bootstrapAgentWorkspace>>

const workspaceFSBootstrapKeys = new WeakMap<WorkspaceFS, string>()
const sandboxBootstrapCache = new Map<
  string,
  {
    expiresAt: number
    health: BootstrapHealth
  }
>()
const untaggedSandboxBootstrapCache = new WeakMap<
  WorkspaceFS,
  {
    expiresAt: number
    health: BootstrapHealth
  }
>()

/**
 * Tags a freshly constructed remote `WorkspaceFS` wrapper with a stable cache
 * identity (e.g. user + sandbox + workspaceRoot) so repeated requests share the
 * bounded TTL bootstrap cache instead of missing on per-request wrapper objects.
 */
export function bindWorkspaceFSBootstrapKey(
  fs: WorkspaceFS,
  cacheKey: string
): WorkspaceFS {
  workspaceFSBootstrapKeys.set(fs, cacheKey)
  return fs
}

export function clearSandboxBootstrapCacheForTests(): void {
  sandboxBootstrapCache.clear()
}

function readCachedBootstrap(
  cacheKey: string,
  now: number
): BootstrapHealth | undefined {
  const cached = sandboxBootstrapCache.get(cacheKey)
  if (!cached) return undefined
  if (now >= cached.expiresAt) {
    sandboxBootstrapCache.delete(cacheKey)
    return undefined
  }
  // Refresh LRU recency.
  sandboxBootstrapCache.delete(cacheKey)
  sandboxBootstrapCache.set(cacheKey, cached)
  return cached.health
}

function writeCachedBootstrap(
  cacheKey: string,
  health: BootstrapHealth,
  now: number
): void {
  if (!health.workspace.available) {
    sandboxBootstrapCache.delete(cacheKey)
    return
  }
  sandboxBootstrapCache.delete(cacheKey)
  if (sandboxBootstrapCache.size >= SANDBOX_BOOTSTRAP_MAX_ENTRIES) {
    // Evict expired entries first, then the least-recently-used key.
    for (const [key, entry] of sandboxBootstrapCache) {
      if (now >= entry.expiresAt) sandboxBootstrapCache.delete(key)
    }
    if (sandboxBootstrapCache.size >= SANDBOX_BOOTSTRAP_MAX_ENTRIES) {
      const oldest = sandboxBootstrapCache.keys().next().value
      if (oldest !== undefined) sandboxBootstrapCache.delete(oldest)
    }
  }
  sandboxBootstrapCache.set(cacheKey, {
    expiresAt: now + SANDBOX_BOOTSTRAP_TTL_MS,
    health,
  })
}

export async function ensureAgentWorkspace(context: AppRuntimeContext) {
  const fs = context.workspaceFS
  if (!fs) {
    return bootstrapAgentWorkspace(context)
  }
  const now = Date.now()
  const cacheKey = workspaceFSBootstrapKeys.get(fs)
  if (cacheKey) {
    const cached = readCachedBootstrap(cacheKey, now)
    if (cached) return cached

    // Coalesce concurrent calls within the same Worker request scope without
    // sharing pending I/O promises across separate Worker requests.
    const inFlight = requestScoped(
      IN_FLIGHT_BOOTSTRAP_KEY,
      () => new Map<string, Promise<BootstrapHealth>>()
    )
    const pending = inFlight?.get(cacheKey)
    if (pending) return pending

    const work = bootstrapAgentWorkspace(context)
      .then((health) => {
        writeCachedBootstrap(cacheKey, health, Date.now())
        return health
      })
      .finally(() => {
        if (inFlight?.get(cacheKey) === work) {
          inFlight.delete(cacheKey)
        }
      })
    inFlight?.set(cacheKey, work)
    return work
  }

  const cached = untaggedSandboxBootstrapCache.get(fs)
  if (cached && now < cached.expiresAt) {
    return cached.health
  }
  const health = await bootstrapAgentWorkspace(context)
  if (health.workspace.available) {
    untaggedSandboxBootstrapCache.set(fs, {
      expiresAt: Date.now() + SANDBOX_BOOTSTRAP_TTL_MS,
      health,
    })
  } else {
    untaggedSandboxBootstrapCache.delete(fs)
  }
  return health
}

export async function loadAgentWorkspaceTree(
  context: AppRuntimeContext
): Promise<WorkspaceTreeResponse> {
  const health = await ensureAgentWorkspace(context)
  const diagnostics = collectWorkspaceMessages(health)

  if (!health.workspace.available) {
    throw new RequestContextError("Workspace is unavailable.", 503)
  }

  const fs = context.workspaceFS ?? createLocalWorkspaceFS()

  await fs.access(context.workspaceRoot)

  const { listingRoot, droppedNames } = await resolveWorkspaceListingRoot(
    fs,
    context.workspaceRoot
  )

  const nodes = await readTreeChildrenViaFS(fs, listingRoot, listingRoot, {
    filterTopLevel: true,
  })

  const treeDiagnostics = [...diagnostics]
  if (droppedNames.length > 0) {
    treeDiagnostics.push(
      `Dropped non-workspace entries: ${droppedNames.join(", ")}`
    )
  }
  if (listingRoot !== context.workspaceRoot) {
    treeDiagnostics.push(
      "Re-rooted workspace tree to nested agent-workspace/ (polluted volume)."
    )
  }

  return {
    root: AGENT_WORKSPACE_DIRECTORY,
    nodes,
    diagnostics: treeDiagnostics,
  }
}

export async function loadAgentWorkspaceFile(
  context: AppRuntimeContext,
  filePath: string | null
): Promise<WorkspaceFileResponse> {
  const health = await ensureAgentWorkspace(context)
  if (!health.workspace.available) {
    throw new WorkspaceFileError("Workspace is unavailable.", 503)
  }

  if (context.workspaceFS) {
    return loadWorkspaceFileViaFS(context, filePath)
  }

  const previewFile = await resolveWorkspacePreviewFile(context, filePath)
  const { fileHandle, listingRoot } = previewFile

  try {
    const fileStats = await fileHandle.stat()
    if (!fileStats.isFile()) {
      throw new WorkspaceFileError("Workspace path is not a file.", 400)
    }

    const baseResponse = {
      path: toLogicalWorkspacePath(listingRoot, previewFile.resolvedPath),
      name: basename(previewFile.resolvedPath),
      size: fileStats.size,
    }

    if (fileStats.size > WORKSPACE_PREVIEW_MAX_BYTES) {
      return {
        ...baseResponse,
        content: "",
        mediaType: "text/plain",
        status: "too-large",
      }
    }

    // Read file content first to check for binary
    const buffer = await fileHandle.readFile()

    // Check if file is binary by examining the buffer
    const bytesToCheck = Math.min(buffer.length, BINARY_SAMPLE_BYTES)
    const isBinary = buffer.subarray(0, bytesToCheck).includes(0)

    if (isBinary) {
      return {
        ...baseResponse,
        content: "",
        mediaType: "application/octet-stream",
        status: "unsupported",
      }
    }

    const content = buffer.toString("utf8")
    return {
      ...baseResponse,
      content,
      mediaType: getWorkspaceMediaType(previewFile.resolvedPath),
      status: "ok",
    }
  } finally {
    await fileHandle.close()
  }
}

async function loadWorkspaceFileViaFS(
  context: AppRuntimeContext,
  filePath: string | null
): Promise<WorkspaceFileResponse> {
  if (!filePath) {
    throw new WorkspaceFileError("Missing workspace file path.", 400)
  }
  if (isAbsolute(filePath)) {
    throw new WorkspaceFileError(
      "Workspace file path must be project-relative.",
      400
    )
  }
  if (
    filePath !== AGENT_WORKSPACE_DIRECTORY &&
    !filePath.startsWith(`${AGENT_WORKSPACE_DIRECTORY}/`)
  ) {
    throw new WorkspaceFileError(
      "Workspace file path is outside agent-workspace.",
      403
    )
  }
  if (hasUnsafeWorkspacePathSegments(filePath)) {
    throw new WorkspaceFileError(
      "Workspace file path is outside agent-workspace.",
      403
    )
  }

  const fs = context.workspaceFS!
  const { listingRoot } = await resolveWorkspaceListingRoot(
    fs,
    context.workspaceRoot
  )
  const resolvedPath = resolveWorkspacePath(filePath, listingRoot)
  const fileStat = await statWorkspaceFile(fs, resolvedPath)

  if (fs.realpath) {
    let realListingRoot: string
    let realTarget: string
    try {
      ;[realListingRoot, realTarget] = await Promise.all([
        fs.realpath(listingRoot),
        fs.realpath(resolvedPath),
      ])
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        throw new WorkspaceFileError("Workspace file was not found.", 404)
      }
      throw new WorkspaceFileError("Failed to access workspace file.", 500)
    }
    if (!isPathInside(realListingRoot, realTarget)) {
      throw new WorkspaceFileError(
        "Workspace file path escapes agent-workspace.",
        403
      )
    }
  }

  const relativePath = toLogicalWorkspacePath(listingRoot, resolvedPath)
  const size = fileStat.size ?? 0

  if (size > WORKSPACE_PREVIEW_MAX_BYTES) {
    return {
      path: relativePath,
      name: basename(resolvedPath),
      content: "",
      mediaType: "text/plain",
      size,
      status: "too-large",
    }
  }

  const content = await fs.readFile(resolvedPath, "utf8")
  const buffer = Buffer.from(content, "utf8")
  const bytesToCheck = Math.min(buffer.length, BINARY_SAMPLE_BYTES)
  const isBinary = buffer.subarray(0, bytesToCheck).includes(0)

  if (isBinary) {
    return {
      path: relativePath,
      name: basename(resolvedPath),
      content: "",
      mediaType: "application/octet-stream",
      size,
      status: "unsupported",
    }
  }

  return {
    path: relativePath,
    name: basename(resolvedPath),
    content,
    mediaType: getWorkspaceMediaType(resolvedPath),
    size,
    status: "ok",
  }
}

async function statWorkspaceFile(fs: WorkspaceFS, resolvedPath: string) {
  try {
    const fileStat = await fs.stat(resolvedPath)
    if (!fileStat.isFile()) {
      throw new WorkspaceFileError("Workspace path is not a file.", 400)
    }
    return fileStat
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      throw new WorkspaceFileError("Workspace file was not found.", 404)
    }
    if (error instanceof WorkspaceFileError) throw error
    throw new WorkspaceFileError("Failed to access workspace file.", 500)
  }
}

function hasUnsafeWorkspacePathSegments(filePath: string) {
  return filePath.split("/").some((part) => part === "." || part === "..")
}

async function pathExists(fs: WorkspaceFS, path: string): Promise<boolean> {
  try {
    await fs.access(path)
    return true
  } catch {
    return false
  }
}

async function resolveWorkspaceListingRoot(
  fs: WorkspaceFS,
  workspaceRoot: string
): Promise<{ listingRoot: string; droppedNames: Array<string> }> {
  const hasRootManifest = await pathExists(fs, `${workspaceRoot}/manifest.json`)
  const hasNestedManifest = await pathExists(
    fs,
    `${workspaceRoot}/agent-workspace/manifest.json`
  )

  const entries = await fs.readdir(workspaceRoot)
  const entryNames = entries.map((entry) => entry.name)
  const foreignNames = entryNames
    .filter(
      (name) =>
        name !== AGENT_WORKSPACE_DIRECTORY &&
        !isWorkspaceContractTopLevelName(name)
    )
    .sort((left, right) => left.localeCompare(right))

  // Prefer a nested real workspace when the volume root is polluted
  // (even if bootstrap already wrote a root manifest.json).
  if (hasNestedManifest && (foreignNames.length > 0 || !hasRootManifest)) {
    return {
      listingRoot: `${workspaceRoot}/agent-workspace`,
      droppedNames: [],
    }
  }

  return { listingRoot: workspaceRoot, droppedNames: foreignNames }
}

async function readTreeChildrenViaFS(
  fs: WorkspaceFS,
  workspaceRoot: string,
  directory: string,
  options?: { filterTopLevel?: boolean }
): Promise<Array<WorkspaceTreeNode>> {
  const entries = await fs.readdir(directory)
  const sorted = entries.sort((left, right) => {
    if (left.isDirectory() !== right.isDirectory()) {
      return left.isDirectory() ? -1 : 1
    }
    return left.name.localeCompare(right.name)
  })

  const filtered =
    options?.filterTopLevel && directory === workspaceRoot
      ? sorted.filter((entry) => isWorkspaceContractTopLevelName(entry.name))
      : sorted

  return Promise.all(
    filtered.map(async (entry) => {
      const path = `${directory}/${entry.name}`
      const relativePath = `${AGENT_WORKSPACE_DIRECTORY}${path.substring(workspaceRoot.length)}`
      if (!entry.isDirectory()) {
        return {
          name: entry.name,
          path: relativePath,
          type: "file" as const,
        }
      }

      return {
        name: entry.name,
        path: relativePath,
        type: "directory" as const,
        children: await readTreeChildrenViaFS(fs, workspaceRoot, path),
      }
    })
  )
}

function collectWorkspaceMessages(
  health: Awaited<ReturnType<typeof bootstrapAgentWorkspace>>
) {
  return [
    ...health.warnings,
    ...health.diagnostics.map((diagnostic) => diagnostic.message),
  ]
}

function toLogicalWorkspacePath(listingRoot: string, absolutePath: string) {
  const relativePath = relative(listingRoot, absolutePath)
  if (!relativePath || relativePath === ".") {
    return AGENT_WORKSPACE_DIRECTORY
  }
  return `${AGENT_WORKSPACE_DIRECTORY}/${relativePath}`
}

function resolveWorkspacePath(filePath: string | null, effectiveRoot: string) {
  if (!filePath) {
    throw new WorkspaceFileError("Missing workspace file path.", 400)
  }
  if (isAbsolute(filePath)) {
    throw new WorkspaceFileError(
      "Workspace file path must be project-relative.",
      400
    )
  }
  if (
    filePath !== AGENT_WORKSPACE_DIRECTORY &&
    !filePath.startsWith(`${AGENT_WORKSPACE_DIRECTORY}/`)
  ) {
    throw new WorkspaceFileError(
      "Workspace file path is outside agent-workspace.",
      403
    )
  }
  if (hasUnsafeWorkspacePathSegments(filePath)) {
    throw new WorkspaceFileError(
      "Workspace file path is outside agent-workspace.",
      403
    )
  }

  const subPath =
    filePath === AGENT_WORKSPACE_DIRECTORY
      ? ""
      : filePath.slice(`${AGENT_WORKSPACE_DIRECTORY}/`.length)
  const resolvedPath = subPath ? join(effectiveRoot, subPath) : effectiveRoot
  const relativeToWorkspace = relative(effectiveRoot, resolvedPath)
  if (relativeToWorkspace === "") {
    throw new WorkspaceFileError(
      "Workspace path is a directory. Provide a path to a specific file.",
      400
    )
  }
  if (relativeToWorkspace.startsWith("..") || isAbsolute(relativeToWorkspace)) {
    throw new WorkspaceFileError(
      "Workspace file path is outside agent-workspace.",
      403
    )
  }

  return resolvedPath
}

async function resolveWorkspacePreviewFile(
  context: AppRuntimeContext,
  filePath: string | null
) {
  const fs = context.workspaceFS ?? createLocalWorkspaceFS()
  const { listingRoot } = await resolveWorkspaceListingRoot(
    fs,
    context.workspaceRoot
  )
  const resolvedPath = resolveWorkspacePath(filePath, listingRoot)
  const realWorkspaceRoot = await realpath(listingRoot)

  // Open the file atomically — this is the only access check we need.
  // A separate access() call before open() creates a TOCTOU race condition
  // where a symlink could be swapped between the check and the open.
  let fileHandle: Awaited<ReturnType<typeof open>>
  try {
    fileHandle = await open(resolvedPath, "r")
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      throw new WorkspaceFileError("Workspace file was not found.", 404)
    }
    if (
      isNodeError(error) &&
      (error.code === "EACCES" || error.code === "EPERM")
    ) {
      throw new WorkspaceFileError(
        "Permission denied accessing workspace file.",
        403
      )
    }
    throw new WorkspaceFileError("Failed to access workspace file.", 500)
  }
  let realPath: string

  try {
    // Get the file descriptor's real path atomically
    realPath = await realpath(resolvedPath)

    // Validate that the resolved path is still within the workspace
    if (!isPathInside(realWorkspaceRoot, realPath)) {
      throw new WorkspaceFileError(
        "Workspace file path is outside agent-workspace.",
        403
      )
    }

    // Double-check by verifying the file descriptor's stat matches
    const fileStats = await fileHandle.stat()
    const realStats = await stat(realPath)

    if (fileStats.ino !== realStats.ino || fileStats.dev !== realStats.dev) {
      throw new WorkspaceFileError(
        "Workspace file path validation failed.",
        403
      )
    }

    return { fileHandle, resolvedPath, realPath, listingRoot }
  } catch (error) {
    try {
      await fileHandle.close()
    } catch (closeError) {
      // Log close error but don't suppress the original error
      console.error(
        "Failed to close file handle during error handling:",
        closeError
      )
    }

    if (error instanceof WorkspaceFileError) {
      throw error
    }

    if (isNodeError(error)) {
      if (error.code === "ENOENT") {
        throw new WorkspaceFileError("Workspace file was not found.", 404)
      }
      if (error.code === "EACCES" || error.code === "EPERM") {
        throw new WorkspaceFileError(
          "Permission denied accessing workspace file.",
          403
        )
      }
    }

    // Always wrap unknown errors in a generic message
    throw new WorkspaceFileError("Failed to resolve workspace file.", 500)
  }
}

function getWorkspaceMediaType(
  filePath: string
): WorkspaceFileResponse["mediaType"] {
  return extname(filePath).toLowerCase() === ".md"
    ? "text/markdown"
    : "text/plain"
}

function isPathInside(parent: string, child: string) {
  const path = relative(parent, child)
  return path === "" || (!path.startsWith("..") && !isAbsolute(path))
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error
}

export class WorkspaceFileError extends RequestContextError {}
