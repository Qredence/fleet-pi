import { createFileRoute } from "@tanstack/react-router"

import { toolApprovalHandler } from "@/lib/pi/chat-runtime/handlers/tool-approval"

export const Route = createFileRoute("/api/chat/tool-approval")({
  server: {
    handlers: {
      POST: async ({ request }) => toolApprovalHandler(request),
    },
  },
})
