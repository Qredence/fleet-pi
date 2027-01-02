import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  withAuthenticatedChatRequest: vi.fn(),
  enforceChatSessionOwnership: vi.fn(),
  isChatAuthRequired: vi.fn(),
  isPiSessionMirrorEnabled: vi.fn(),
  deleteOwnedPiSession: vi.fn(),
  deleteLocalChatSession: vi.fn(),
  deleteHostedDurableSession: vi.fn(),
  isCloudflareDeployment: vi.fn(),
}))

vi.mock("@/lib/auth/chat-api-auth", () => ({
  withAuthenticatedChatRequest: mocks.withAuthenticatedChatRequest,
  enforceChatSessionOwnership: mocks.enforceChatSessionOwnership,
  isChatAuthRequired: mocks.isChatAuthRequired,
}))

vi.mock("@/lib/db/pi-session-deletion", () => ({
  deleteOwnedPiSession: mocks.deleteOwnedPiSession,
}))

vi.mock("@/lib/db/pi-session-ownership-db", () => ({
  isPiSessionMirrorEnabled: mocks.isPiSessionMirrorEnabled,
}))

vi.mock("@/lib/pi/server-sessions", () => ({
  deleteLocalChatSession: mocks.deleteLocalChatSession,
}))

vi.mock("@/lib/deployment/environment", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    isCloudflareDeployment: mocks.isCloudflareDeployment,
  }
})

vi.mock("@/lib/pi/durable/hosted-agent-turn", () => ({
  deleteHostedDurableSession: mocks.deleteHostedDurableSession,
  readHostedDurableSession: vi.fn(),
}))

vi.mock("@/lib/api-utils", () => ({
  wrapApiHandler: (handler: () => Promise<Response>) => handler(),
}))

vi.mock("@/lib/app-runtime", () => ({
  resolveAppRuntimeContext: vi.fn(() => ({})),
}))

vi.mock("@/lib/pi/server", () => ({
  hydrateChatSession: vi.fn(),
}))

describe("deleteChatSessionHandler", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.isCloudflareDeployment.mockReturnValue(true)
    mocks.isChatAuthRequired.mockReturnValue(true)
    mocks.isPiSessionMirrorEnabled.mockReturnValue(true)
    mocks.withAuthenticatedChatRequest.mockImplementation(
      async (
        _request: Request,
        handler: (input: { userId: string | undefined }) => unknown
      ) => handler({ userId: "user-1" })
    )
    mocks.enforceChatSessionOwnership.mockResolvedValue({ ok: true })
  })

  it("routes durable hosted sessions to the Durable Object delete endpoint", async () => {
    mocks.deleteHostedDurableSession.mockResolvedValue({ ok: true })
    const { deleteChatSessionHandler } = await import("../session")
    const response = await deleteChatSessionHandler(
      new Request("https://app.example/api/chat/session?sessionId=durable:9")
    )
    expect(response.status).toBe(200)
    expect(mocks.deleteHostedDurableSession).toHaveBeenCalledWith(
      "user-1",
      "durable:9"
    )
    expect(mocks.deleteOwnedPiSession).not.toHaveBeenCalled()
  })

  it("keeps JSONL deletes on the mirror path", async () => {
    mocks.isCloudflareDeployment.mockReturnValue(true)
    mocks.deleteOwnedPiSession.mockResolvedValue({
      deleted: true,
      sessionId: "legacy",
      sessionFile: "/tmp/session.jsonl",
    })
    const { deleteChatSessionHandler } = await import("../session")
    const response = await deleteChatSessionHandler(
      new Request(
        "https://app.example/api/chat/session?sessionId=legacy&sessionFile=%2Ftmp%2Fsession.jsonl"
      )
    )
    expect(response.status).toBe(200)
    expect(mocks.deleteOwnedPiSession).toHaveBeenCalled()
    expect(mocks.deleteHostedDurableSession).not.toHaveBeenCalled()
  })

  it("deletes local standalone sessions when auth and mirror are disabled", async () => {
    mocks.isCloudflareDeployment.mockReturnValue(false)
    mocks.isChatAuthRequired.mockReturnValue(false)
    mocks.isPiSessionMirrorEnabled.mockReturnValue(false)
    mocks.withAuthenticatedChatRequest.mockImplementation(
      async (
        _request: Request,
        handler: (input: { userId: string | undefined }) => unknown
      ) => handler({ userId: undefined })
    )
    mocks.deleteLocalChatSession.mockResolvedValue({
      deleted: true,
      sessionId: "local-1",
      sessionFile: "/tmp/local-1.jsonl",
    })

    const { deleteChatSessionHandler } = await import("../session")
    const response = await deleteChatSessionHandler(
      new Request(
        "https://app.example/api/chat/session?sessionId=local-1&sessionFile=%2Ftmp%2Flocal-1.jsonl"
      )
    )
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      ok: true,
      sessionId: "local-1",
      sessionFile: "/tmp/local-1.jsonl",
    })
    expect(mocks.deleteLocalChatSession).toHaveBeenCalledWith(
      {},
      { sessionId: "local-1", sessionFile: "/tmp/local-1.jsonl" },
      { userId: undefined }
    )
    expect(mocks.deleteOwnedPiSession).not.toHaveBeenCalled()
  })

  it("returns 401 when auth is required and userId is missing", async () => {
    mocks.isCloudflareDeployment.mockReturnValue(false)
    mocks.isChatAuthRequired.mockReturnValue(true)
    mocks.isPiSessionMirrorEnabled.mockReturnValue(false)
    mocks.withAuthenticatedChatRequest.mockImplementation(
      async (
        _request: Request,
        handler: (input: { userId: string | undefined }) => unknown
      ) => handler({ userId: undefined })
    )

    const { deleteChatSessionHandler } = await import("../session")
    const response = await deleteChatSessionHandler(
      new Request("https://app.example/api/chat/session?sessionId=local-1")
    )
    expect(response.status).toBe(401)
    expect(mocks.deleteLocalChatSession).not.toHaveBeenCalled()
    expect(mocks.deleteOwnedPiSession).not.toHaveBeenCalled()
    expect(mocks.deleteHostedDurableSession).not.toHaveBeenCalled()
  })
})
