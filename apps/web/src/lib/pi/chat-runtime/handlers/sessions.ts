import { getResponseStatus, resolveAppRuntimeContext } from "@/lib/app-runtime"
import { withAuthenticatedChatRequest } from "@/lib/auth/chat-api-auth"
import { isCloudflareDeployment } from "@/lib/deployment/environment"
import {
  listHostedDurableSessions,
  mergeDurableSessions,
} from "@/lib/pi/durable/hosted-agent-turn"
import { getErrorMessage, listChatSessions } from "@/lib/pi/server"
import { listArchivedChatSessions } from "@/lib/pi/server-sessions"

export async function listChatSessionsHandler(request: Request) {
  try {
    return await withAuthenticatedChatRequest(request, async ({ userId }) => {
      if (isCloudflareDeployment()) {
        if (!userId)
          return Response.json({ message: "Unauthorized" }, { status: 401 })
        const [archived, durable] = await Promise.all([
          listArchivedChatSessions(userId),
          listHostedDurableSessions(userId),
        ])
        return Response.json({
          sessions: mergeDurableSessions(archived, durable),
        })
      }
      const sessions = await listChatSessions(resolveAppRuntimeContext(), {
        userId,
      })
      return Response.json({ sessions })
    })
  } catch (error) {
    return Response.json(
      { message: getErrorMessage(error) },
      { status: getResponseStatus(error) }
    )
  }
}
