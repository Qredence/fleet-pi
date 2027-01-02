import { wrapApiHandler } from "@/lib/api-utils"
import { resolveAppRuntimeContext } from "@/lib/app-runtime"
import {
  enforceChatSessionOwnership,
  isChatAuthRequired,
  withAuthenticatedChatRequest,
} from "@/lib/auth/chat-api-auth"
import { deleteOwnedPiSession } from "@/lib/db/pi-session-deletion"
import { isPiSessionMirrorEnabled } from "@/lib/db/pi-session-ownership-db"
import { isCloudflareDeployment } from "@/lib/deployment/environment"
import { readOrHydrateSession } from "@/lib/pi/chat-runtime/session-read"
import { isDurableSessionId } from "@/lib/pi/durable/durable-session"
import { deleteHostedDurableSession } from "@/lib/pi/durable/hosted-agent-turn"
import { deleteLocalChatSession } from "@/lib/pi/server-sessions"

import type { ChatSessionMetadata } from "@workspace/pi-protocol/chat-protocol"

function deleteStatusForReason(reason: string | undefined) {
  switch (reason) {
    case "mirror-disabled":
      return 501
    case "session-not-owned-or-missing":
      return 404
    case "mirror-unavailable":
      return 503
    default:
      return 500
  }
}

export async function getChatSessionHandler(request: Request) {
  return wrapApiHandler(async () =>
    withAuthenticatedChatRequest(request, async ({ userId }) => {
      const params = new URL(request.url).searchParams
      const metadata: ChatSessionMetadata = {
        sessionFile: params.get("sessionFile") ?? undefined,
        sessionId: params.get("sessionId") ?? undefined,
      }
      const ownership = await enforceChatSessionOwnership({
        sessionId: metadata.sessionId,
        sessionFile: metadata.sessionFile,
        userId,
      })
      if (!ownership.ok) {
        return ownership.response
      }

      return readOrHydrateSession(userId, metadata)
    })
  )
}

export async function deleteChatSessionHandler(request: Request) {
  return wrapApiHandler(async () =>
    withAuthenticatedChatRequest(request, async ({ userId }) => {
      if (!userId && isChatAuthRequired()) {
        return Response.json({ message: "Unauthorized" }, { status: 401 })
      }

      const params = new URL(request.url).searchParams
      const sessionId = params.get("sessionId") ?? undefined
      const sessionFile = params.get("sessionFile") ?? undefined
      const ownership = await enforceChatSessionOwnership({
        sessionId,
        sessionFile,
        userId,
      })
      if (!ownership.ok) {
        return ownership.response
      }

      if (
        isCloudflareDeployment() &&
        userId &&
        sessionId &&
        isDurableSessionId(sessionId) &&
        !sessionFile
      ) {
        const durableDelete = await deleteHostedDurableSession(
          userId,
          sessionId
        )
        if (!durableDelete.ok) {
          const status = durableDelete.reason === "not-found" ? 404 : 503
          return Response.json(
            {
              ok: false,
              reason:
                durableDelete.reason === "not-found"
                  ? "session-not-owned-or-missing"
                  : "delete-failed",
            },
            { status }
          )
        }
        return Response.json({
          ok: true,
          sessionId,
          sessionFile: undefined,
        })
      }

      if (!isCloudflareDeployment() && !isPiSessionMirrorEnabled()) {
        const localResult = await deleteLocalChatSession(
          resolveAppRuntimeContext(),
          { sessionId, sessionFile },
          { userId }
        )
        if (!localResult.deleted) {
          return Response.json(
            {
              ok: false,
              reason: localResult.reason ?? "delete-failed",
            },
            { status: deleteStatusForReason(localResult.reason) }
          )
        }
        return Response.json({
          ok: true,
          sessionId: localResult.sessionId,
          sessionFile: localResult.sessionFile,
        })
      }

      if (!userId) {
        return Response.json({ message: "Unauthorized" }, { status: 401 })
      }

      const result = await deleteOwnedPiSession({
        sessionId,
        sessionFile,
        userId,
      })

      if (!result.deleted) {
        return Response.json(
          {
            ok: false,
            reason: result.reason ?? "delete-failed",
          },
          { status: deleteStatusForReason(result.reason) }
        )
      }

      return Response.json({
        ok: true,
        sessionId: result.sessionId,
        sessionFile: result.sessionFile,
      })
    })
  )
}
