import { useNavigate } from "@tanstack/react-router"

import { resetAnalytics } from "@/lib/analytics/posthog"
import { signOut, useOptionalUser } from "@/lib/auth/use-auth"
import { clearBrowserChatSessions } from "@/lib/pi/use-chat-storage"
import { UsageHoverCard } from "@workspace/hax-design/components/fleet-pi/chat/usage-hover-card"
import {
  AccountMenu,
  SessionControls,
} from "@workspace/hax-design/components/fleet-pi/layout/chat-header"
import { RightPanelLauncherFromContext } from "@workspace/hax-design/components/fleet-pi/pi/right-panel-launcher"

import type {
  ChatSessionInfo,
  ChatSessionMetadata,
  ChatUsageSnapshot,
} from "@workspace/pi-protocol/chat-protocol"

type UseChatWorkspaceHeaderOptions = {
  activeSessionId: string | undefined
  activeSessionLabel: string
  sessions: Array<ChatSessionInfo>
  forkDisabled?: boolean
  onDeleteSession?: (session: ChatSessionInfo) => void
  onForkSession?: () => void
  onNewSession: () => void
  onOpenAccount?: () => void
  onResumeSession: (metadata: ChatSessionMetadata) => void
  onOpenSettings: () => void
  usage?: ChatUsageSnapshot
  contextWindow?: number
}

export function useChatWorkspaceHeader({
  activeSessionId,
  activeSessionLabel,
  sessions,
  forkDisabled,
  onDeleteSession,
  onForkSession,
  onNewSession,
  onOpenAccount,
  onResumeSession,
  onOpenSettings,
  usage,
  contextWindow,
}: UseChatWorkspaceHeaderOptions) {
  const navigate = useNavigate()
  const user = useOptionalUser()

  return {
    left: (
      <AccountMenu
        user={user}
        onSignOut={async () => {
          clearBrowserChatSessions()
          await signOut()
          resetAnalytics()
          void navigate({ to: "/" })
        }}
        onSignIn={() => void navigate({ to: "/login" })}
        onOpenAccount={onOpenAccount}
        onOpenSettings={onOpenSettings}
      />
    ),
    center: (
      <div className="flex items-center gap-2">
        <SessionControls
          activeSessionId={activeSessionId}
          activeSessionLabel={activeSessionLabel}
          forkDisabled={forkDisabled}
          sessions={sessions}
          onDeleteSession={onDeleteSession}
          onForkSession={onForkSession}
          onNewSession={onNewSession}
          onResumeSession={onResumeSession}
        />
        {usage ? (
          <UsageHoverCard usage={usage} contextWindow={contextWindow} />
        ) : null}
      </div>
    ),
    right: <RightPanelLauncherFromContext />,
  }
}
