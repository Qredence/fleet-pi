import { z } from "zod"

import { wrapApiHandler } from "@/lib/api-utils"
import {
  enforceChatSessionOwnership,
  withAuthenticatedChatRequest,
} from "@/lib/auth/chat-api-auth"
import { createRequestLogger } from "@/lib/logger"
import { signalHostedTool } from "@/lib/pi/durable/hosted-agent-turn"

async function responseFields(response: Response) {
  const value: unknown = await response.json().catch(() => undefined)
  if (!value || typeof value !== "object") return {}
  const message = Reflect.get(value, "message")
  const ok = Reflect.get(value, "ok")
  return {
    message: typeof message === "string" ? message : undefined,
    ok: typeof ok === "boolean" ? ok : undefined,
  }
}

const ToolApprovalRequestSchema = z.object({
  sessionId: z.string(),
  callId: z.string(),
  decision: z.enum(["approve", "reject"]),
})

export async function toolApprovalHandler(request: Request) {
  const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID()
  const log = createRequestLogger(requestId)

  return wrapApiHandler(
    async () =>
      withAuthenticatedChatRequest(request, async ({ userId }) => {
        const body = ToolApprovalRequestSchema.parse(await request.json())
        const ownership = await enforceChatSessionOwnership({
          sessionId: body.sessionId,
          userId,
        })
        if (!ownership.ok) return ownership.response
        if (!userId) {
          return Response.json(
            { ok: false, message: "Unauthorized" },
            { status: 401 }
          )
        }
        log.info(
          { callId: body.callId, decision: body.decision },
          "tool approval"
        )
        const signaled = await signalHostedTool({
          userId,
          sessionId: body.sessionId,
          callId: body.callId,
          kind: "approval",
          decision: body.decision,
        })
        const payload = await responseFields(signaled)
        return Response.json(
          {
            ok: signaled.ok && payload.ok !== false,
            message: payload.message,
          },
          { status: signaled.ok ? 200 : signaled.status }
        )
      }),
    { log }
  )
}
