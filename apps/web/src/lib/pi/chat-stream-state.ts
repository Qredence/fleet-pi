import {
  DAYTONA_CREDENTIAL_REQUIRED_MESSAGE,
  labelForState,
} from "./chat-fetch"
import {
  appendAssistantDelta,
  createTextMessage,
  upsertAssistantThinkingPart,
  upsertAssistantToolPart,
} from "./chat-message-helpers"

import type { QueueState } from "./chat-fetch"
import type {
  ChatSessionMetadata,
  ChatStreamEvent,
  ChatUsageSnapshot,
  ChatWorkspaceStatus,
} from "@workspace/pi-protocol/chat-protocol"
import type { ChatMessage } from "@workspace/pi-protocol/chat-types"

export type ChatStreamSnapshot = {
  activityLabel?: string
  messages: Array<ChatMessage>
  planLabel?: string
  usage?: ChatUsageSnapshot
  queue: QueueState
  sessionMetadata: ChatSessionMetadata
}

export type ChatStreamTransition = {
  assistantId: string | null
  snapshot: ChatStreamSnapshot
}

export const EMPTY_QUEUE_STATE: QueueState = {
  steering: [],
  followUp: [],
}

export const DAYTONA_SANDBOX_NOT_READY_MESSAGE =
  "Daytona workspace is still starting. Chat works without file and shell tools until the sandbox is ready."

function workspaceUnavailableLabel(workspace: ChatWorkspaceStatus) {
  if (workspace.toolsAvailable) return undefined
  switch (workspace.reason) {
    case "daytona_credential_required":
      return DAYTONA_CREDENTIAL_REQUIRED_MESSAGE
    case "daytona_sandbox_not_ready":
      return DAYTONA_SANDBOX_NOT_READY_MESSAGE
    default: {
      const unreachable: never = workspace.reason
      return unreachable
    }
  }
}

/** `null` clears the field. A missing field keeps the previous snapshot value. */
function clearedSnapshotField<T>(
  value: T | null | undefined,
  previous: T | undefined
) {
  if (value === null) return undefined
  if (value === undefined) return previous
  return value
}

export function applyChatStreamEvent(
  transition: ChatStreamTransition,
  event: ChatStreamEvent
): ChatStreamTransition {
  const { assistantId, snapshot } = transition

  if (event.type === "snapshot") {
    const messages = new Map<string, ChatMessage>()
    if (!event.replace) {
      for (const message of snapshot.messages) {
        if (message.id !== assistantId) messages.set(message.id, message)
      }
    }
    for (const message of event.messages) messages.set(message.id, message)
    if (event.draft) messages.set(event.draft.id, event.draft)
    return {
      assistantId: event.draft?.id ?? null,
      snapshot: {
        ...snapshot,
        messages: [...messages.values()],
        activityLabel: event.activityLabel,
        planLabel: clearedSnapshotField(event.planLabel, snapshot.planLabel),
        usage: clearedSnapshotField(event.usage, snapshot.usage),
        queue: { steering: event.steering, followUp: event.followUp },
        sessionMetadata: {
          ...snapshot.sessionMetadata,
          sessionId: event.sessionId,
        },
      },
    }
  }

  if (event.type === "start") {
    return {
      assistantId: event.id,
      snapshot: {
        ...snapshot,
        activityLabel: event.sessionReset
          ? "Started a fresh Pi session"
          : event.workspace?.toolsAvailable === false
            ? workspaceUnavailableLabel(event.workspace)
            : event.diagnostics?.[0],
        messages: [
          ...snapshot.messages,
          createTextMessage("assistant", "", event.id),
        ],
        sessionMetadata: {
          sessionFile: event.sessionFile,
          sessionId: event.sessionId,
        },
      },
    }
  }

  if (event.type === "delta" && assistantId) {
    return {
      assistantId,
      snapshot: {
        ...snapshot,
        messages: appendAssistantDelta(
          snapshot.messages,
          assistantId,
          event.text
        ),
      },
    }
  }

  if (event.type === "thinking" && assistantId) {
    return {
      assistantId,
      snapshot: {
        ...snapshot,
        messages: upsertAssistantThinkingPart(
          snapshot.messages,
          assistantId,
          event.text
        ),
      },
    }
  }

  if (event.type === "tool" && assistantId) {
    return {
      assistantId,
      snapshot: {
        ...snapshot,
        messages: upsertAssistantToolPart(
          snapshot.messages,
          assistantId,
          event.part
        ),
      },
    }
  }

  if (event.type === "queue") {
    return {
      assistantId,
      snapshot: {
        ...snapshot,
        queue: { steering: event.steering, followUp: event.followUp },
      },
    }
  }

  if (event.type === "plan") {
    return {
      assistantId,
      snapshot: {
        ...snapshot,
        planLabel: event.message,
      },
    }
  }

  if (event.type === "state") {
    return {
      assistantId,
      snapshot: {
        ...snapshot,
        activityLabel: labelForState(event.state.name),
      },
    }
  }

  if (event.type === "compaction") {
    return {
      assistantId,
      snapshot: {
        ...snapshot,
        activityLabel: compactionActivityLabel(event),
      },
    }
  }

  if (event.type === "retry") {
    return {
      assistantId,
      snapshot: {
        ...snapshot,
        activityLabel:
          event.phase === "start"
            ? `Retrying request ${event.attempt}/${event.maxAttempts}`
            : event.success
              ? "Retry succeeded"
              : "Retry failed",
      },
    }
  }

  if (event.type === "done") {
    return {
      assistantId: null,
      snapshot: {
        ...snapshot,
        activityLabel: event.stopReason === "aborted" ? "Stopped" : undefined,
        messages: replaceOrAppendMessage(snapshot.messages, event.message),
        queue: EMPTY_QUEUE_STATE,
        sessionMetadata: {
          sessionFile: event.sessionFile,
          sessionId: event.sessionId,
        },
      },
    }
  }

  return transition
}

function compactionActivityLabel(
  event: Extract<ChatStreamEvent, { type: "compaction" }>
) {
  switch (event.phase) {
    case "start":
      return "Compacting session"
    case "end":
      if (event.willRetry) return "Compaction will retry"
      if (event.aborted) return "Compaction aborted"
      if (event.errorMessage) return "Compaction failed"
      return "Compaction finished"
    default: {
      const unreachable: never = event
      return unreachable
    }
  }
}

function replaceOrAppendMessage(
  messages: Array<ChatMessage>,
  nextMessage: ChatMessage
) {
  return messages.some((message) => message.id === nextMessage.id)
    ? messages.map((message) =>
        message.id === nextMessage.id ? nextMessage : message
      )
    : [...messages, nextMessage]
}
