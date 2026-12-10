import { wrapApiHandler } from "@/lib/api-utils"
import { resolveAppRuntimeContext } from "@/lib/app-runtime"
import {
  enforceChatSessionOwnership,
  withAuthenticatedChatRequest,
} from "@/lib/auth/chat-api-auth"
import { isCloudflareDeployment } from "@/lib/deployment/environment"
import { createRequestLogger } from "@/lib/logger"
import { isLegacyChatSession } from "@/lib/pi/durable/durable-session"
import { answerChatQuestion } from "@/lib/pi/server"
import { ChatQuestionAnswerRequestSchema } from "@workspace/pi-protocol/chat-protocol.zod"

import type { ChatQuestionAnswerResponse } from "@workspace/pi-protocol/chat-protocol"

export async function questionChatHandler(request: Request) {
  const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID()
  const log = createRequestLogger(requestId)

  return wrapApiHandler(
    async () =>
      withAuthenticatedChatRequest(request, async ({ userId }) => {
        resolveAppRuntimeContext()
        const body = ChatQuestionAnswerRequestSchema.parse(await request.json())
        if (isCloudflareDeployment() && isLegacyChatSession(body)) {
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
