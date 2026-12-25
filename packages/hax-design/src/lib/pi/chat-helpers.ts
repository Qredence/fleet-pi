import {
  Bot,
  ClipboardList,
  Hammer,
  Shield,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react"

import type { ModelOption } from "../../components/agent-elements/types"
import type {
  ChatModelInfo,
  ChatModelSelection,
  ChatPermissionMode,
} from "@workspace/pi-protocol/chat-protocol"

export type ChatModelOption = ModelOption & {
  provider: string
  modelId: string
  available?: boolean
  reasoning?: boolean
  thinkingLevel?: ChatModelInfo["defaultThinkingLevel"]
  contextWindow?: number
}

export const CHAT_MODES = [
  {
    id: "agent",
    label: "Agent",
    icon: Bot,
    description: "Full tool access",
  },
  {
    id: "plan",
    label: "Plan",
    icon: ClipboardList,
    description: "Read-only planning",
  },
  {
    id: "harness",
    label: "Harness",
    icon: Hammer,
    description: "Workspace architecture",
  },
]

export type ChatPermissionModeOption = {
  id: ChatPermissionMode
  label: string
  icon: typeof Shield
  description: string
}

export const CHAT_PERMISSION_MODES: ReadonlyArray<ChatPermissionModeOption> = [
  {
    id: "manual",
    label: "Manual",
    icon: Shield,
    description: "Ask before edits and shell commands",
  },
  {
    id: "auto",
    label: "Auto",
    icon: ShieldCheck,
    description: "Auto-approve workspace edits and read-only shell",
  },
  {
    id: "full",
    label: "Full Permission",
    icon: ShieldAlert,
    description: "Run all allowed edits and shell commands automatically",
  },
]

export function toModelOption(model: ChatModelInfo): ChatModelOption {
  return {
    id: model.key,
    name: model.name,
    provider: model.provider,
    modelId: model.id,
    available: model.available,
    reasoning: model.reasoning,
    thinkingLevel: model.defaultThinkingLevel,
    contextWindow: model.contextWindow,
  }
}

export function toModelSelection(
  model: ChatModelOption | undefined
): ChatModelSelection | undefined {
  if (!model) return undefined
  return {
    provider: model.provider,
    id: model.modelId,
    thinkingLevel: model.thinkingLevel,
  }
}

export function queueLabel(queue: {
  steering: Array<string>
  followUp: Array<string>
}) {
  const count = queue.followUp.length + queue.steering.length
  if (count === 0) return undefined
  if (queue.followUp.length > 0) {
    return `${queue.followUp.length} follow-up queued`
  }
  return `${queue.steering.length} steering message queued`
}

export { normalizeSessionLabel } from "@workspace/pi-protocol/session-label"

/**
 * Detects a 403 "Daytona not connected" failure from the chat/workspace APIs.
 * The server throws `DaytonaCredentialRequiredError` (status 403) when a
 * deployed user has no Daytona BYOK key, and the typed client surfaces it as a
 * `ChatRequestError` with `status === 403`. This helper lets UI surfaces render
 * a friendly disconnected state instead of the raw `daytona_credential_required`
 * message. It is structurally typed so hax-design need not import the app layer.
 */
export function isDaytonaNotConnectedError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  if (!(error instanceof Error)) return false
  if (error.name !== "ChatRequestError") return false
  return (error as { status?: unknown }).status === 403
}
