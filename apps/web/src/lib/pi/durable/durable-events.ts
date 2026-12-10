import type {
  ChatMessage,
  ChatToolPart,
} from "@workspace/pi-protocol/chat-types"

type ViewEntry = {
  id: string | number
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
  state: "input-available" | "output-available" | "output-error"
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

export function messagesFromEntries(
  entries: ReadonlyArray<ViewEntry>
): Array<ChatMessage> {
  const messages: Array<ChatMessage> = []
  const toolStarts = new Map<string, number>()
  for (const entry of entries) {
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
      const tools = toolCallsFromContent(message.content)
      for (const tool of tools) {
        if (message.timestamp !== undefined)
          toolStarts.set(tool.id, message.timestamp)
      }
      if (!text && tools.length === 0) continue
      messages.push({
        id: `assistant-${String(entry.id)}`,
        role: "assistant",
        parts: [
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
    default:
      return toolName
  }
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

function isToolPart(part: ChatMessage["parts"][number]): part is ChatToolPart {
  return part.type !== "text" && part.type !== "error"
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
