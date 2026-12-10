import { NotFoundError } from "@daytona/sdk/v2"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  HostedSandboxNotReadyError,
  LOOKUP_TIMEOUT_MS,
  hostedSandboxWarmUp,
  lookupHostedSandbox,
  prepareHostedSandbox,
  readHostedSandboxStatus,
} from "../durable-sandbox"

const mocks = vi.hoisted(() => ({
  resolveDaytonaRuntimeApiKey: vi.fn(),
  constructed: [] as Array<unknown>,
  findByName: vi.fn(),
  get: vi.fn(),
  getVolume: vi.fn(),
  create: vi.fn(),
}))

vi.mock("../../runtime/user-provider-secrets", () => ({
  resolveDaytonaRuntimeApiKey: mocks.resolveDaytonaRuntimeApiKey,
}))

vi.mock("@daytona/sdk", () => {
  class Daytona {
    readonly v2: {
      findByName: typeof mocks.findByName
      get: typeof mocks.get
      volumes: { get: typeof mocks.getVolume }
      create: typeof mocks.create
    }

    constructor(config: unknown) {
      mocks.constructed.push(config)
      this.v2 = {
        findByName: mocks.findByName,
        get: mocks.get,
        volumes: { get: mocks.getVolume },
        create: mocks.create,
      }
    }
  }

  return { Daytona }
})

function seedableSandbox(overrides: Record<string, unknown> = {}) {
  const sandbox = {
    state: "started" as string,
    labels: {} as Record<string, string>,
    process: {
      run: vi.fn().mockResolvedValue({ output: "", exitCode: 0 }),
    },
    setLabels: vi.fn(async (labels: Record<string, string>) => {
      sandbox.labels = labels
    }),
    start: vi.fn(async () => {
      sandbox.state = "started"
    }),
    resume: vi.fn(async () => {
      sandbox.state = "started"
    }),
    ...overrides,
  }
  return sandbox
}

describe("hosted Daytona lookup", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    mocks.constructed.length = 0
    mocks.resolveDaytonaRuntimeApiKey.mockResolvedValue("daytona-key")
    mocks.getVolume.mockResolvedValue({ id: "vol-1", status: "ready" })
    mocks.create.mockResolvedValue(seedableSandbox({ id: "sandbox-new" }))
    delete process.env.DAYTONA_API_URL
    delete process.env.DAYTONA_TARGET
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("returns not ready when no API key is configured", async () => {
    mocks.resolveDaytonaRuntimeApiKey.mockResolvedValue(undefined)
    await expect(readHostedSandboxStatus("user-1")).resolves.toEqual({
      keyPresent: false,
      sandboxReady: false,
      volumeName: "fleet-pi-ws-user-1",
    })
    expect(mocks.findByName).not.toHaveBeenCalled()
  })

  it("opens a started sandbox by name and ignores legacy routing env", async () => {
    process.env.DAYTONA_API_URL = "https://custom.example/api"
    process.env.DAYTONA_TARGET = "eu"
    const sandbox = {
      id: "sandbox-live",
      state: "started",
      lifecyclePolicy: { onTimeout: "stop" },
    }
    mocks.findByName.mockResolvedValue([sandbox])

    await expect(lookupHostedSandbox("user-1")).resolves.toMatchObject({
      kind: "started",
      sandboxId: "sandbox-live",
      sandbox,
    })
    await expect(readHostedSandboxStatus("user-1")).resolves.toMatchObject({
      keyPresent: true,
      sandboxReady: true,
      sandboxId: "sandbox-live",
    })
    expect(mocks.findByName).toHaveBeenCalledWith("fleet-pi-user-user-1")
    expect(mocks.constructed).toEqual([
      { apiKey: "daytona-key" },
      { apiKey: "daytona-key" },
    ])
    expect(
      hostedSandboxWarmUp({
        kind: "started",
        volumeName: "v",
        sandboxId: "sandbox-live",
        sandbox: sandbox as never,
      })
    ).toBeUndefined()
  })

  it("starts a stopped sandbox and resumes a paused one on the chat turn", async () => {
    const stopped = seedableSandbox({
      id: "sandbox-stopped",
      state: "stopped",
      lifecyclePolicy: { onTimeout: "stop" },
    })
    const start = vi.mocked(stopped.start)
    const resume = vi.mocked(stopped.resume)
    mocks.findByName.mockResolvedValue([stopped])

    const lookup = await lookupHostedSandbox("user-1")
    expect(lookup).toMatchObject({ kind: "notReady", recovery: "start" })
    await expect(readHostedSandboxStatus("user-1")).resolves.toMatchObject({
      sandboxReady: false,
      sandboxId: "sandbox-stopped",
    })
    expect(hostedSandboxWarmUp(lookup)).toBeUndefined()
    await prepareHostedSandbox(lookup)
    expect(start).toHaveBeenCalledOnce()
    expect(resume).not.toHaveBeenCalled()

    const paused = seedableSandbox({
      id: "sandbox-paused",
      state: "paused",
      lifecyclePolicy: { onTimeout: "stop" },
    })
    mocks.findByName.mockResolvedValue([paused])
    const pausedLookup = await lookupHostedSandbox("user-1")
    expect(pausedLookup).toMatchObject({
      kind: "notReady",
      recovery: "resume",
    })
    await prepareHostedSandbox(pausedLookup)
    expect(paused.resume).toHaveBeenCalledOnce()
    expect(start).toHaveBeenCalledOnce()
    expect(paused.start).not.toHaveBeenCalled()
  })

  it("does not start a sandbox that is creating or in error", async () => {
    const start = vi.fn().mockResolvedValue(undefined)
    const remove = vi.fn().mockResolvedValue(undefined)
    mocks.findByName.mockResolvedValue([
      {
        id: "sandbox-creating",
        state: "creating",
        start,
        lifecyclePolicy: { onTimeout: "stop" },
      },
    ])
    const creating = await lookupHostedSandbox("user-1")
    expect(creating).toMatchObject({ kind: "notReady", recovery: "wait" })
    await expect(prepareHostedSandbox(creating)).rejects.toBeInstanceOf(
      HostedSandboxNotReadyError
    )
    expect(start).not.toHaveBeenCalled()

    const forget = vi.fn()
    mocks.findByName.mockResolvedValue([
      {
        id: "sandbox-broken",
        state: "error",
        start,
        delete: remove,
      },
    ])
    const broken = await lookupHostedSandbox("user-1", {
      forgetSandboxId: forget,
    })
    expect(broken.kind).toBe("absent")
    expect(forget).toHaveBeenCalledOnce()
    await hostedSandboxWarmUp(broken)
    expect(start).not.toHaveBeenCalled()
    expect(remove).toHaveBeenCalledOnce()
    expect(mocks.create).toHaveBeenCalledOnce()
  })

  it("stores the created sandbox id and reads it with get before findByName", async () => {
    mocks.findByName.mockResolvedValue([])
    const remember = vi.fn()
    const created = await lookupHostedSandbox("user-1", {
      rememberSandboxId: remember,
    })
    await hostedSandboxWarmUp(created)
    const createdSandbox = await mocks.create.mock.results[0]?.value
    expect(createdSandbox.process.run).toHaveBeenCalled()
    expect(createdSandbox.setLabels).toHaveBeenCalledWith(
      expect.objectContaining({ fleetPiWorkspace: "prepared" })
    )
    expect(createdSandbox.process.run.mock.invocationCallOrder[0]).toBeLessThan(
      remember.mock.invocationCallOrder[0] ?? 0
    )
    expect(remember).toHaveBeenCalledWith("sandbox-new")

    const stored = {
      id: "sandbox-new",
      state: "started",
      lifecyclePolicy: { onTimeout: "stop" },
    }
    mocks.get.mockResolvedValue(stored)
    mocks.findByName.mockClear()
    await expect(
      lookupHostedSandbox("user-1", { storedSandboxId: "sandbox-new" })
    ).resolves.toMatchObject({ kind: "started", sandboxId: "sandbox-new" })
    expect(mocks.get).toHaveBeenCalledWith("sandbox-new")
    expect(mocks.findByName).not.toHaveBeenCalled()
  })

  it("returns a started sandbox when the stop-policy update stalls", async () => {
    mocks.findByName.mockResolvedValue([
      {
        id: "sandbox-live",
        state: "started",
        lifecyclePolicy: { onTimeout: "pause" },
        updateLifecyclePolicy: () => new Promise(() => undefined),
      },
    ])

    const pending = lookupHostedSandbox("user-1")
    await vi.advanceTimersByTimeAsync(LOOKUP_TIMEOUT_MS)

    await expect(pending).resolves.toMatchObject({
      kind: "started",
      sandboxId: "sandbox-live",
    })
  })

  it("replaces a pause policy with a stop policy", async () => {
    const updateLifecyclePolicy = vi.fn().mockResolvedValue(undefined)
    mocks.findByName.mockResolvedValue([
      {
        id: "sandbox-live",
        state: "started",
        lifecyclePolicy: { onTimeout: "pause" },
        updateLifecyclePolicy,
      },
    ])

    await lookupHostedSandbox("user-1")

    expect(updateLifecyclePolicy).toHaveBeenCalledWith({
      wakeOnRequest: false,
      timeoutSeconds: 24 * 60 * 60,
      onTimeout: "stop",
      idleExpirySeconds: 30 * 60,
      onIdleTimeout: "stop",
    })
  })

  it("treats a missing sandbox as absent and creates one with the volume attached", async () => {
    mocks.findByName.mockResolvedValue([])
    const lookup = await lookupHostedSandbox("user-1")
    expect(lookup).toMatchObject({
      kind: "absent",
      volumeName: "fleet-pi-ws-user-1",
    })
    expect(lookup).not.toHaveProperty("apiKey")
    expect(lookup).not.toHaveProperty("userId")
    await hostedSandboxWarmUp(lookup)
    expect(mocks.getVolume).toHaveBeenCalledWith("fleet-pi-ws-user-1", {
      create: true,
    })
    expect(mocks.create).toHaveBeenCalledWith({
      name: "fleet-pi-user-user-1",
      persistent: true,
      idempotencyKey: "fleet-pi-user-user-1",
      volumes: [
        {
          volumeId: "vol-1",
          mountPath: "/home/daytona/agent-workspace",
        },
      ],
      lifecyclePolicy: {
        wakeOnRequest: false,
        timeoutSeconds: 24 * 60 * 60,
        onTimeout: "stop",
        idleExpirySeconds: 30 * 60,
        onIdleTimeout: "stop",
      },
    })
  })

  it("does not create a sandbox while its volume is not ready", async () => {
    mocks.findByName.mockResolvedValue([])
    mocks.getVolume.mockResolvedValue({ id: "vol-1", status: "unknown" })
    const lookup = await lookupHostedSandbox("user-1")
    const pending = hostedSandboxWarmUp(lookup)
    const rejected = expect(pending).rejects.toThrow(/was not ready/)
    await vi.advanceTimersByTimeAsync(15_000)
    await rejected
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it("treats a not-found search as absent", async () => {
    mocks.findByName.mockRejectedValue(new NotFoundError("missing"))
    await expect(lookupHostedSandbox("user-1")).resolves.toMatchObject({
      kind: "absent",
    })
  })

  it("keeps a search failure or timeout from looking like a missing sandbox", async () => {
    mocks.findByName.mockRejectedValue(new Error("search down"))
    await expect(lookupHostedSandbox("user-1")).resolves.toMatchObject({
      kind: "unavailable",
      volumeName: "fleet-pi-ws-user-1",
    })
    expect(
      hostedSandboxWarmUp({ kind: "unavailable", volumeName: "v" })
    ).toBeUndefined()

    mocks.findByName.mockReturnValue(new Promise(() => undefined))
    const pending = lookupHostedSandbox("user-1")
    await vi.advanceTimersByTimeAsync(4000)
    await expect(pending).resolves.toMatchObject({ kind: "unavailable" })
  })
})
