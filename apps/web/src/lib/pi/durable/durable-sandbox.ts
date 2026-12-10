import { Daytona } from "@daytona/sdk"
import { NotFoundError } from "@daytona/sdk/v2"

import { getSandboxName, getVolumeName } from "../../daytona/sandbox-names"
import {
  prepareSandboxLayout,
  resolveRepositoryUrl,
} from "../../daytona/sandbox-prepare"
import { resolveDaytonaRuntimeApiKey } from "../../pi/runtime/user-provider-secrets"
import { USER_VOLUME_ROOT } from "../mutation-tier"

import { readStoredHostedSandboxId } from "./hosted-sandbox-record"

import type { DaytonaV2Client } from "@daytona/sdk"
import type { Sandbox } from "@daytona/sdk/v2"

export const LOOKUP_TIMEOUT_MS = 4000
const VOLUME_READY_TIMEOUT_MS = 15_000
const VOLUME_READY_POLL_MS = 250

/**
 * A persistent Linux sandbox with no policy pauses 300 seconds after it
 * starts. A volume mount rejects pause, so hosted sandboxes stop instead:
 * a day of wall-clock for a running turn, and 30 idle minutes. The
 * wall-clock timeout re-arms on every start or
 * resume; the idle stop is what powers a quiet sandbox down. `stop` keeps
 * the volume. The local client uses the same stop policy. A panel file
 * read does not wake the sandbox.
 */
export const HOSTED_SANDBOX_LIFECYCLE = {
  wakeOnRequest: false,
  timeoutSeconds: 24 * 60 * 60,
  onTimeout: "stop",
  idleExpirySeconds: 30 * 60,
  onIdleTimeout: "stop",
} as const

export class HostedSandboxNotReadyError extends Error {
  readonly status = 503

  constructor(cause?: unknown) {
    super(
      "daytona_sandbox_not_ready",
      cause === undefined ? undefined : { cause }
    )
    this.name = "HostedSandboxNotReadyError"
  }
}

export class LookupTimeoutError extends Error {
  constructor() {
    super("Daytona sandbox lookup timed out")
    this.name = "LookupTimeoutError"
  }
}

/** How a sandbox that exists but is not started should be handled. */
export type HostedSandboxRecovery = "start" | "resume" | "wait"

export type HostedSandboxLookup =
  | { kind: "noKey"; volumeName: string }
  | {
      kind: "absent"
      volumeName: string
      /** Creates the sandbox in the background. Does not carry the API key. */
      warmUp: () => Promise<void>
    }
  | {
      kind: "started"
      volumeName: string
      sandboxId: string
      sandbox: Sandbox
    }
  | {
      kind: "notReady"
      volumeName: string
      sandboxId: string
      sandbox: Sandbox
      recovery: HostedSandboxRecovery
    }
  | { kind: "unavailable"; volumeName: string }

export type HostedSandboxLookupOptions = {
  /** Id previously stored from `create`. Read with `get` before a name search. */
  storedSandboxId?: string
  rememberSandboxId?: (sandboxId: string) => Promise<void> | void
  forgetSandboxId?: () => Promise<void> | void
}

export type HostedSandboxStatus = {
  keyPresent: boolean
  sandboxReady: boolean
  volumeName: string
  sandboxId?: string
}

/**
 * The signed-in user's v2 sandbox.
 * `get(id)` sees a sandbox `findByName` can still miss. A missing sandbox is
 * `absent` (this turn uses the Durable Object store; `warmUp` creates in the
 * background). `stopped` and `paused` can be recovered. `error` and
 * `destroyed` drop the stored id and create again. Anything else, including a
 * lookup that did not answer, is not ready.
 */
export async function lookupHostedSandbox(
  userId: string,
  options: HostedSandboxLookupOptions = {}
): Promise<HostedSandboxLookup> {
  const volumeName = getVolumeName(userId)
  const apiKey = await resolveDaytonaRuntimeApiKey(userId)
  if (!apiKey) return { kind: "noKey", volumeName }

  const client = createHostedDaytona(apiKey)
  const storedSandboxId = options.storedSandboxId
  if (storedSandboxId) {
    try {
      const sandbox = await withDeadline(
        client.get(storedSandboxId),
        LOOKUP_TIMEOUT_MS
      )
      return classifySandbox(sandbox, volumeName, apiKey, userId, options)
    } catch (error) {
      if (!(error instanceof NotFoundError)) {
        return { kind: "unavailable", volumeName }
      }
      await options.forgetSandboxId?.()
    }
  }

  try {
    const matches = await withDeadline(
      client.findByName(getSandboxName(userId)),
      LOOKUP_TIMEOUT_MS
    )
    if (matches.length === 0) {
      return absentSandbox(volumeName, apiKey, userId, options)
    }
    return classifySandbox(matches[0], volumeName, apiKey, userId, options)
  } catch (error) {
    if (error instanceof NotFoundError) {
      return absentSandbox(volumeName, apiKey, userId, options)
    }
    return { kind: "unavailable", volumeName }
  }
}

/**
 * Background create for an `absent` lookup. Stopped and paused sandboxes are
 * recovered on the chat turn, not here, and the workspace panel does not
 * call this.
 */
export function hostedSandboxWarmUp(
  lookup: HostedSandboxLookup
): Promise<void> | undefined {
  return lookup.kind === "absent" ? lookup.warmUp() : undefined
}

/**
 * Opens a sandbox the chat turn can use.
 * `stopped` awaits `start` (a cold boot). `paused` awaits `resume` (memory
 * stays). Other states throw so the request can return 503. A missing
 * sandbox returns undefined; the caller schedules `warmUp` and uses the
 * Durable Object store for this turn.
 */
export async function prepareHostedSandbox(
  lookup: HostedSandboxLookup
): Promise<Sandbox | undefined> {
  switch (lookup.kind) {
    case "noKey":
    case "absent":
      return undefined
    case "unavailable":
      throw new HostedSandboxNotReadyError()
    case "started":
      await seedHostedWorkspace(lookup.sandbox)
      return lookup.sandbox
    case "notReady": {
      const sandbox = await recoverSandbox(lookup)
      await seedHostedWorkspace(sandbox)
      return sandbox
    }
    default: {
      const unreachable: never = lookup
      return unreachable
    }
  }
}

export async function readHostedSandboxStatus(
  userId: string
): Promise<HostedSandboxStatus> {
  const storedSandboxId = await readStoredHostedSandboxId(userId)
  const lookup = await lookupHostedSandbox(userId, { storedSandboxId })
  const sandboxId = sandboxIdFromLookup(lookup)
  return {
    keyPresent: lookup.kind !== "noKey",
    sandboxReady: lookup.kind === "started",
    volumeName: lookup.volumeName,
    ...(sandboxId ? { sandboxId } : {}),
  }
}

function sandboxIdFromLookup(lookup: HostedSandboxLookup): string | undefined {
  switch (lookup.kind) {
    case "started":
    case "notReady":
      return lookup.sandboxId
    case "noKey":
    case "absent":
    case "unavailable":
      return undefined
    default: {
      const unreachable: never = lookup
      return unreachable
    }
  }
}

async function recoverSandbox(
  lookup: Extract<HostedSandboxLookup, { kind: "notReady" }>
): Promise<Sandbox> {
  switch (lookup.recovery) {
    case "start":
      await runSandboxAction(() => lookup.sandbox.start())
      return lookup.sandbox
    case "resume":
      await runSandboxAction(() => lookup.sandbox.resume())
      return lookup.sandbox
    case "wait":
      throw new HostedSandboxNotReadyError()
    default: {
      const unreachable: never = lookup.recovery
      return unreachable
    }
  }
}

async function runSandboxAction(action: () => Promise<unknown>): Promise<void> {
  try {
    await action()
  } catch (error) {
    throw new HostedSandboxNotReadyError(error)
  }
}

function absentSandbox(
  volumeName: string,
  apiKey: string,
  userId: string,
  options: HostedSandboxLookupOptions
): HostedSandboxLookup {
  return {
    kind: "absent",
    volumeName,
    warmUp: () =>
      createPersistentHostedSandbox(apiKey, userId, options.rememberSandboxId),
  }
}

async function classifySandbox(
  sandbox: Sandbox,
  volumeName: string,
  apiKey: string,
  userId: string,
  options: HostedSandboxLookupOptions
): Promise<HostedSandboxLookup> {
  switch (sandbox.state) {
    case "started":
      await ensureHostedStopPolicy(sandbox)
      await options.rememberSandboxId?.(sandbox.id)
      return {
        kind: "started",
        volumeName,
        sandboxId: sandbox.id,
        sandbox,
      }
    case "stopped":
      await ensureHostedStopPolicy(sandbox)
      await options.rememberSandboxId?.(sandbox.id)
      return {
        kind: "notReady",
        volumeName,
        sandboxId: sandbox.id,
        sandbox,
        recovery: "start",
      }
    case "paused":
      await ensureHostedStopPolicy(sandbox)
      await options.rememberSandboxId?.(sandbox.id)
      return {
        kind: "notReady",
        volumeName,
        sandboxId: sandbox.id,
        sandbox,
        recovery: "resume",
      }
    case "error":
    case "destroyed":
      await options.forgetSandboxId?.()
      return {
        kind: "absent",
        volumeName,
        warmUp: () =>
          replaceBrokenSandbox(
            apiKey,
            userId,
            sandbox,
            options.rememberSandboxId
          ),
      }
    case "queued":
    case "creating":
    case "starting":
    case "pausing":
    case "stopping":
    case "destroying":
    case "unknown":
      await options.rememberSandboxId?.(sandbox.id)
      return {
        kind: "notReady",
        volumeName,
        sandboxId: sandbox.id,
        sandbox,
        recovery: "wait",
      }
    default: {
      const unreachable: never = sandbox.state
      return unreachable
    }
  }
}

async function ensureHostedStopPolicy(sandbox: Sandbox): Promise<void> {
  if (sandbox.lifecyclePolicy?.onTimeout === "stop") return
  try {
    await withDeadline(
      sandbox.updateLifecyclePolicy(HOSTED_SANDBOX_LIFECYCLE),
      LOOKUP_TIMEOUT_MS
    )
  } catch {
    // A policy update must not block a turn that can already use the sandbox.
  }
}

async function replaceBrokenSandbox(
  apiKey: string,
  userId: string,
  sandbox: Sandbox,
  rememberSandboxId: HostedSandboxLookupOptions["rememberSandboxId"]
): Promise<void> {
  try {
    await sandbox.delete()
  } catch {
    // The API refuses delete for some states. Create uses the same name.
  }
  await createPersistentHostedSandbox(apiKey, userId, rememberSandboxId)
}

async function createPersistentHostedSandbox(
  apiKey: string,
  userId: string,
  rememberSandboxId: HostedSandboxLookupOptions["rememberSandboxId"]
): Promise<void> {
  const daytona = createHostedDaytona(apiKey)
  const volume = await waitForReadyVolume(daytona, getVolumeName(userId))
  const name = getSandboxName(userId)
  const created = await daytona.create({
    name,
    persistent: true,
    idempotencyKey: name,
    volumes: [{ volumeId: volume.id, mountPath: USER_VOLUME_ROOT }],
    lifecyclePolicy: HOSTED_SANDBOX_LIFECYCLE,
  })
  await seedHostedWorkspace(created)
  await rememberSandboxId?.(created.id)
}

async function seedHostedWorkspace(sandbox: Sandbox): Promise<void> {
  if (sandbox.labels?.fleetPiWorkspace === "prepared") return
  if (sandbox.state !== "started") await sandbox.start()
  await prepareSandboxLayout(
    sandbox,
    resolveRepositoryUrl(process.env.FLEET_PI_REPOSITORY_URL)
  )
  await sandbox.setLabels({
    ...sandbox.labels,
    fleetPiWorkspace: "prepared",
  })
}

async function waitForReadyVolume(
  daytona: DaytonaV2Client,
  name: string
): Promise<{ id: string }> {
  const deadline = Date.now() + VOLUME_READY_TIMEOUT_MS
  let volume = await daytona.volumes.get(name, { create: true })
  while (volume.status !== "ready") {
    if (
      volume.status === "error" ||
      volume.status === "deleting" ||
      volume.status === "deleted"
    ) {
      throw new Error(`Hosted volume ${name} is ${volume.status}`)
    }
    if (Date.now() >= deadline) {
      throw new Error(`Hosted volume ${name} was not ready`)
    }
    await delay(VOLUME_READY_POLL_MS)
    volume = await daytona.volumes.get(volume.id)
  }
  return volume
}

function createHostedDaytona(apiKey: string): DaytonaV2Client {
  return new Daytona({ apiKey }).v2
}

function withDeadline<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new LookupTimeoutError()), timeoutMs)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}
