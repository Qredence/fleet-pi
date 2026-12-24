// @vitest-environment happy-dom
import { act, renderHook, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { chatClient } from "../chat-client"
import { usePiChat } from "../use-pi-chat"

import type { ChatClient } from "../chat-client"
import type { ChatSessionInfo } from "@workspace/pi-protocol/chat-protocol"

function makeSession(
  overrides: Partial<ChatSessionInfo> = {}
): ChatSessionInfo {
  return {
    id: "session-1",
    path: ".fleet/sessions/session-1.jsonl",
    cwd: "/repo",
    created: "2026-01-01T00:00:00.000Z",
    modified: "2026-01-01T00:00:00.000Z",
    messageCount: 2,
    firstMessage: "Hello",
    ...overrides,
  }
}

function createMockClient(
  initialSessions: Array<ChatSessionInfo>,
  overrides: Partial<ChatClient> = {}
) {
  let sessions = [...initialSessions]
  const deleteSession = vi.fn<ChatClient["deleteSession"]>(async (meta) => {
    sessions = sessions.filter((item) => item.id !== meta.sessionId)
  })
  const createSession = vi.fn<ChatClient["createSession"]>(async () => ({
    session: {
      sessionId: "session-new",
      sessionFile: ".fleet/sessions/session-new.jsonl",
    },
    messages: [],
  }))
  const listSessions = vi.fn<ChatClient["listSessions"]>(async () => [
    ...sessions,
  ])
  const loadSession = vi.fn<ChatClient["loadSession"]>(async (meta) => ({
    session: meta,
    messages: [],
  }))

  const client = {
    abortSession: vi.fn(),
    answerQuestion: vi.fn(),
    attachSession: vi.fn(),
    createSession,
    decideToolApproval: vi.fn(),
    deleteSession,
    discoverModels: vi.fn(),
    eraseAccount: vi.fn(),
    forkSession: vi.fn(),
    getCommands: vi.fn(),
    getModels: vi.fn(),
    getProviders: vi.fn(),
    getResources: vi.fn(),
    getSettings: vi.fn(),
    getWorkspaceTree: vi.fn(),
    listSessions,
    loadSession,
    removeProvider: vi.fn(),
    resumeSession: vi.fn(),
    streamMessage: vi.fn(),
    updateProvider: vi.fn(),
    updateSettings: vi.fn(),
    ...overrides,
  }

  return { client, createSession, deleteSession, listSessions }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("chatClient.eraseAccount", () => {
  it("calls DELETE /api/chat/account via fetchJson", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        scope: "pi-mirror+hosted",
        message: "Erased Pi sessions and BYOK provider credentials.",
        erasedSessions: 3,
        erasedProviders: 1,
        erasedHostedTranscripts: true,
      }),
    })
    vi.stubGlobal("fetch", fetchMock)

    const result = await chatClient.eraseAccount()

    expect(result.ok).toBe(true)
    expect(result.erasedSessions).toBe(3)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe("/api/chat/account")
    expect(init.method).toBe("DELETE")
  })
})

describe("usePiChat.deleteSession", () => {
  it("deletes an inactive session without resetting the active session", async () => {
    const s1 = makeSession({ id: "s1", path: ".fleet/sessions/s1.jsonl" })
    const s2 = makeSession({ id: "s2", path: ".fleet/sessions/s2.jsonl" })
    const { client, createSession, deleteSession } = createMockClient([s1, s2])

    const persistSession = vi.fn()
    const { result } = renderHook(() =>
      usePiChat(undefined, "agent", {
        client,
        initialSessionMetadata: {
          sessionId: "s1",
          sessionFile: ".fleet/sessions/s1.jsonl",
        },
        persistSession,
      })
    )

    await waitFor(() => {
      expect(result.current.sessions).toHaveLength(2)
    })

    await act(async () => {
      await result.current.deleteSession(s2)
    })

    expect(deleteSession).toHaveBeenCalledWith({
      sessionId: "s2",
      sessionFile: ".fleet/sessions/s2.jsonl",
    })
    expect(createSession).not.toHaveBeenCalled()
    expect(result.current.sessionMetadata.sessionId).toBe("s1")
    expect(result.current.sessions.map((item) => item.id)).toEqual(["s1"])
  })

  it("starts a fresh session when deleting the active session", async () => {
    const s1 = makeSession({ id: "s1", path: ".fleet/sessions/s1.jsonl" })
    const { client, createSession, deleteSession } = createMockClient([s1])

    const persistSession = vi.fn()
    const { result } = renderHook(() =>
      usePiChat(undefined, "agent", {
        client,
        initialSessionMetadata: {
          sessionId: "s1",
          sessionFile: ".fleet/sessions/s1.jsonl",
        },
        persistSession,
      })
    )

    await waitFor(() => {
      expect(result.current.sessions).toHaveLength(1)
    })

    await act(async () => {
      await result.current.deleteSession(s1)
    })

    expect(deleteSession).toHaveBeenCalledWith({
      sessionId: "s1",
      sessionFile: ".fleet/sessions/s1.jsonl",
    })
    expect(createSession).toHaveBeenCalledTimes(1)
    expect(result.current.sessionMetadata.sessionId).toBe("session-new")
  })

  it("omits sessionFile when deleting a hosted durable session", async () => {
    const hosted = makeSession({ id: "durable:42", path: "durable:42" })
    const { client, deleteSession } = createMockClient([hosted])

    const persistSession = vi.fn()
    const { result } = renderHook(() =>
      usePiChat(undefined, "agent", {
        client,
        hostedAgentOnly: true,
        initialSessionMetadata: {},
        persistSession,
      })
    )

    await waitFor(() => {
      expect(result.current.sessions).toHaveLength(1)
    })

    await act(async () => {
      await result.current.deleteSession(hosted)
    })

    expect(deleteSession).toHaveBeenCalledWith({
      sessionId: "durable:42",
      sessionFile: undefined,
    })
  })
})
