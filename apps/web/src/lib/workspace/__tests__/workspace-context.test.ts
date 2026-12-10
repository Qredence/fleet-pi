import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  DaytonaCredentialRequiredError,
  DaytonaSandboxNotReadyError,
} from "@/lib/app-runtime"

import { resolveWorkspaceContext } from "../workspace-context"

const {
  mockExecuteCommand,
  mockGetSession,
  mockHostedSandboxWorkspaceFS,
  mockLookupHostedSandbox,
  mockResolveUserSandboxContext,
  mockResolveDaytonaRuntimeApiKey,
  mockDurableWorkspaceFSForUser,
} = vi.hoisted(() => ({
  mockDurableWorkspaceFSForUser: vi.fn(),
  mockExecuteCommand: vi.fn(),
  mockGetSession: vi.fn(),
  mockHostedSandboxWorkspaceFS: vi.fn(),
  mockLookupHostedSandbox: vi.fn(),
  mockResolveUserSandboxContext: vi.fn(),
  mockResolveDaytonaRuntimeApiKey: vi.fn(),
}))

vi.mock("@/lib/auth/server", () => ({
  auth: {
    api: {
      getSession: mockGetSession,
    },
  },
}))

vi.mock("@/lib/daytona/resolve-user-sandbox-context", () => ({
  resolveUserSandboxContext: mockResolveUserSandboxContext,
}))

vi.mock("@/lib/pi/durable/durable-sandbox", () => ({
  lookupHostedSandbox: mockLookupHostedSandbox,
}))

vi.mock("@/lib/pi/durable/hosted-sandbox", () => ({
  hostedSandboxWorkspaceFS: mockHostedSandboxWorkspaceFS,
}))

vi.mock("@/lib/pi/runtime/user-provider-secrets", () => ({
  resolveDaytonaRuntimeApiKey: mockResolveDaytonaRuntimeApiKey,
}))

vi.mock("@/lib/pi/durable/durable-workspace-fs", () => ({
  DURABLE_WORKSPACE_ROOT: "/home/daytona/agent-workspace",
  durableWorkspaceFSForUser: mockDurableWorkspaceFSForUser,
}))

vi.mock("@/lib/daytona/client", () => ({
  executeCommand: mockExecuteCommand,
}))

vi.mock("@/lib/daytona/user-sandbox", () => ({
  isDaytonaEnabled: (userId?: string, apiKey?: string) =>
    Boolean(userId) && Boolean(apiKey ?? process.env.DAYTONA_API_KEY),
}))

const originalAuthDatabaseUrl = process.env.FLEET_PI_AUTH_DATABASE_URL
const originalDaytonaApiKey = process.env.DAYTONA_API_KEY
const originalRepoRoot = process.env.FLEET_PI_REPO_ROOT
const originalHosted = process.env.FLEET_PI_DEPLOYMENT
const roots = new Set<string>()

beforeEach(() => {
  delete process.env.FLEET_PI_AUTH_DATABASE_URL
  delete process.env.DAYTONA_API_KEY
  delete process.env.FLEET_PI_REPO_ROOT
  delete process.env.FLEET_PI_DEPLOYMENT
  mockExecuteCommand.mockReset()
  mockHostedSandboxWorkspaceFS.mockReset()
  mockLookupHostedSandbox.mockReset()
  mockLookupHostedSandbox.mockResolvedValue({
    kind: "noKey",
    volumeName: "fleet-pi-ws-user-1",
  })
  mockDurableWorkspaceFSForUser.mockReset()
  mockGetSession.mockReset()
  mockResolveUserSandboxContext.mockReset()
  mockResolveDaytonaRuntimeApiKey.mockReset()
})

afterEach(() => {
  restoreEnv("FLEET_PI_AUTH_DATABASE_URL", originalAuthDatabaseUrl)
  restoreEnv("DAYTONA_API_KEY", originalDaytonaApiKey)
  restoreEnv("FLEET_PI_REPO_ROOT", originalRepoRoot)
  restoreEnv("FLEET_PI_DEPLOYMENT", originalHosted)
  for (const root of roots) {
    rmSync(root, { force: true, recursive: true })
  }
  roots.clear()
})

describe("resolveWorkspaceContext", () => {
  it("uses the authenticated Daytona workspace context", async () => {
    const projectRoot = mkdtempSync(
      join(tmpdir(), "fleet-pi-workspace-context-")
    )
    roots.add(projectRoot)
    process.env.FLEET_PI_REPO_ROOT = projectRoot
    process.env.DAYTONA_API_KEY = "daytona-test-key"
    mockGetSession.mockResolvedValue({
      user: { email: "user@example.test", id: "user-1" },
    })
    mockResolveDaytonaRuntimeApiKey.mockResolvedValue("daytona-test-key")
    const workspaceFS = {}
    mockResolveUserSandboxContext.mockResolvedValue({
      workspaceFS,
      workspaceRoot: "/home/daytona/agent-workspace",
    })

    const context = await resolveWorkspaceContext(
      new Request("http://localhost:3000/api/workspace/tree")
    )

    expect(mockResolveUserSandboxContext).toHaveBeenCalledWith({
      userEmail: "user@example.test",
      userId: "user-1",
      apiKey: "daytona-test-key",
      surface: "workspace",
    })
    expect(context.workspaceRoot).toBe("/home/daytona/agent-workspace")
    expect(context.workspaceFS).toBe(workspaceFS)
  })

  it("throws DaytonaCredentialRequiredError (403) on FLEET_PI_DEPLOYMENT=cloudflare without BYOK", async () => {
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    mockGetSession.mockResolvedValue({
      user: { email: "user@example.test", id: "user-1" },
    })
    mockResolveDaytonaRuntimeApiKey.mockResolvedValue(undefined)

    await expect(
      resolveWorkspaceContext(
        new Request("http://localhost:3000/api/workspace/tree")
      )
    ).rejects.toBeInstanceOf(DaytonaCredentialRequiredError)

    expect(mockResolveUserSandboxContext).not.toHaveBeenCalled()
  })

  it("serves the built-in Durable Object workspace on hosted deployments without BYOK", async () => {
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    mockGetSession.mockResolvedValue({
      user: { email: "user@example.test", id: "user-1" },
    })
    mockResolveDaytonaRuntimeApiKey.mockResolvedValue(undefined)
    const durableFS = { stat: vi.fn() }
    mockDurableWorkspaceFSForUser.mockReturnValue(durableFS)

    const context = await resolveWorkspaceContext(
      new Request("http://localhost:3000/api/workspace/tree")
    )

    expect(mockDurableWorkspaceFSForUser).toHaveBeenCalledWith("user-1")
    expect(context.workspaceFS).toBe(durableFS)
    expect(context.workspaceRoot).toBe("/home/daytona/agent-workspace")
    expect(mockResolveUserSandboxContext).not.toHaveBeenCalled()
  })

  it("uses Durable storage when the hosted sandbox does not exist yet", async () => {
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    mockGetSession.mockResolvedValue({
      user: { email: "user@example.test", id: "user-1" },
    })
    mockResolveDaytonaRuntimeApiKey.mockResolvedValue("daytona-test-key")
    mockLookupHostedSandbox.mockResolvedValue({
      kind: "absent",
      volumeName: "fleet-pi-ws-user-1",
      apiKey: "daytona-test-key",
      userId: "user-1",
    })
    const durableFS = { stat: vi.fn() }
    mockDurableWorkspaceFSForUser.mockReturnValue(durableFS)

    const context = await resolveWorkspaceContext(
      new Request("http://localhost:3000/api/workspace/tree")
    )

    expect(mockLookupHostedSandbox).toHaveBeenCalledWith("user-1", {
      storedSandboxId: undefined,
    })
    expect(mockDurableWorkspaceFSForUser).toHaveBeenCalledWith("user-1")
    expect(context.workspaceFS).toBe(durableFS)
    expect(mockResolveUserSandboxContext).not.toHaveBeenCalled()
    expect(mockHostedSandboxWorkspaceFS).not.toHaveBeenCalled()
  })

  it("opens a started hosted sandbox without provisioning", async () => {
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    mockGetSession.mockResolvedValue({
      user: { email: "user@example.test", id: "user-1" },
    })
    mockResolveDaytonaRuntimeApiKey.mockResolvedValue("daytona-test-key")
    const sandbox = { id: "sandbox-1", state: "started" }
    const workspaceFS = { stat: vi.fn() }
    mockLookupHostedSandbox.mockResolvedValue({
      kind: "started",
      volumeName: "fleet-pi-ws-user-1",
      sandboxId: "sandbox-1",
      sandbox,
    })
    mockHostedSandboxWorkspaceFS.mockReturnValue(workspaceFS)

    const context = await resolveWorkspaceContext(
      new Request("http://localhost:3000/api/workspace/tree")
    )

    expect(mockHostedSandboxWorkspaceFS).toHaveBeenCalledWith(sandbox)
    expect(context.workspaceFS).toBe(workspaceFS)
    expect(context.workspaceRoot).toBe("/home/daytona/agent-workspace")
    expect(mockDurableWorkspaceFSForUser).not.toHaveBeenCalled()
    expect(mockResolveUserSandboxContext).not.toHaveBeenCalled()
  })

  it("does not read the built-in store while a hosted sandbox is stopped or unreachable", async () => {
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    mockGetSession.mockResolvedValue({
      user: { email: "user@example.test", id: "user-1" },
    })
    mockLookupHostedSandbox.mockResolvedValue({
      kind: "notReady",
      volumeName: "fleet-pi-ws-user-1",
      sandboxId: "sandbox-1",
      sandbox: { id: "sandbox-1", state: "stopped" },
    })

    await expect(
      resolveWorkspaceContext(
        new Request("http://localhost:3000/api/workspace/tree")
      )
    ).rejects.toBeInstanceOf(DaytonaSandboxNotReadyError)
    expect(mockDurableWorkspaceFSForUser).not.toHaveBeenCalled()
    expect(mockResolveUserSandboxContext).not.toHaveBeenCalled()

    mockLookupHostedSandbox.mockResolvedValue({
      kind: "unavailable",
      volumeName: "fleet-pi-ws-user-1",
    })
    await expect(
      resolveWorkspaceContext(
        new Request("http://localhost:3000/api/workspace/tree")
      )
    ).rejects.toBeInstanceOf(DaytonaSandboxNotReadyError)
    expect(mockDurableWorkspaceFSForUser).not.toHaveBeenCalled()
  })

  it("uses the bundled context for optional reads when the hosted sandbox is not ready", async () => {
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    mockGetSession.mockResolvedValue({
      user: { email: "user@example.test", id: "user-1" },
    })
    mockResolveDaytonaRuntimeApiKey.mockResolvedValue("daytona-test-key")
    mockLookupHostedSandbox.mockResolvedValue({
      kind: "notReady",
      volumeName: "fleet-pi-ws-user-1",
      sandboxId: "sandbox-1",
      sandbox: { id: "sandbox-1", state: "stopped" },
    })

    const context = await resolveWorkspaceContext(
      new Request("http://localhost:3000/api/chat/commands"),
      undefined,
      { requireDaytona: false }
    )

    expect(context.workspaceFS).toBeUndefined()
    expect(mockDurableWorkspaceFSForUser).not.toHaveBeenCalled()
    expect(mockHostedSandboxWorkspaceFS).not.toHaveBeenCalled()
  })

  it("does not provision a volume for hosted commands when a Daytona key is set", async () => {
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    mockGetSession.mockResolvedValue({
      user: { email: "user@example.test", id: "user-1" },
    })
    mockResolveDaytonaRuntimeApiKey.mockResolvedValue("daytona-test-key")
    const warmUp = vi.fn()
    mockLookupHostedSandbox.mockResolvedValue({
      kind: "absent",
      volumeName: "fleet-pi-ws-user-1",
      warmUp,
    })
    mockDurableWorkspaceFSForUser.mockReturnValue({ stat: vi.fn() })

    await resolveWorkspaceContext(
      new Request("http://localhost:3000/api/chat/commands"),
      undefined,
      { requireDaytona: false }
    )

    expect(mockResolveUserSandboxContext).not.toHaveBeenCalled()
    expect(warmUp).not.toHaveBeenCalled()
    expect(mockLookupHostedSandbox).toHaveBeenCalledWith("user-1", {
      storedSandboxId: undefined,
    })
  })

  it("does not gate chat-only surfaces (requireDaytona: false) on hosted deployments without BYOK", async () => {
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    mockGetSession.mockResolvedValue({
      user: { email: "user@example.test", id: "user-1" },
    })
    mockResolveDaytonaRuntimeApiKey.mockResolvedValue(undefined)

    const context = await resolveWorkspaceContext(
      new Request("http://localhost:3000/api/chat/commands"),
      undefined,
      { requireDaytona: false }
    )

    expect(context.workspaceFS).toBeUndefined()
    expect(mockResolveUserSandboxContext).not.toHaveBeenCalled()
  })

  it("resolves a local context when FLEET_PI_DEPLOYMENT is unset and no BYOK is present", async () => {
    mockGetSession.mockResolvedValue({
      user: { email: "user@example.test", id: "user-1" },
    })
    mockResolveDaytonaRuntimeApiKey.mockResolvedValue(undefined)

    const context = await resolveWorkspaceContext(
      new Request("http://localhost:3000/api/workspace/tree")
    )

    expect(context.workspaceRoot).toContain("agent-workspace")
    expect(context.workspaceFS).toBeUndefined()
  })
})

function restoreEnv(key: string, value: string | undefined) {
  if (value === undefined) {
    delete process.env[key]
    return
  }
  process.env[key] = value
}
