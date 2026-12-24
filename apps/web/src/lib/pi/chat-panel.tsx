import { useCallback, useMemo } from "react"

import { ToolApprovalProvider } from "@workspace/hax-design/components/agent-elements/tool-approval-context"
import { FleetPiAgentChat } from "@workspace/hax-design/components/fleet-pi/chat/fleet-pi-agent-chat"
import { UiErrorBoundary } from "@workspace/hax-design/components/fleet-pi/ui-error-boundary"

import type { QuestionAnswer } from "@workspace/hax-design/components/agent-elements/question/question-prompt"
import type { FleetPiAgentChatProps } from "@workspace/hax-design/components/fleet-pi/chat/fleet-pi-agent-chat"
import type { ChatMessage, ChatStatus } from "@workspace/pi-protocol/chat-types"

type ChatPanelProps = {
  messages: Array<ChatMessage>
  status: ChatStatus
  error: Error | undefined
  inputSuggestionItems: FleetPiAgentChatProps["suggestions"]
  suppressQuestionTool: boolean
  archivedSessionId?: string
  onDeleteArchived?: (sessionId: string) => void
  inputBar: FleetPiAgentChatProps["inputBar"]
  onSend: (text: string) => void
  onOpenUIAction: (text: string) => void
  onStop: () => void
  onQuestionAnswer: (input: {
    toolCallId?: string
    answer: QuestionAnswer
  }) => void
  onToolApproval?: (input: {
    callId: string
    decision: "approve" | "reject"
  }) => void
}

export function ChatPanel({
  messages,
  status,
  error,
  inputSuggestionItems,
  suppressQuestionTool,
  archivedSessionId,
  onDeleteArchived,
  inputBar,
  onSend,
  onOpenUIAction,
  onStop,
  onQuestionAnswer,
  onToolApproval,
}: ChatPanelProps) {
  const archived = archivedSessionId !== undefined
  const isEmpty = !archived && messages.length === 0

  const handleSend = useCallback(
    (msg: { content: string }) => {
      onSend(msg.content)
    },
    [onSend]
  )

  const questionTool = useMemo<FleetPiAgentChatProps["questionTool"]>(
    () =>
      archived
        ? undefined
        : {
            submitLabel: "Continue",
            allowSkip: true,
            onAnswer: ({ toolCallId, answer }) => {
              onQuestionAnswer({ toolCallId, answer })
            },
          },
    [archived, onQuestionAnswer]
  )

  const chat = (
    <FleetPiAgentChat
      messages={messages}
      status={status}
      onSend={handleSend}
      onOpenUIAction={archived ? undefined : onOpenUIAction}
      onStop={onStop}
      questionTool={questionTool}
      suppressQuestionTool={archived || suppressQuestionTool}
      archivedSessionId={archivedSessionId}
      onDeleteArchived={onDeleteArchived}
      error={error ?? undefined}
      emptyStatePosition={archived ? "default" : "center"}
      emptySuggestionsPlacement={isEmpty ? "empty" : "input"}
      emptySuggestionsPosition="bottom"
      suggestions={archived ? undefined : inputSuggestionItems}
      inputBar={inputBar}
    />
  )
  return (
    <UiErrorBoundary>
      {onToolApproval ? (
        <ToolApprovalProvider decide={onToolApproval}>
          {chat}
        </ToolApprovalProvider>
      ) : (
        chat
      )}
    </UiErrorBoundary>
  )
}
