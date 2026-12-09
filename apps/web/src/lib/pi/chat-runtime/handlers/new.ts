import { getResponseStatus, resolveAppRuntimeContext } from "@/lib/app-runtime"
import { withAuthenticatedChatRequest } from "@/lib/auth/chat-api-auth"
import { isCloudflareDeployment } from "@/lib/deployment/environment"
import { createHostedDurableSession } from "@/lib/pi/durable/hosted-agent-turn"
import { createNewChatSession, getErrorMessage } from "@/lib/pi/server"

export async function newChatHandler(request: Request) {
  try {
    return await withAuthenticatedChatRequest(request, async ({ userId }) => {
      if (isCloudflareDeployment()) {
        if (!userId)
          return Response.json({ message: "Unauthorized" }, { status: 401 })
        return createHostedDurableSession(userId)
      }
      return Response.json(
        await createNewChatSession(resolveAppRuntimeContext(), { userId })
      )
    })
  } catch (error) {
    return Response.json(
      { message: getErrorMessage(error) },
      { status: getResponseStatus(error) }
    )
  }
}
