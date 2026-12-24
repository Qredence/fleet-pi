import { createFileRoute } from "@tanstack/react-router"

import { withAuthenticatedChatRequest } from "@/lib/auth/chat-api-auth"
import { getErrorMessage } from "@/lib/pi/error-message"
import { loadAgentWorkspaceHealth } from "@/lib/workspace/bootstrap-agent-workspace"
import { resolveWorkspaceContext } from "@/lib/workspace/workspace-context"

function toPublicWorkspaceHealth(
  health: Awaited<ReturnType<typeof loadAgentWorkspaceHealth>>
) {
  return {
    status: health.status,
    workspaceAvailable: health.workspace.available,
    bootstrapComplete: health.bootstrap.complete,
    projectionStatus: health.projection.status,
    template: health.template ?? null,
  }
}

export async function workspaceHealthHandler(request: Request) {
  return withAuthenticatedChatRequest(request, async ({ authSession }) => {
    try {
      const context = await resolveWorkspaceContext(request, authSession?.user)
      return Response.json(
        toPublicWorkspaceHealth(await loadAgentWorkspaceHealth(context))
      )
    } catch (error) {
      console.error(
        "[workspace/health] Error checking workspace health:",
        getErrorMessage(error)
      )
      return Response.json(
        {
          status: "degraded",
          workspaceAvailable: false,
          bootstrapComplete: false,
          projectionStatus: "degraded",
        },
        { status: 503 }
      )
    }
  })
}

export const Route = createFileRoute("/api/workspace/health")({
  server: {
    handlers: {
      GET: ({ request }) => workspaceHealthHandler(request),
    },
  },
})
