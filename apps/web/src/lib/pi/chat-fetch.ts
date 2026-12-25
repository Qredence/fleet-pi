import {
  clearChatAuthBearerTokenCache,
  getChatAuthBearerToken,
} from "@/lib/auth/use-auth"
import { ChatStreamEventSchema } from "@workspace/pi-protocol/chat-protocol.zod"

import type {
  ChatSessionMetadata,
  ChatStreamEvent,
} from "@workspace/pi-protocol/chat-protocol"
import type { ZodType } from "zod"

export class ChatRequestError extends Error {
  readonly status: number
  readonly body: string

  constructor(status: number, body: string) {
    super(formatChatRequestErrorMessage(status, body))
    this.name = "ChatRequestError"
    this.status = status
    this.body = body
  }
}

export const DAYTONA_CREDENTIAL_REQUIRED_MESSAGE =
  "Shell and sandbox tools need a Daytona API key. Add one in Settings → Providers. Chat and file tools on the built-in workspace work without it."

export function describeChatErrorCode(message: string) {
  return message === "daytona_credential_required"
    ? DAYTONA_CREDENTIAL_REQUIRED_MESSAGE
    : message
}

function formatChatRequestErrorMessage(status: number, body: string) {
  const trimmed = body.trim()
  if (!trimmed) return `Request failed (${status})`
  try {
    const parsed = JSON.parse(trimmed) as { message?: unknown }
    if (typeof parsed.message === "string" && parsed.message.length > 0) {
      return describeChatErrorCode(parsed.message)
    }
  } catch {
    // Keep raw body when the server did not return JSON.
  }
  return trimmed
}

export function isForbiddenSessionError(error: unknown) {
  const body =
    error instanceof ChatRequestError
      ? error.body
      : error instanceof Error
        ? error.message
        : String(error)
  return body.includes("Session belongs to another user")
}

async function withChatRequestHeaders(
  init?: RequestInit,
  forceRefresh = false
) {
  const headers = new Headers(init?.headers)

  const bearer = forceRefresh
    ? await getChatAuthBearerToken({ forceRefresh: true })
    : await getChatAuthBearerToken()
  if (bearer) {
    headers.set("Authorization", `Bearer ${bearer}`)
  }

  return headers
}

async function fetchChatResponse(url: string, init?: RequestInit) {
  const attempt = async (
    allowRetry: boolean,
    forceRefresh: boolean
  ): Promise<Response> => {
    const headers = await withChatRequestHeaders(init, forceRefresh)
    const response = await fetch(url, { ...init, headers })
    if (response.status === 401 && allowRetry) {
      clearChatAuthBearerTokenCache()
      return attempt(false, true)
    }
    if (!response.ok) {
      const body = await response.text()
      throw new ChatRequestError(response.status, body)
    }
    return response
  }

  return attempt(true, false)
}

export async function fetchJson<T>(
  url: string,
  init?: RequestInit
): Promise<T> {
  return (await (await fetchChatResponse(url, init)).json()) as T
}

export async function fetchChatStream(
  url: string,
  init: RequestInit,
  onEvent: (event: ChatStreamEvent) => void
) {
  await readChatStream(await fetchChatResponse(url, init), onEvent)
}

export async function fetchValidatedJson<T>(
  url: string,
  schema: ZodType<T>,
  init?: RequestInit
): Promise<T> {
  const data = await fetchJson<unknown>(url, init)
  return parseWithSchema(schema, data, `Response from ${url}`)
}

export async function readChatStream(
  response: Response,
  onEvent: (event: ChatStreamEvent) => void
) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error("Chat response did not include a stream")

  const decoder = new TextDecoder()
  let buffer = ""

  // Sequence tracking for critical events to detect reordering/duplication
  const expectedSequenceNumbers = new Map<string, number>()

  /** Track event sequence per session */
  function trackSequence(sessionId: string, eventType: string, seq: number) {
    const current =
      expectedSequenceNumbers.get(`${sessionId}:${eventType}`) ?? 0
    if (seq > current + 1) {
      console.warn(
        `[chat-sequence] Gap detected in ${eventType} sequence for session ${sessionId}: ` +
          `expected ${current + 1}, got ${seq}`
      )
    }
    expectedSequenceNumbers.set(`${sessionId}:${eventType}`, seq)
  }

  // Fast path: JSON.parse without Zod for high-frequency delta/thinking events
  const handleLine = (line: string) => {
    const trimmed = line.trim()
    if (!trimmed) return

    const data = JSON.parse(trimmed) as unknown
    const eventType =
      typeof data === "object" && data !== null
        ? "type" in data && (data as Record<string, unknown>).type
        : undefined

    // Extract session ID and sequence number for tracking
    const sessionId =
      typeof data === "object" && data !== null && "sessionId" in data
        ? String((data as any).sessionId)
        : undefined
    const sequenceNumber =
      typeof data === "object" && data !== null && "sequenceNumber" in data
        ? Number((data as any).sequenceNumber)
        : undefined

    // Validate only low-frequency events that carry schema-critical structure
    if (
      eventType === "start" ||
      eventType === "done" ||
      eventType === "error" ||
      eventType === "plan" ||
      eventType === "state" ||
      eventType === "tool" ||
      eventType === "snapshot" ||
      eventType === "queue" ||
      eventType === "compaction" ||
      eventType === "retry"
    ) {
      const validatedEvent = parseWithSchema(
        ChatStreamEventSchema,
        data,
        "Chat stream event"
      )

      // Track sequence for critical structural events
      if (sessionId && sequenceNumber !== undefined) {
        trackSequence(sessionId, String(validatedEvent.type), sequenceNumber)
      }

      onEvent(validatedEvent)
    } else {
      // Fast path: assume delta/thinking are well-formed NDJSON from server
      onEvent(data as ChatStreamEvent)
    }
  }

  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let newlineIndex = buffer.indexOf("\n")
      while (newlineIndex >= 0) {
        handleLine(buffer.slice(0, newlineIndex))
        buffer = buffer.slice(newlineIndex + 1)
        newlineIndex = buffer.indexOf("\n")
      }
    }
    buffer += decoder.decode()
    handleLine(buffer)
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export function parseWithSchema<T>(
  schema: ZodType<T>,
  data: unknown,
  label: string
): T {
  const parsed = schema.safeParse(data)
  if (parsed.success) return parsed.data

  throw new Error(`${label} did not match the expected contract`)
}

export function metadataUrl(metadata: ChatSessionMetadata) {
  const params = new URLSearchParams()
  if (metadata.sessionFile) params.set("sessionFile", metadata.sessionFile)
  if (metadata.sessionId) params.set("sessionId", metadata.sessionId)
  return params.toString()
}

export function labelForState(state: string) {
  switch (state) {
    case "agent_start":
      return "Agent running"
    case "turn_start":
      return "Starting turn"
    case "message_start":
      return "Receiving response"
    case "message_end":
      return "Response received"
    case "turn_end":
      return "Turn finished"
    case "agent_end":
      return undefined
    default:
      return undefined
  }
}

export type QueueState = {
  steering: Array<string>
  followUp: Array<string>
}
