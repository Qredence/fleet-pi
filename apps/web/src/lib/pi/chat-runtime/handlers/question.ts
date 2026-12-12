import { wrapApiHandler } from "@/lib/api-utils"
import { resolveAppRuntimeContext } from "@/lib/app-runtime"
import {
  enforceChatSessionOwnership,
  withAuthenticatedChatRequest,
} from "@/lib/auth/chat-api-auth"
import { createRequestLogger } from "@/lib/logger"
import { isLegacyChatSession } from "@/lib/pi/durable/durable-session"
import { signalHostedTool } from "@/lib/pi/durable/hosted-agent-turn"
import { ChatQuestionAnswerRequestSchema } from "@workspace/pi-protocol/chat-protocol.zod"

import type { ChatQuestionAnswerResponse } from "@workspace/pi-protocol/chat-protocol"

function stringField(value: object, key: string) {
  const field: unknown = Reflect.get(value, key)
  return typeof field === "string" ? field : undefined
}

async function responseFields(response: Response) {
  const value: unknown = await response.json().catch(() => undefined)
  if (!value || typeof value !== "object") return {}
  const mode = stringField(value, "mode")
  const planAction = stringField(value, "planAction")
  return {
    message: stringField(value, "message"),
    ...(mode === "agent" || mode === "plan" || mode === "harness"
      ? { mode }
      : {}),
    ...(planAction === "execute" || planAction === "refine"
      ? { planAction }
      : {}),
  }
}

export async function questionChatHandler(request: Request) {
  const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID()
  const log = createRequestLogger(requestId)

  return wrapApiHandler(
    async () =>
      withAuthenticatedChatRequest(request, async ({ userId }) => {
        resolveAppRuntimeContext()
        const body = ChatQuestionAnswerRequestSchema.parse(await request.json())
        if (
          process.env.FLEET_PI_DEPLOYMENT === "cloudflare" &&
          isLegacyChatSession(body)
        ) {
          return Response.json(
            { ok: false, message: "Archived chats are read-only." },
            { status: 409 }
          )
        }
        const ownership = await enforceChatSessionOwnership({
          sessionId: body.sessionId,
          sessionFile: body.sessionFile,
          userId,
        })
        if (!ownership.ok) {
          return ownership.response
        }

        log.info({ toolCallId: body.toolCallId }, "question answer received")
        if (process.env.FLEET_PI_DEPLOYMENT === "cloudflare") {
          if (!userId || !body.sessionId || !body.toolCallId) {
            return Response.json(
              {
                ok: false,
                message: "A hosted question needs a session and call.",
              },
              { status: 400 }
            )
          }
          const signaled = await signalHostedTool({
            userId,
            sessionId: body.sessionId,
            callId: body.toolCallId,
            kind: "question",
            payload: JSON.stringify(body.answer),
          })
          const payload = await responseFields(signaled)
          return Response.json(
            {
              ok: signaled.ok,
              ...payload,
            } satisfies ChatQuestionAnswerResponse,
            { status: signaled.ok ? 200 : signaled.status }
          )
        }
        const { answerChatQuestion } = await import("@/lib/pi/server-runtime")
        const result: ChatQuestionAnswerResponse = answerChatQuestion({
          ...body,
          userId,
        })
        log.info({ ok: result.ok }, "question answer processed")
        return Response.json(result, { status: result.ok ? 200 : 404 })
      }),
    { log }
  )
}
