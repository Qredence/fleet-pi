import { resolveAppRuntimeContext } from "@/lib/app-runtime"
import { isCloudflareDeployment } from "@/lib/deployment/environment"
import { isDurableSessionId } from "@/lib/pi/durable/durable-session"
import { readHostedDurableSession } from "@/lib/pi/durable/hosted-agent-turn"
import { hydrateChatSession } from "@/lib/pi/server"
import { readArchivedChatSession } from "@/lib/pi/server-sessions"

import type { ChatSessionMetadata } from "@workspace/pi-protocol/chat-protocol"

/**
 * Hosted history comes from its Durable Object or Neon archive. Standalone
 * sessions use the local Pi session manager.
 */
export async function readOrHydrateSession(
  userId: string | undefined,
  metadata: ChatSessionMetadata
) {
  if (isCloudflareDeployment()) {
    if (!userId)
      return Response.json({ message: "Unauthorized" }, { status: 401 })
    const session =
      isDurableSessionId(metadata.sessionId) && !metadata.sessionFile
        ? await readHostedDurableSession(userId, metadata.sessionId)
        : await readArchivedChatSession(userId, metadata)
    return session
      ? Response.json(session)
      : Response.json({ message: "Session not found" }, { status: 404 })
  }

  return Response.json(
    await hydrateChatSession(resolveAppRuntimeContext(), metadata, { userId })
  )
}
