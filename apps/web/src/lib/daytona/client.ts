/**
 * Daytona client wrapper for Fleet Pi.
 *
 * Uses the Daytona SDK 2.x v2 client. The API key selects the project;
 * the SDK's default host is api.daytona.com.
 */

import { Daytona } from "@daytona/sdk"
import { DaytonaError } from "@daytona/sdk/v2"

import type { DaytonaV2Client } from "@daytona/sdk"
import type {
  CreateRequestBaseOptions,
  CreateSandboxOptions,
  Sandbox,
  SandboxSecretAttachment,
  Volume,
  VolumeMount,
} from "@daytona/sdk/v2"

const MIB_PER_GIB = 1024

const DEFAULT_RESOURCES = {
  cpu: 1,
  memoryMib: 1 * MIB_PER_GIB, // 1 GiB
  diskMib: 3 * MIB_PER_GIB, // 3 GiB
}

const DEFAULT_IMAGE = "node:22-bookworm"

export interface SandboxConfig {
  name?: string
  image?: string
  snapshot?: string
  envVars?: Record<string, string>
  /**
   * Map of sandbox env var name → Daytona organization Secret name.
   * Env receives the opaque placeholder; egress substitutes the real value.
   */
  secrets?: Record<string, string>
  labels?: Record<string, string>
  autoStopInterval?: number
  autoDeleteInterval?: number
  volumes?: Array<VolumeMount>
  networkBlockAll?: boolean
  networkAllowList?: string
  ephemeral?: boolean
  cpu?: number
  memory?: number
  disk?: number
}

export interface ExecuteResult {
  result: string
  exitCode: number
}

export interface FileListEntry {
  name: string
  size: number
  isDir: boolean
}

export interface VolumeInfo {
  id: string
  name: string
  state?: string
}

export interface VolumeMountConfig {
  volumeId: string
  mountPath: string
  subpath?: string
}

/**
 * Create a Daytona client using environment configuration or an explicitly provided key.
 */
export function createDaytonaClient(explicitApiKey?: string): DaytonaV2Client {
  const { apiKey } = resolveDaytonaConfig(process.env, explicitApiKey)
  return new Daytona({ apiKey }).v2
}

export function resolveDaytonaConfig(
  env: Partial<Pick<NodeJS.ProcessEnv, "DAYTONA_API_KEY">>,
  explicitApiKey?: string
): DaytonaClientConfig {
  const apiKey = explicitApiKey || env.DAYTONA_API_KEY

  if (!apiKey) {
    throw new Error("DAYTONA_API_KEY is not set")
  }

  return { apiKey }
}

export interface DaytonaClientConfig {
  apiKey: string
}

/**
 * Create a sandbox with the given configuration.
 */
export async function createSandbox(
  client: DaytonaV2Client,
  config: SandboxConfig = {}
): Promise<Sandbox> {
  try {
    const options = toCreateSandboxOptions(config)
    if (config.snapshot && !config.volumes?.length) {
      return await client.createFromSnapshot(config.snapshot, options)
    }

    const secrets = toSandboxSecrets(config.secrets)
    return await client.create(config.image ?? DEFAULT_IMAGE, {
      ...options,
      resources: {
        cpu: config.cpu ?? DEFAULT_RESOURCES.cpu,
        memoryMib:
          config.memory !== undefined
            ? config.memory * MIB_PER_GIB
            : DEFAULT_RESOURCES.memoryMib,
        diskMib:
          config.disk !== undefined
            ? config.disk * MIB_PER_GIB
            : DEFAULT_RESOURCES.diskMib,
      },
      ...(config.volumes ? { volumes: config.volumes } : {}),
      ...(config.envVars ? { env: config.envVars } : {}),
      ...(secrets ? { secrets } : {}),
      persistent: config.ephemeral !== true,
      ...toNetworkPolicy(config),
    })
  } catch (error) {
    if (error instanceof DaytonaError) {
      throw new Error(`Daytona error: ${error.message}`, { cause: error })
    }
    throw error
  }
}

/**
 * Execute a shell command in a sandbox.
 */
export async function executeCommand(
  sandbox: Sandbox,
  command: string,
  cwd?: string,
  env?: Record<string, string>,
  timeout?: number
): Promise<ExecuteResult> {
  try {
    const timeoutSeconds =
      timeout && timeout > 0
        ? Math.max(1, Math.ceil(timeout / 1000))
        : undefined
    const response = await sandbox.process.run(command, {
      cwd,
      env,
      ...(timeoutSeconds
        ? { timeoutSeconds, executionTimeoutSeconds: timeoutSeconds }
        : {}),
    })

    return {
      result: response.output,
      exitCode: response.exitCode ?? 1,
    }
  } catch (error) {
    if (error instanceof DaytonaError) {
      throw new Error(`Daytona execute error: ${error.message}`, {
        cause: error,
      })
    }
    throw error
  }
}

/**
 * Upload a file to a sandbox.
 */
export async function uploadFile(
  sandbox: Sandbox,
  content: string | Buffer,
  path: string
): Promise<void> {
  try {
    const bytes =
      typeof content === "string"
        ? new TextEncoder().encode(content)
        : new Uint8Array(content)
    await sandbox.fs.writeBytes(path, bytes)
  } catch (error) {
    if (error instanceof DaytonaError) {
      throw new Error(`Daytona upload error: ${error.message}`, {
        cause: error,
      })
    }
    throw error
  }
}

/**
 * Download a file from a sandbox.
 */
export async function downloadFile(
  sandbox: Sandbox,
  path: string
): Promise<Buffer> {
  try {
    return Buffer.from(await sandbox.fs.readBytes(path))
  } catch (error) {
    if (error instanceof DaytonaError) {
      throw new Error(`Daytona download error: ${error.message}`, {
        cause: error,
      })
    }
    throw error
  }
}

/**
 * List files in a sandbox directory.
 */
export async function listFiles(
  sandbox: Sandbox,
  path: string
): Promise<Array<FileListEntry>> {
  try {
    const files = await sandbox.fs.list(path)

    return files.items.map((f) => ({
      name: f.name,
      size: f.size,
      isDir: f.isDir,
    }))
  } catch (error) {
    if (error instanceof DaytonaError) {
      throw new Error(`Daytona list files error: ${error.message}`, {
        cause: error,
      })
    }
    throw error
  }
}

/**
 * Stop a sandbox.
 */
export async function stopSandbox(sandbox: Sandbox): Promise<void> {
  try {
    await sandbox.stop()
  } catch (error) {
    if (error instanceof DaytonaError) {
      throw new Error(`Daytona stop error: ${error.message}`, { cause: error })
    }
    throw error
  }
}

/**
 * Start a sandbox.
 */
export async function startSandbox(sandbox: Sandbox): Promise<void> {
  try {
    await sandbox.start()
  } catch (error) {
    if (error instanceof DaytonaError) {
      throw new Error(`Daytona start error: ${error.message}`, { cause: error })
    }
    throw error
  }
}

/**
 * Delete a sandbox.
 */
export async function deleteSandbox(sandbox: Sandbox): Promise<void> {
  try {
    await sandbox.delete({ timeoutSeconds: 60 })
  } catch (error) {
    if (error instanceof DaytonaError) {
      throw new Error(`Daytona delete error: ${error.message}`, {
        cause: error,
      })
    }
    throw error
  }
}

/**
 * Get sandbox status.
 */
export async function getSandboxStatus(
  sandbox: Sandbox
): Promise<{ id: string; name: string; state: string }> {
  try {
    await sandbox.refreshData()
    return {
      id: sandbox.id,
      name: sandbox.name ?? "",
      state: sandbox.state,
    }
  } catch (error) {
    if (error instanceof DaytonaError) {
      throw new Error(`Daytona get status error: ${error.message}`, {
        cause: error,
      })
    }
    throw error
  }
}

const VOLUME_READY_STATE = "ready"
const VOLUME_PENDING_STATE = "unknown"
const DEFAULT_VOLUME_READY_TIMEOUT_MS = 60_000
const DEFAULT_VOLUME_READY_POLL_MS = 1_000

export interface WaitForVolumeOptions {
  timeoutMs?: number
  pollIntervalMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Get (or create) a volume and wait until it is ready to mount.
 *
 * A freshly created volume reports `unknown` until it is ready. Mounting it
 * before that makes sandbox create fail.
 */
export async function getOrCreateVolume(
  client: DaytonaV2Client,
  name: string,
  options: WaitForVolumeOptions = {}
): Promise<VolumeInfo> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_VOLUME_READY_TIMEOUT_MS
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_VOLUME_READY_POLL_MS
  const sleep = options.sleep ?? defaultSleep
  const now = options.now ?? Date.now
  const deadline = now() + timeoutMs

  try {
    let volume = toVolumeInfo(await client.volumes.get(name, { create: true }))
    while (volume.state !== VOLUME_READY_STATE) {
      if (volume.state !== VOLUME_PENDING_STATE) {
        throw new Error(
          `Daytona volume ${name} is not usable (state: ${volume.state ?? "unknown"})`
        )
      }
      // Wall-clock deadline so slow GETs count toward the timeout too.
      if (now() + pollIntervalMs > deadline) {
        throw new Error(
          `Daytona volume ${name} was not ready after ${timeoutMs}ms (state: ${volume.state})`
        )
      }
      await sleep(pollIntervalMs)
      volume = toVolumeInfo(await client.volumes.get(volume.id))
    }
    return volume
  } catch (error) {
    if (error instanceof DaytonaError) {
      throw new Error(`Daytona get volume error: ${error.message}`, {
        cause: error,
      })
    }
    throw error
  }
}

export function createVolumeMount(config: VolumeMountConfig): VolumeMount {
  const mountPath = config.mountPath.trim()
  const subpath = config.subpath?.trim()

  if (!isValidVolumeMountPath(mountPath)) {
    throw new Error(`Invalid Daytona volume mount path: ${config.mountPath}`)
  }

  if (subpath && !isValidVolumeSubpath(subpath)) {
    throw new Error(`Invalid Daytona volume subpath: ${config.subpath}`)
  }

  return {
    volumeId: config.volumeId,
    mountPath,
    ...(subpath ? { subpath } : {}),
  }
}

function toCreateSandboxOptions(
  config: SandboxConfig
): CreateRequestBaseOptions {
  const idleMinutes = config.autoStopInterval ?? 30
  return {
    ...(config.name ? { name: config.name } : {}),
    ...(config.labels ? { labels: config.labels } : {}),
    lifecyclePolicy: {
      wakeOnRequest: false,
      timeoutSeconds: 24 * 60 * 60,
      onTimeout: "stop",
      idleExpirySeconds: idleMinutes * 60,
      onIdleTimeout: "stop",
    },
    ...(config.autoDeleteInterval !== undefined
      ? { autoDelete: config.autoDeleteInterval > 0 }
      : {}),
  }
}

function toNetworkPolicy(
  config: SandboxConfig
): Pick<CreateSandboxOptions, "networkPolicy"> {
  const allowDomains = config.networkAllowList
    ?.split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
  if (config.networkBlockAll === undefined && !allowDomains?.length) {
    return {}
  }
  return {
    networkPolicy: {
      ...(config.networkBlockAll !== undefined
        ? { blockAll: config.networkBlockAll }
        : {}),
      ...(allowDomains?.length ? { allowDomains } : {}),
    },
  }
}

function toSandboxSecrets(
  secrets: Record<string, string> | undefined
): Array<SandboxSecretAttachment> | undefined {
  if (!secrets) return undefined
  const attachments = Object.entries(secrets).map(([env, name]) => ({
    name,
    env,
  }))
  return attachments.length > 0 ? attachments : undefined
}

function toVolumeInfo(volume: Volume): VolumeInfo {
  return {
    id: volume.id,
    name: volume.name,
    state: volume.status,
  }
}

function isValidVolumeMountPath(path: string) {
  if (!path.startsWith("/") || path === "/" || path === "//") return false
  if (path.includes("//")) return false
  if (
    path.includes("/../") ||
    path.includes("/./") ||
    path.endsWith("/..") ||
    path.endsWith("/.")
  ) {
    return false
  }

  return ![
    "/proc",
    "/sys",
    "/dev",
    "/boot",
    "/etc",
    "/bin",
    "/sbin",
    "/lib",
    "/lib64",
  ].some(
    (systemPath) => path === systemPath || path.startsWith(`${systemPath}/`)
  )
}

function isValidVolumeSubpath(path: string) {
  if (path.startsWith("/") || path.includes("//")) return false
  return !path
    .split("/")
    .some((part) => part === "" || part === "." || part === "..")
}
