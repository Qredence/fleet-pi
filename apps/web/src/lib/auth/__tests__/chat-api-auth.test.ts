import { afterEach, describe, expect, it, vi } from "vitest"

import { auth } from "@/lib/auth/server"
import {
  lookupSessionIdBySessionFile,
  verifyRunOwnership,
  verifySessionOwnership,
} from "@/lib/db/pi-session-ownership-db"

import {
  enforceChatSessionOwnership,
  enforceRunOwnership,
  getChatAuthSession,
  isChatAuthRequired,
  requireHostedChatAuth,
  unauthorizedChatResponse,
  withAuthenticatedChatRequest,
} from "../chat-api-auth"
import { issueCsrfToken } from "../csrf"

vi.mock("@/lib/auth/server", () => ({
  auth: {
    api: {
      getSession: vi.fn(),
    },
  },
}))

vi.mock("@/lib/db/pi-session-ownership-db", () => ({
  verifySessionOwnership: vi.fn(),
  lookupSessionIdBySessionFile: vi.fn(),
  verifyRunOwnership: vi.fn(),
  isUserScopedEphemeralSessionFile: vi.fn(() => false),
}))

const originalHosted = process.env.FLEET_PI_DEPLOYMENT
const originalNeonAuthBase = process.env.NEON_AUTH_BASE_URL
const originalNeonAuthUrl = process.env.NEON_AUTH_URL
const originalChatRuntimeAuth = process.env.FLEET_PI_CHAT_RUNTIME_REQUIRE_AUTH

function clearDeployedChatAuthEnv() {
  delete process.env.FLEET_PI_DEPLOYMENT
  delete process.env.NEON_AUTH_BASE_URL
  delete process.env.NEON_AUTH_URL
  delete process.env.FLEET_PI_CHAT_RUNTIME_REQUIRE_AUTH
}

function restoreDeployedChatAuthEnv() {
  if (originalHosted === undefined) {
    delete process.env.FLEET_PI_DEPLOYMENT
  } else {
    process.env.FLEET_PI_DEPLOYMENT = originalHosted
  }
  if (originalNeonAuthBase === undefined) {
    delete process.env.NEON_AUTH_BASE_URL
  } else {
    process.env.NEON_AUTH_BASE_URL = originalNeonAuthBase
  }
  if (originalNeonAuthUrl === undefined) {
    delete process.env.NEON_AUTH_URL
  } else {
    process.env.NEON_AUTH_URL = originalNeonAuthUrl
  }
  if (originalChatRuntimeAuth === undefined) {
    delete process.env.FLEET_PI_CHAT_RUNTIME_REQUIRE_AUTH
  } else {
    process.env.FLEET_PI_CHAT_RUNTIME_REQUIRE_AUTH = originalChatRuntimeAuth
  }
}

afterEach(() => {
  vi.clearAllMocks()
  restoreDeployedChatAuthEnv()
})

describe("chat-api-auth", () => {
  it("requires auth on Cloudflare deployments", async () => {
    clearDeployedChatAuthEnv()
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    vi.mocked(auth.api.getSession).mockResolvedValue(null)

    const result = await requireHostedChatAuth(
      new Request("http://localhost/api/chat")
    )

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.response.status).toBe(401)
    }
  })

  it("requires auth when Neon Managed Auth is configured", async () => {
    clearDeployedChatAuthEnv()
    process.env.NEON_AUTH_BASE_URL =
      "https://ep-example.neonauth.aws.neon.tech/neondb/auth"
    vi.mocked(auth.api.getSession).mockResolvedValue(null)

    const result = await requireHostedChatAuth(
      new Request("http://localhost/api/chat")
    )

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.response.status).toBe(401)
    }
  })

  it("allows unauthenticated access outside Cloudflare and Managed Auth", async () => {
    clearDeployedChatAuthEnv()
    vi.mocked(auth.api.getSession).mockResolvedValue(null)

    const result = await requireHostedChatAuth(
      new Request("http://localhost/api/chat")
    )

    expect(result.ok).toBe(true)
  })

  it("enforces session ownership when sessionId and userId are present", async () => {
    vi.mocked(verifySessionOwnership).mockResolvedValue(false)

    const result = await enforceChatSessionOwnership({
      sessionId: "session-1",
      userId: "user-1",
    })

    expect(verifySessionOwnership).toHaveBeenCalledWith(
      "session-1",
      "user-1",
      {}
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.response.status).toBe(403)
    }
  })

  it("skips ownership checks when no session identifier is present", async () => {
    const result = await enforceChatSessionOwnership({
      userId: "user-1",
    })

    expect(verifySessionOwnership).not.toHaveBeenCalled()
    expect(result.ok).toBe(true)
  })

  it("denies sessionFile-only access on Cloudflare when mirror lookup fails", async () => {
    clearDeployedChatAuthEnv()
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    vi.mocked(lookupSessionIdBySessionFile).mockResolvedValue(undefined)
    const { isUserScopedEphemeralSessionFile } =
      await import("@/lib/db/pi-session-ownership-db")
    vi.mocked(isUserScopedEphemeralSessionFile).mockReturnValue(false)

    const result = await enforceChatSessionOwnership({
      sessionFile: "/tmp/.fleet/sessions/session.jsonl",
      userId: "user-1",
    })

    expect(lookupSessionIdBySessionFile).toHaveBeenCalled()
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.response.status).toBe(403)
    }
  })

  it("allows sessionFile-only access on Cloudflare when ephemeral JSONL exists before mirror sync", async () => {
    clearDeployedChatAuthEnv()
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    vi.mocked(lookupSessionIdBySessionFile).mockResolvedValue(undefined)
    const { isUserScopedEphemeralSessionFile } =
      await import("@/lib/db/pi-session-ownership-db")
    vi.mocked(isUserScopedEphemeralSessionFile).mockReturnValue(true)

    const result = await enforceChatSessionOwnership({
      sessionFile: "/tmp/.fleet/sessions/user-1/session.jsonl",
      userId: "user-1",
    })

    expect(verifySessionOwnership).not.toHaveBeenCalled()
    expect(result.ok).toBe(true)
  })

  it("resolves sessionFile to sessionId on Cloudflare before ownership check", async () => {
    clearDeployedChatAuthEnv()
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    vi.mocked(lookupSessionIdBySessionFile).mockResolvedValue("session-1")
    vi.mocked(verifySessionOwnership).mockResolvedValue(true)

    const result = await enforceChatSessionOwnership({
      sessionFile: "/tmp/.fleet/sessions/session.jsonl",
      userId: "user-1",
    })

    expect(verifySessionOwnership).toHaveBeenCalledWith("session-1", "user-1", {
      sessionFile: "/tmp/.fleet/sessions/session.jsonl",
    })
    expect(result.ok).toBe(true)
  })

  it("allows sessionFile-only access outside Cloudflare", async () => {
    clearDeployedChatAuthEnv()

    const result = await enforceChatSessionOwnership({
      sessionFile: "/tmp/.fleet/sessions/session.jsonl",
      userId: "user-1",
    })

    expect(verifySessionOwnership).not.toHaveBeenCalled()
    expect(result.ok).toBe(true)
  })

  it("wraps handlers with authenticated chat context", async () => {
    clearDeployedChatAuthEnv()
    vi.mocked(auth.api.getSession).mockResolvedValue({
      user: { id: "user-1", email: "user@example.com" },
    })

    const response = await withAuthenticatedChatRequest(
      new Request("http://localhost/api/chat"),
      async ({ userId }) => Response.json({ userId })
    )

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ userId: "user-1" })
  })

  it("exposes deployment detection for tests", () => {
    clearDeployedChatAuthEnv()
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    expect(isChatAuthRequired()).toBe(true)
    expect(unauthorizedChatResponse().status).toBe(401)
  })

  it("denies foreign runs when mirror ownership fails", async () => {
    vi.mocked(verifyRunOwnership).mockResolvedValue(false)

    const result = await enforceRunOwnership({
      runId: "run-1",
      userId: "user-1",
    })

    expect(verifyRunOwnership).toHaveBeenCalledWith("run-1", "user-1")
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.response.status).toBe(403)
    }
  })

  it("requires auth for run access on Cloudflare", async () => {
    clearDeployedChatAuthEnv()
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"

    const result = await enforceRunOwnership({
      runId: "run-1",
    })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.response.status).toBe(401)
    }
  })

  it("fails closed when an invalid Bearer token is sent instead of falling back to cookies", async () => {
    clearDeployedChatAuthEnv()
    process.env.NEON_AUTH_BASE_URL =
      "https://ep-example.neonauth.aws.neon.tech/neondb/auth"
    vi.mocked(auth.api.getSession).mockResolvedValue({
      user: { id: "cookie-user", email: "cookie@example.com" },
    })

    const session = await getChatAuthSession(
      new Request("https://pi.qredence.ai/api/chat/settings", {
        method: "GET",
        headers: { Authorization: "Bearer invalid.jwt.token" },
      })
    )

    expect(session).toBeNull()
    expect(auth.api.getSession).not.toHaveBeenCalled()
  })

  it("rejects cookie-only mutating API requests under Neon Managed Auth without CSRF validation", async () => {
    clearDeployedChatAuthEnv()
    process.env.NEON_AUTH_BASE_URL =
      "https://ep-example.neonauth.aws.neon.tech/neondb/auth"
    vi.mocked(auth.api.getSession).mockResolvedValue({
      user: { id: "cookie-user", email: "cookie@example.com" },
    })

    const rejected = await requireHostedChatAuth(
      new Request("https://pi.qredence.ai/api/chat/account", {
        method: "DELETE",
        headers: { Cookie: "__Secure-neon-auth.session_token=abc" },
      })
    )

    expect(rejected.ok).toBe(false)
    expect(auth.api.getSession).not.toHaveBeenCalled()

    const csrf = issueCsrfToken(
      new Request("https://pi.qredence.ai/api/chat/account")
    )
    const allowed = await requireHostedChatAuth(
      new Request("https://pi.qredence.ai/api/chat/account", {
        method: "DELETE",
        headers: {
          Origin: "https://pi.qredence.ai",
          Cookie: `fleet_pi_csrf=${csrf.token}`,
          "x-fleet-csrf-token": csrf.token,
        },
      })
    )
    expect(allowed.ok).toBe(true)
  })
})
