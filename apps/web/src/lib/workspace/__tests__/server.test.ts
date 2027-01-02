import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { WorkspaceFileResponseSchema } from "@workspace/pi-protocol/chat-protocol.zod"

import {
  bindWorkspaceFSBootstrapKey,
  clearSandboxBootstrapCacheForTests,
  ensureAgentWorkspace,
  loadAgentWorkspaceFile,
  loadAgentWorkspaceTree,
} from "../server"

import type { AppRuntimeContext } from "../../app-runtime"
import type { WorkspaceFS } from "../workspace-fs"

const roots = new Set<string>()

afterEach(() => {
  clearSandboxBootstrapCacheForTests()
  for (const root of roots) {
    rmSync(root, { force: true, recursive: true })
  }
  roots.clear()
})

function createWorkspaceContext(): AppRuntimeContext {
  const projectRoot = mkdtempSync(join(tmpdir(), "fleet-pi-workspace-"))
  roots.add(projectRoot)

  return {
    projectRoot,
    workspaceRoot: join(projectRoot, "agent-workspace"),
  }
}

describe("workspace server", () => {
  it("seeds the typed workspace contract inside the selected project root", async () => {
    const context = createWorkspaceContext()
    const tree = await loadAgentWorkspaceTree(context)

    expect(tree.root).toBe("agent-workspace")
    expect(
      tree.nodes.some((node) => node.path === "agent-workspace/instructions")
    ).toBe(true)
    expect(
      tree.nodes.some((node) => node.path === "agent-workspace/system")
    ).toBe(true)
  })

  it("reads workspace files using project-relative agent-workspace paths", async () => {
    const context = createWorkspaceContext()
    const file = await loadAgentWorkspaceFile(
      context,
      "agent-workspace/system/tool-policy.md"
    )

    expect(file.path).toBe("agent-workspace/system/tool-policy.md")
    expect(file.name).toBe("tool-policy.md")
    expect(file.mediaType).toBe("text/markdown")
    expect(file.status).toBe("ok")
    expect(file.content).toContain("# Tool Policy")
  })

  it("rejects absolute paths", async () => {
    const context = createWorkspaceContext()

    await expect(
      loadAgentWorkspaceFile(
        context,
        join(context.workspaceRoot, "instructions")
      )
    ).rejects.toMatchObject({ status: 400 })
  })

  it("filters foreign top-level entries from a polluted workspace root", async () => {
    const context = createWorkspaceContext()
    await loadAgentWorkspaceTree(context)

    mkdirSync(join(context.workspaceRoot, "apps"), { recursive: true })
    mkdirSync(join(context.workspaceRoot, "packages"), { recursive: true })
    writeFileSync(join(context.workspaceRoot, "package.json"), "{}")

    const tree = await loadAgentWorkspaceTree(context)
    const names = tree.nodes.map((node) => node.name)

    expect(names).not.toContain("apps")
    expect(names).not.toContain("packages")
    expect(names).not.toContain("package.json")
    expect(names).toContain("instructions")
    expect(names).toContain("system")
    expect(
      tree.diagnostics.some((message) =>
        message.includes("Dropped non-workspace entries")
      )
    ).toBe(true)
  })

  it("re-roots the tree when nested agent-workspace holds the manifest", async () => {
    const context = createWorkspaceContext()
    await loadAgentWorkspaceTree(context)

    const nested = join(context.workspaceRoot, "agent-workspace")
    mkdirSync(join(nested, "memory"), { recursive: true })
    writeFileSync(
      join(nested, "manifest.json"),
      JSON.stringify({ version: 1, workspaceRoot: "agent-workspace" })
    )
    mkdirSync(join(context.workspaceRoot, "apps"), { recursive: true })
    writeFileSync(join(context.workspaceRoot, "package.json"), "{}")

    const tree = await loadAgentWorkspaceTree(context)
    const names = tree.nodes.map((node) => node.name)

    expect(names).toContain("memory")
    expect(names).toContain("manifest.json")
    expect(names).not.toContain("apps")
    expect(names).not.toContain("package.json")
    expect(
      tree.diagnostics.some((message) => message.includes("Re-rooted"))
    ).toBe(true)

    writeFileSync(join(nested, "memory", "nested-note.md"), "nested wins\n")
    const file = await loadAgentWorkspaceFile(
      context,
      "agent-workspace/memory/nested-note.md"
    )
    expect(file.content).toBe("nested wins\n")
    expect(file.path).toBe("agent-workspace/memory/nested-note.md")
  })

  it("rejects traversal paths", async () => {
    const context = createWorkspaceContext()

    await expect(
      loadAgentWorkspaceFile(context, "agent-workspace/../package.json")
    ).rejects.toMatchObject({ status: 403 })
  })

  it("rejects traversal paths when using a sandbox workspace filesystem", async () => {
    const context = createWorkspaceContext()
    context.workspaceFS = {
      access: () => Promise.resolve(),
      mkdir: () => Promise.resolve(),
      readFile: () => Promise.resolve("secret"),
      readdir: () => Promise.resolve([]),
      stat: (absolutePath) =>
        Promise.resolve({
          isDirectory: () => absolutePath === context.workspaceRoot,
          isFile: () => absolutePath !== context.workspaceRoot,
        }),
      writeFile: () => Promise.resolve(),
    }

    await expect(
      loadAgentWorkspaceFile(context, "agent-workspace/../.fleet/session.jsonl")
    ).rejects.toMatchObject({ status: 403 })
  })

  it("rejects directories", async () => {
    const context = createWorkspaceContext()

    await expect(
      loadAgentWorkspaceFile(context, "agent-workspace/instructions")
    ).rejects.toMatchObject({ status: 400 })
  })

  it("reports missing files explicitly", async () => {
    const context = createWorkspaceContext()

    await expect(
      loadAgentWorkspaceFile(context, "agent-workspace/instructions/missing.md")
    ).rejects.toMatchObject({ status: 404 })
  })

  it("rejects symlinks that resolve outside the workspace", async () => {
    const context = createWorkspaceContext()
    await loadAgentWorkspaceTree(context)
    const outsideRoot = mkdtempSync(join(tmpdir(), "fleet-pi-outside-"))
    roots.add(outsideRoot)
    const outsideFile = join(outsideRoot, "secret.txt")
    writeFileSync(outsideFile, "secret")
    const linkPath = join(context.workspaceRoot, "scratch", "tmp", "secret.txt")
    symlinkSync(outsideFile, linkPath)

    await expect(
      loadAgentWorkspaceFile(context, "agent-workspace/scratch/tmp/secret.txt")
    ).rejects.toMatchObject({ status: 403 })
  })

  it("returns a too-large preview state for large files", async () => {
    const context = createWorkspaceContext()
    await loadAgentWorkspaceTree(context)
    const largePath = join(context.workspaceRoot, "scratch", "tmp", "large.txt")
    writeFileSync(largePath, "a".repeat(256 * 1024 + 1))

    const file = await loadAgentWorkspaceFile(
      context,
      "agent-workspace/scratch/tmp/large.txt"
    )

    expect(file.status).toBe("too-large")
    expect(file.content).toBe("")
  })

  it("returns an unsupported preview state for binary files", async () => {
    const context = createWorkspaceContext()
    await loadAgentWorkspaceTree(context)
    const binaryDirectory = join(context.workspaceRoot, "scratch", "tmp")
    mkdirSync(binaryDirectory, { recursive: true })
    writeFileSync(join(binaryDirectory, "binary.bin"), Buffer.from([0, 1, 2]))

    const file = await loadAgentWorkspaceFile(
      context,
      "agent-workspace/scratch/tmp/binary.bin"
    )

    expect(file.status).toBe("unsupported")
    expect(file.mediaType).toBe("application/octet-stream")
    expect(file.content).toBe("")
  })

  it("returns responses that conform to WorkspaceFileResponseSchema", async () => {
    const context = createWorkspaceContext()
    await loadAgentWorkspaceTree(context)

    const markdown = await loadAgentWorkspaceFile(
      context,
      "agent-workspace/system/tool-policy.md"
    )
    expect(WorkspaceFileResponseSchema.safeParse(markdown).success).toBe(true)

    const largePath = join(context.workspaceRoot, "scratch", "tmp", "large.txt")
    writeFileSync(largePath, "a".repeat(256 * 1024 + 1))
    const tooLarge = await loadAgentWorkspaceFile(
      context,
      "agent-workspace/scratch/tmp/large.txt"
    )
    expect(WorkspaceFileResponseSchema.safeParse(tooLarge).success).toBe(true)

    writeFileSync(
      join(context.workspaceRoot, "scratch", "tmp", "binary.bin"),
      Buffer.from([0, 1, 2])
    )
    const unsupported = await loadAgentWorkspaceFile(
      context,
      "agent-workspace/scratch/tmp/binary.bin"
    )
    expect(WorkspaceFileResponseSchema.safeParse(unsupported).success).toBe(
      true
    )
  })

  it("shares the TTL bootstrap cache across distinct per-request WorkspaceFS wrappers via bound cache key", async () => {
    const context = createWorkspaceContext()
    // Seed a real local workspace first so our virtual FS mirrors valid files.
    await loadAgentWorkspaceTree(context)
    const { createLocalWorkspaceFS } = await import("../workspace-fs")
    const localFS = createLocalWorkspaceFS()

    let statCalls = 0
    const wrapFS = (): WorkspaceFS => ({
      access: (path) => localFS.access(path),
      mkdir: (path, options) => localFS.mkdir(path, options),
      readFile: (path, encoding) => localFS.readFile(path, encoding),
      readdir: (path) => localFS.readdir(path),
      stat: (path) => {
        statCalls += 1
        return localFS.stat(path)
      },
      writeFile: (path, content, options) =>
        localFS.writeFile(path, content, options),
    })

    const cacheKey = `hosted-sandbox:user-1:sbx-1:${context.workspaceRoot}`
    const firstFS = bindWorkspaceFSBootstrapKey(wrapFS(), cacheKey)
    const firstHealth = await ensureAgentWorkspace({
      ...context,
      workspaceFS: firstFS,
    })
    expect(firstHealth.workspace.available).toBe(true)
    const callsAfterFirst = statCalls
    expect(callsAfterFirst).toBeGreaterThan(0)

    // A fresh WorkspaceFS wrapper with the same bound key hits the cache with 0 RPCs.
    const secondFS = bindWorkspaceFSBootstrapKey(wrapFS(), cacheKey)
    const secondHealth = await ensureAgentWorkspace({
      ...context,
      workspaceFS: secondFS,
    })
    expect(secondHealth).toEqual(firstHealth)
    expect(statCalls).toBe(callsAfterFirst)
  })

  it("rejects sandbox symlinks that resolve outside agent-workspace before reading", async () => {
    const context = createWorkspaceContext()
    const { createSandboxWorkspaceFS } = await import("../workspace-fs")
    const commands: Array<string> = []
    context.workspaceFS = createSandboxWorkspaceFS({
      executeCommand: async (command) => {
        commands.push(command)
        if (command.startsWith("stat -c")) {
          if (
            command.includes("escape.txt") ||
            command.includes(".md") ||
            command.includes(".json")
          ) {
            return { result: "regular file 42", exitCode: 0 }
          }
          return { result: "directory 4096", exitCode: 0 }
        }
        if (
          command.startsWith("test -r") ||
          command.startsWith("mkdir ") ||
          command.startsWith("find ") ||
          command.startsWith("echo ")
        ) {
          return { result: "", exitCode: 0 }
        }
        if (command.startsWith("readlink -f")) {
          if (command.includes("escape.txt")) {
            return { result: "/etc/passwd\n", exitCode: 0 }
          }
          return { result: `${context.workspaceRoot}\n`, exitCode: 0 }
        }
        if (command.startsWith("cat ") && command.includes("manifest.json")) {
          return {
            result: JSON.stringify({
              version: 1,
              workspaceRoot: "agent-workspace",
            }),
            exitCode: 0,
          }
        }
        if (command.startsWith("cat ")) {
          return { result: "root:x:0:0::/root:/bin/sh", exitCode: 0 }
        }
        return { result: "", exitCode: 1 }
      },
    })

    await expect(
      loadAgentWorkspaceFile(context, "agent-workspace/escape.txt")
    ).rejects.toMatchObject({ status: 403 })
    expect(
      commands.some(
        (command) =>
          command.startsWith("cat ") && command.includes("escape.txt")
      )
    ).toBe(false)
  })
})
