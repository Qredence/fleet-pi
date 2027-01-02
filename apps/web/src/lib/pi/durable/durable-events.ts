import { createThinkingToolPart } from "../chat-message-helpers"

import type {
  ChatMessage,
  ChatMessagePart,
  ChatToolPart,
} from "@workspace/pi-protocol/chat-types"

type ViewEntry = {
  id: string | number
  kind?: string
  model?: ReadonlyArray<ViewMessage>
}

type ViewMessage = {
  role?: string
  content?: unknown
  toolCallId?: string
  toolName?: string
  isError?: boolean
  timestamp?: number
}

type ToolSnapshot = {
  name: string
  state:
    | "input-available"
    | "input-streaming"
    | "output-available"
    | "output-error"
    | "approval-requested"
  input?: unknown
  output?: unknown
}

export async function countMessagesFromEntryPages<Cursor>(
  readPage: (
    cursor: Cursor | undefined
  ) => Promise<{ items: ReadonlyArray<ViewEntry>; next?: Cursor }>
): Promise<number> {
  let count = 0
  let cursor: Cursor | undefined
  for (;;) {
    const page = await readPage(cursor)
    count += messagesFromEntries(page.items).length
    if (page.next === undefined || Object.is(page.next, cursor)) return count
    cursor = page.next
  }
}

export type LiveToolSlot = {
  callId: string
  name: string
  status: "pending" | "running" | "sleeping" | "waiting" | "done"
  output?: string
  arguments?: unknown
}

const PARKED_TOOLS = new Set(["write", "edit", "bash"])

function isParkedApprovalTool(name: string) {
  return PARKED_TOOLS.has(name) || name.startsWith("mcp_")
}

export function messagesFromEntries(
  entries: ReadonlyArray<ViewEntry>,
  options: { thinkingState?: string } = {}
): Array<ChatMessage> {
  const messages: Array<ChatMessage> = []
  const toolStarts = new Map<string, number>()
  for (const entry of entries) {
    if (entry.kind === "pi.compaction") {
      const summary = textFromContent(entry.model?.[0]?.content)
      if (summary) {
        messages.push({
          id: `compaction-${String(entry.id)}`,
          role: "assistant",
          parts: [{ type: "compaction", text: summary }],
        })
      }
      continue
    }
    const model = entry.model ?? []
    for (const message of model) {
      if (message.role === "user") {
        const text = textFromContent(message.content)
        if (!text) continue
        messages.push({
          id: `user-${String(entry.id)}`,
          role: "user",
          parts: [{ type: "text", text }],
        })
        continue
      }
      if (message.role === "toolResult") {
        applyToolResult(messages, message, toolStarts)
        continue
      }
      const text = textFromContent(message.content)
      const thought = thinkingFromContent(message.content)
      const tools = toolCallsFromContent(message.content)
      for (const tool of tools) {
        if (message.timestamp !== undefined)
          toolStarts.set(tool.id, message.timestamp)
      }
      if (!text && !thought && tools.length === 0) continue
      const id = `assistant-${String(entry.id)}`
      messages.push({
        id,
        role: "assistant",
        parts: [
          ...(thought
            ? [
                createThinkingToolPart({
                  messageId: id,
                  thought,
                  state: options.thinkingState ?? "output-available",
                }),
              ]
            : []),
          ...(text ? [{ type: "text" as const, text }] : []),
          ...tools.map((tool) =>
            toolPart({
              id: tool.id,
              name: tool.name,
              state: "input-available",
              input: tool.input,
            })
          ),
        ],
      })
    }
  }
  return messages
}

export function applyLiveToolSlots(
  messages: Array<ChatMessage>,
  slots: ReadonlyArray<LiveToolSlot>
): Array<ChatMessage> {
  if (slots.length === 0) return messages
  const next = messages.map((message) => ({
    ...message,
    parts: message.parts.map((part) => ({ ...part })),
  }))
  for (const slot of slots) {
    const part = findToolPart(next, slot.callId)
    const state = liveToolState(slot)
    if (part) {
      part.state = state
      if (state === "approval-requested" || slot.name === "questionnaire") {
        delete part.output
      } else if (slot.output) {
        part.output = slot.output
      }
      continue
    }
    const created = toolPart({
      id: slot.callId,
      name: slot.name,
      state,
      input: slot.arguments,
      output:
        state === "approval-requested" || slot.name === "questionnaire"
          ? undefined
          : slot.output,
    })
    let host: (typeof next)[number] | undefined
    for (let index = next.length - 1; index >= 0; index -= 1) {
      const message = next[index]
      if (message.role === "assistant") {
        host = message
        break
      }
    }
    if (host) {
      host.parts = [...host.parts, created]
      continue
    }
    next.push({
      id: `live-${slot.callId}`,
      role: "assistant",
      parts: [created],
    })
  }
  return next
}

function liveToolState(slot: LiveToolSlot) {
  if (
    (slot.status === "sleeping" || slot.status === "waiting") &&
    isParkedApprovalTool(slot.name)
  ) {
    return "approval-requested"
  }
  if (slot.status === "done") return "output-available"
  if (slot.status === "running" || slot.status === "pending") {
    return "input-streaming"
  }
  return "input-available"
}

function findToolPart(messages: Array<ChatMessage>, callId: string) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const part = messages[index]?.parts.find(
      (item) => isToolPart(item) && item.toolCallId === callId
    )
    if (part && isToolPart(part)) return part
  }
  return undefined
}

function toolPart(tool: ToolSnapshot & { id: string }): ChatToolPart {
  return {
    type: `tool-${normalizeDurableToolName(tool.name)}`,
    toolCallId: tool.id,
    state: tool.state,
    input: tool.input,
    ...(tool.output === undefined ? {} : { output: tool.output }),
  }
}

function normalizeDurableToolName(toolName: string) {
  switch (toolName.toLowerCase()) {
    case "read":
      return "Read"
    case "write":
      return "Write"
    case "edit":
      return "Edit"
    case "bash":
      return "Bash"
    case "questionnaire":
    case "question":
      return "Question"
    default:
      return toolName
  }
}

function thinkingFromContent(content: unknown): string {
  if (!Array.isArray(content)) return ""
  return content
    .map((part) => {
      if (!part || typeof part !== "object") return ""
      if (!("type" in part) || part.type !== "thinking") return ""
      if (!("thinking" in part) || typeof part.thinking !== "string") return ""
      return part.thinking
    })
    .filter((thought) => thought.length > 0)
    .join("\n\n")
}

function textFromContent(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((part) => {
      if (!part || typeof part !== "object") return ""
      if ("type" in part && part.type === "text" && "text" in part) {
        return typeof part.text === "string" ? part.text : ""
      }
      return ""
    })
    .join("")
}

function toolCallsFromContent(content: unknown): Array<{
  id: string
  name: string
  input: unknown
}> {
  if (!Array.isArray(content)) return []
  const calls: Array<{ id: string; name: string; input: unknown }> = []
  for (const part of content) {
    if (!part || typeof part !== "object") continue
    if (!("type" in part) || part.type !== "toolCall") continue
    const id = "id" in part && typeof part.id === "string" ? part.id : ""
    const name =
      "name" in part && typeof part.name === "string" ? part.name : ""
    if (!id || !name) continue
    calls.push({
      id,
      name,
      input: "arguments" in part ? part.arguments : undefined,
    })
  }
  return calls
}

function isToolPart(part: ChatMessagePart): part is ChatToolPart {
  return (
    part.type !== "text" && part.type !== "error" && part.type !== "compaction"
  )
}

function applyToolResult(
  messages: Array<ChatMessage>,
  message: ViewMessage,
  toolStarts: ReadonlyMap<string, number>
) {
  const toolCallId = message.toolCallId
  if (!toolCallId) return
  const output = textFromContent(message.content)
  const state = message.isError ? "output-error" : "output-available"
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const candidate = messages[index]
    if (candidate.role !== "assistant") continue
    const part = candidate.parts.find(
      (item) => isToolPart(item) && item.toolCallId === toolCallId
    )
    if (!part || !isToolPart(part)) continue
    part.state = state
    part.output = output
    const started = toolStarts.get(toolCallId)
    if (started !== undefined && message.timestamp !== undefined) {
      part.durationMs = Math.max(0, message.timestamp - started)
    }
    return
  }
}
