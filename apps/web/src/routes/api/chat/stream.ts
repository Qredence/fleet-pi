import { createFileRoute } from "@tanstack/react-router"

import { wrapApiHandler } from "@/lib/api-utils"
import { withAuthenticatedChatRequest } from "@/lib/auth/chat-api-auth"
import { isCloudflareDeployment } from "@/lib/deployment/environment"
import { isDurableSessionId } from "@/lib/pi/durable/durable-session"
import { reattachHostedAgentTurn } from "@/lib/pi/durable/hosted-agent-turn"

export function getChatStreamHandler(request: Request) {
  return wrapApiHandler(() =>
    withAuthenticatedChatRequest(request, async ({ userId }) => {
      if (!userId)
        return Response.json({ message: "Unauthorized" }, { status: 401 })
      const sessionId =
        new URL(request.url).searchParams.get("sessionId") ?? undefined
      if (!isCloudflareDeployment() || !isDurableSessionId(sessionId)) {
        return Response.json({ message: "Session not found" }, { status: 404 })
      }
      return reattachHostedAgentTurn(userId, sessionId, request.signal)
    })
  )
}

export const Route = createFileRoute("/api/chat/stream")({
  server: {
    handlers: {
      GET: ({ request }) => getChatStreamHandler(request),
    },
  },
})
