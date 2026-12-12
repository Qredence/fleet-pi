import { getResponseStatus, resolveAppRuntimeContext } from "@/lib/app-runtime"
import {
  enforceChatSessionOwnership,
  withAuthenticatedChatRequest,
} from "@/lib/auth/chat-api-auth"
import { createRequestLogger } from "@/lib/logger"
import { isLegacyChatSession } from "@/lib/pi/durable/durable-session"
import { streamHostedAgentTurn } from "@/lib/pi/durable/hosted-agent-turn"
import { sanitizePii } from "@/lib/pii/sanitizer"
import { ChatRequestSchema } from "@workspace/pi-protocol/chat-protocol.zod"

import type {
  ChatRequest,
  ChatStreamEvent,
} from "@workspace/pi-protocol/chat-protocol"

export async function postChatHandler(request: Request) {
  const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID()
  const log = createRequestLogger(requestId)

  return withAuthenticatedChatRequest(request, async ({ authSession }) => {
    try {
      const body = ChatRequestSchema.parse(await request.json()) as ChatRequest
      body.userId = undefined
      body.userEmail = undefined
      if (authSession?.user) {
        body.userId = authSession.user.id
        body.userEmail = authSession.user.email ?? undefined
      }
      const rawPrompt =
        typeof body.message === "string" ? body.message.trim() : ""
      const prompt = sanitizePii(rawPrompt)

      const ownership = await enforceChatSessionOwnership({
        sessionId: body.sessionId,
        sessionFile: body.sessionFile,
        userId: authSession?.user.id,
      })
      if (!ownership.ok) {
        return ownership.response
      }

      log.info(
        { mode: body.mode, hasMessage: Boolean(prompt) },
        "chat request received"
      )

      if (!prompt) {
        log.warn("missing message in chat request")
        return new Response("Missing message", { status: 400 })
      }

      if (process.env.FLEET_PI_DEPLOYMENT === "cloudflare") {
        if (!body.userId) {
          return Response.json({ message: "Unauthorized" }, { status: 401 })
        }
        if (isLegacyChatSession(body)) {
          return Response.json(
            {
              message:
                "This chat is archived. Start a new chat to send a message.",
            },
            { status: 409 }
          )
        }
        return await streamHostedAgentTurn({
          userId: body.userId,
          prompt,
          sessionId: body.sessionId,
          operationId: body.operationId,
          model: body.model,
          mode: body.mode,
          planAction: body.planAction,
          whenBusy: body.streamingBehavior,
          signal: request.signal,
        })
      }

      const { handleChatTurn } = await import("@/lib/pi/handle-chat-turn")
      const { createRunProvenanceRecorder } =
        await import("@/lib/pi/run-provenance")
      const { queuePromptOnActiveSession } =
        await import("@/lib/pi/server-runtime")

      if (body.streamingBehavior) {
        const queued = await queuePromptOnActiveSession(
          body,
          prompt,
          body.streamingBehavior
        )
        if (queued) {
          log.info(
            { streamingBehavior: body.streamingBehavior },
            "prompt queued on active session"
          )
          return streamEvents([
            {
              type: "queue",
              steering: queued.steering,
              followUp: queued.followUp,
            },
          ])
        }
      }

      const runtimeContext = resolveAppRuntimeContext()
      const recorder = createRunProvenanceRecorder(runtimeContext, {
        mode: body.mode,
        planAction: body.planAction,
        userId: body.userId,
      })

      const readable = new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            for await (const event of handleChatTurn({
              body,
              signal: request.signal,
              recorder,
              runtimeContext,
              prompt,
              requestId,
            })) {
              controller.enqueue(encodeEvent(event))
            }
            log.info("chat stream completed")
          } catch (error) {
            const message = getErrorMessage(error)
            log.error({ error: message }, "chat stream error")
            try {
              controller.enqueue(encodeEvent({ type: "error", message }))
            } catch {
              // stream may already be errored or closed by the client
            }
          } finally {
            void recorder.close()
            controller.close()
          }
        },
      })

      return createNdjsonResponse(readable)
    } catch (error) {
      log.error({ error: getErrorMessage(error) }, "chat request failed")
      return Response.json(
        { message: getErrorMessage(error) },
        { status: getResponseStatus(error) }
      )
    }
  })
}

function getErrorMessage(error: unknown) {
  if (error instanceof Error) return error.message
  return String(error)
}

const encoder = new TextEncoder()

function encodeEvent(event: unknown) {
  return encoder.encode(`${JSON.stringify(event)}\n`)
}

function streamEvents(events: Array<ChatStreamEvent>) {
  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encodeEvent(event))
      }
      controller.close()
    },
  })

  return createNdjsonResponse(readable)
}

function createNdjsonResponse(readable: ReadableStream<Uint8Array>) {
  return new Response(readable, {
    headers: {
      "Cache-Control": "no-cache",
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  })
}
