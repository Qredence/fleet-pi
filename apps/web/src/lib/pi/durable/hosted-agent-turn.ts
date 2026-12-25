import { getVolumeName } from "../../daytona/sandbox-names"

import { userPiDurableStub } from "./durable-binding"
import { readDurableNamespace } from "./durable-namespace"
import {
  conversationIdFromDurableSession,
  durableSessionId,
  isDurableSessionId,
} from "./durable-session"

import type {
  ChatMode,
  ChatModelSelection,
  ChatPermissionMode,
  ChatPlanAction,
  ChatSessionInfo,
  ChatSessionResponse,
} from "@workspace/pi-protocol/chat-protocol"
import type { ChatMessage } from "@workspace/pi-protocol/chat-types"

export type HostedTurnRequest = {
  prompt: string
  conversationId?: string
  operationId: string
  model?: ChatModelSelection
  mode?: ChatMode
  permissionMode?: ChatPermissionMode
  planAction?: ChatPlanAction
  whenBusy?: "steer" | "followUp"
}

export type HostedSessionSummary = {
  id: string
  firstMessage: string
  messageCount: number
  created: string
  modified: string
}

function getDurableStub(userId: string) {
  const namespace = readDurableNamespace()
  return namespace && userPiDurableStub(namespace, userId)
}

function requestHosted(userId: string, pathname: string, init?: RequestInit) {
  const stub = getDurableStub(userId)
  if (!stub) {
    return Promise.resolve(
      Response.json(
        { message: "Hosted agent runtime is unavailable." },
        { status: 503 }
      )
    )
  }
  return stub.fetch(new Request("https://user-pi-durable" + pathname, init))
}

function sessionQuery(sessionId: string) {
  return (
    "?id=" + encodeURIComponent(conversationIdFromDurableSession(sessionId))
  )
}

export function streamHostedAgentTurn(input: {
  userId: string
  prompt: string
  sessionId?: string
  operationId?: string
  model?: ChatModelSelection
  mode?: ChatMode
  permissionMode?: ChatPermissionMode
  planAction?: ChatPlanAction
  whenBusy?: "steer" | "followUp"
  signal?: AbortSignal
}): Promise<Response> {
  const body: HostedTurnRequest = {
    prompt: input.prompt,
    conversationId:
      input.sessionId && conversationIdFromDurableSession(input.sessionId),
    operationId: input.operationId ?? crypto.randomUUID(),
    model: input.model,
    mode: input.mode,
    permissionMode: input.permissionMode,
    planAction: input.planAction,
    whenBusy: input.whenBusy,
  }
  return requestHosted(input.userId, "/agent", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: input.signal,
  })
}

export function createHostedDurableSession(userId: string) {
  return requestHosted(userId, "/sessions", { method: "POST" })
}

export function reattachHostedAgentTurn(
  userId: string,
  sessionId: string,
  signal: AbortSignal
) {
  return requestHosted(userId, "/stream" + sessionQuery(sessionId), { signal })
}

export async function listHostedDurableSessions(
  userId: string
): Promise<Array<ChatSessionInfo>> {
  if (!readDurableNamespace()) return []
  const response = await requestHosted(userId, "/sessions")
  if (!response.ok) throw new Error("Hosted sessions could not be listed.")
  const { sessions } = (await response.json()) as {
    sessions: Array<HostedSessionSummary>
  }
  return sessions.map((session) => ({
    ...session,
    id: durableSessionId(session.id),
    path: "",
    cwd: getVolumeName(userId),
  }))
}

export async function readHostedDurableSession(
  userId: string,
  sessionId: string
): Promise<ChatSessionResponse | undefined> {
  const response = await requestHosted(
    userId,
    "/session" + sessionQuery(sessionId)
  )
  if (response.status === 404) return undefined
  if (!response.ok) throw new Error("Hosted session could not be read.")
  const { messages } = (await response.json()) as {
    messages: Array<ChatMessage>
  }
  return { session: { sessionId }, messages }
}

export async function deleteHostedDurableSession(
  userId: string,
  sessionId: string
): Promise<{ ok: true } | { ok: false; reason: "not-found" | "unavailable" }> {
  if (!isDurableSessionId(sessionId)) return { ok: false, reason: "not-found" }
  const response = await requestHosted(
    userId,
    "/session" + sessionQuery(sessionId),
    {
      method: "DELETE",
    }
  )
  if (response.ok) return { ok: true }
  return {
    ok: false,
    reason: response.status === 404 ? "not-found" : "unavailable",
  }
}

export function forkHostedConversation(userId: string, sessionId: string) {
  if (!isDurableSessionId(sessionId)) {
    return Promise.resolve(
      Response.json(
        { message: "Only a hosted conversation can be forked." },
        { status: 400 }
      )
    )
  }
  return requestHosted(userId, "/fork" + sessionQuery(sessionId), {
    method: "POST",
  })
}

export function signalHostedTool(input: {
  userId: string
  sessionId: string
  callId: string
  kind: "approval" | "question"
  decision?: "approve" | "reject"
  payload?: string
}) {
  if (!isDurableSessionId(input.sessionId)) {
    return Promise.resolve(
      Response.json(
        { ok: false, message: "Only a hosted conversation can be signaled." },
        { status: 400 }
      )
    )
  }
  return requestHosted(
    input.userId,
    "/signal" + sessionQuery(input.sessionId),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        callId: input.callId,
        kind: input.kind,
        decision: input.decision,
        payload: input.payload,
      }),
    }
  )
}

export function listHostedCommands(userId: string) {
  return requestHosted(userId, "/commands")
}

export async function updateHostedPermissionMode(
  userId: string,
  permissionMode: ChatPermissionMode
): Promise<boolean> {
  if (!readDurableNamespace()) return false
  const response = await requestHosted(userId, "/permission-mode", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ permissionMode }),
  })
  return response.ok
}

export function abortHostedAgentTurn(userId: string, sessionId?: string) {
  return requestHosted(
    userId,
    "/agent/abort" + (sessionId ? sessionQuery(sessionId) : ""),
    { method: "POST" }
  )
}

export async function eraseHostedDurableData(userId: string): Promise<boolean> {
  if (!readDurableNamespace()) return false
  const response = await requestHosted(userId, "/data", { method: "DELETE" })
  if (!response.ok) throw new Error("Hosted transcripts could not be erased.")
  return true
}

export function mergeDurableSessions(
  archived: Array<ChatSessionInfo>,
  durable: Array<ChatSessionInfo>
): Array<ChatSessionInfo> {
  const byId = new Map(archived.map((session) => [session.id, session]))
  for (const session of durable) byId.set(session.id, session)
  return [...byId.values()].sort((a, b) => b.modified.localeCompare(a.modified))
}
