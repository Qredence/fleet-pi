import { createFileRoute } from "@tanstack/react-router"

import { getResponseStatus } from "@/lib/app-runtime"
import { withAuthenticatedChatRequest } from "@/lib/auth/chat-api-auth"
import { listHostedCommands } from "@/lib/pi/durable/hosted-agent-turn"

export async function chatCommandsHandler(request: Request) {
  return withAuthenticatedChatRequest(request, async ({ userId }) => {
    try {
      if (process.env.FLEET_PI_DEPLOYMENT === "cloudflare") {
        if (!userId) {
          return Response.json({ message: "Unauthorized" }, { status: 401 })
        }
        return listHostedCommands(userId)
      }
      const { loadChatCommands } =
        await import("@/lib/pi/runtime/command-catalog")
      const { resolveWorkspaceContext } =
        await import("@/lib/workspace/workspace-context")
      const context = await resolveWorkspaceContext(request, undefined, {
        requireDaytona: false,
      })
      return Response.json(
        await loadChatCommands(context, {
          userId,
        })
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return Response.json({ message }, { status: getResponseStatus(error) })
    }
  })
}

export const Route = createFileRoute("/api/chat/commands")({
  server: {
    handlers: {
      GET: ({ request }) => chatCommandsHandler(request),
    },
  },
})
