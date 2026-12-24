import { useMemo } from "react"

import { normalizeSessionLabel } from "@workspace/hax-design/lib/pi/chat-helpers"

import type { SuggestionItem } from "@workspace/hax-design/components/agent-elements/input/suggestions"
import type {
  ChatMode,
  ChatResourcesResponse,
  ChatSessionInfo,
  WorkspaceTreeNode,
  WorkspaceTreeResponse,
} from "@workspace/pi-protocol/chat-protocol"
import type {
  ChatMessage,
  ChatToolPart,
} from "@workspace/pi-protocol/chat-types"

const EMPTY_SUGGESTIONS: Array<SuggestionItem> = []

export function useActiveSessionLabel({
  activeSessionId,
  messages,
  sessions,
}: {
  activeSessionId: string | undefined
  messages: Array<ChatMessage>
  sessions: Array<ChatSessionInfo>
}) {
  return useMemo(
    () => getActiveSessionLabel(activeSessionId, sessions, messages),
    [activeSessionId, messages, sessions]
  )
}

export function useChatSuggestions({
  enabled = true,
  messages,
  mode,
  resources,
  workspaceTree,
}: {
  enabled?: boolean
  messages: Array<ChatMessage>
  mode: ChatMode
  resources: ChatResourcesResponse | null
  workspaceTree: WorkspaceTreeResponse | null
}) {
  const hasAgentsFile = useMemo(
    () =>
      Boolean(resources?.agentsFiles.some((file) => file.name === "AGENTS.md")),
    [resources]
  )

  const hasFrontendSkill = useMemo(
    () => computeHasFrontendSkill(resources, workspaceTree),
    [resources, workspaceTree]
  )

  return useMemo(() => {
    if (!enabled) return EMPTY_SUGGESTIONS
    return buildContextSuggestions({
      hasAgentsFile,
      hasFrontendSkill,
      messages,
      mode,
    })
  }, [enabled, hasAgentsFile, hasFrontendSkill, messages, mode])
}

export function computeHasFrontendSkill(
  resources: ChatResourcesResponse | null,
  workspaceTree: WorkspaceTreeResponse | null
): boolean {
  if (
    resources?.skills.some((skill) =>
      `${skill.name} ${skill.description ?? ""}`
        .toLowerCase()
        .includes("frontend")
    )
  ) {
    return true
  }

  return workspaceTree
    ? treeHasNodeMatching(workspaceTree.nodes, "frontend")
    : false
}

function treeHasNodeMatching(
  nodes: ReadonlyArray<WorkspaceTreeNode>,
  needle: string
): boolean {
  for (const node of nodes) {
    if (
      node.name.toLowerCase().includes(needle) ||
      node.path.toLowerCase().includes(needle)
    ) {
      return true
    }
    if (node.children && treeHasNodeMatching(node.children, needle)) {
      return true
    }
  }
  return false
}

function buildContextSuggestions({
  hasAgentsFile,
  hasFrontendSkill,
  messages,
  mode,
}: {
  hasAgentsFile: boolean
  hasFrontendSkill: boolean
  messages: Array<ChatMessage>
  mode: ChatMode
}): Array<SuggestionItem> {
  // Mode-specific starter suggestions (Plan & Harness are mode-scoped)
  if (mode === "plan") {
    return [
      suggestionItem("plan-codebase", "Plan a codebase walkthrough"),
      suggestionItem(
        "plan-skill",
        hasFrontendSkill
          ? 'Plan around the "frontend" skill'
          : "Plan a new feature step by step"
      ),
      suggestionItem("plan-tests", "Plan the next validation steps"),
    ]
  }

  if (mode === "harness") {
    return [
      suggestionItem(
        "harness-architecture",
        "Review agent-workspace architecture"
      ),
      suggestionItem("harness-memory", "Update project memory architecture"),
      suggestionItem("harness-pi", "Check Pi resource alignment"),
    ]
  }

  // No messages — crisp Agent empty-state starters
  if (messages.length === 0) {
    return [
      suggestionItem("overview", "Summarize this project"),
      suggestionItem(
        "frontend",
        hasFrontendSkill
          ? 'Find a skill "frontend"'
          : "Explore available skills"
      ),
      suggestionItem(
        "docs",
        hasAgentsFile ? "Read AGENTS.md" : "Explore the codebase structure"
      ),
    ]
  }

  // Derive context from the last assistant and user messages without copying
  const lastAssistant = findLastMessageByRole(messages, "assistant")
  const lastUser = findLastMessageByRole(messages, "user")
  const lastUserText = extractMessageText(lastUser).toLowerCase()
  const lastAssistantText = extractMessageText(lastAssistant).toLowerCase()

  const toolTypes = new Set<string>()
  const toolFilePaths: Array<string> = []
  if (lastAssistant) {
    for (const part of lastAssistant.parts) {
      if (part.type.startsWith("tool-")) {
        toolTypes.add(part.type)
        const rawInput = (part as ChatToolPart).input
        const input = isRecord(rawInput) ? rawInput : undefined
        const filePath =
          typeof input?.file_path === "string"
            ? input.file_path
            : typeof input?.path === "string"
              ? input.path
              : undefined
        if (filePath) toolFilePaths.push(filePath)
      }
    }
  }

  // Suggestions based on what tools the assistant just used
  if (toolTypes.has("tool-Write") || toolTypes.has("tool-Edit")) {
    const editedFile =
      toolFilePaths[toolFilePaths.length - 1] ?? "the changed file"
    const shortName = editedFile.split("/").pop() ?? editedFile
    return [
      suggestionItem("review-changes", `Review the changes to ${shortName}`),
      suggestionItem("run-tests", "Run the tests"),
      suggestionItem("explain-changes", "Explain what was changed and why"),
    ]
  }

  if (toolTypes.has("tool-Read") && !toolTypes.has("tool-Write")) {
    const readFile = toolFilePaths[toolFilePaths.length - 1] ?? "the file"
    const shortName = readFile.split("/").pop() ?? readFile
    return [
      suggestionItem("summarize-file", `Summarize ${shortName}`),
      suggestionItem("suggest-improvements", "Suggest improvements"),
      suggestionItem("find-related", "Find related files"),
    ]
  }

  if (toolTypes.has("tool-Bash")) {
    return [
      suggestionItem("explain-output", "Explain the output"),
      suggestionItem("fix-issues", "Fix any issues found"),
      suggestionItem("run-again", "Run it again with different options"),
    ]
  }

  if (toolTypes.has("tool-PlanWrite")) {
    return [
      suggestionItem("execute-plan", "Execute this plan"),
      suggestionItem("refine-plan", "Refine the plan"),
      suggestionItem("explain-plan", "Explain the plan in detail"),
    ]
  }

  if (toolTypes.has("tool-resource_install")) {
    return [
      suggestionItem("use-resource", "Use the installed resource"),
      suggestionItem("list-resources", "List all available resources"),
      suggestionItem("workspace", "Show workspace files"),
    ]
  }

  // Suggestions based on user/assistant text content
  if (
    lastAssistantText.includes("error") ||
    lastAssistantText.includes("failed") ||
    lastAssistantText.includes("issue")
  ) {
    return [
      suggestionItem("fix-error", "Fix the error"),
      suggestionItem("explain-error", "Explain what went wrong"),
      suggestionItem("suggest-alternative", "Suggest an alternative approach"),
    ]
  }

  if (
    lastUserText.includes("what can you do") ||
    lastUserText.includes("help")
  ) {
    return [
      suggestionItem("frontend", 'Find a skill "frontend"'),
      suggestionItem(
        "agents",
        hasAgentsFile ? "Read AGENTS.md" : "Read the repo docs"
      ),
      suggestionItem("workspace", "Show workspace files"),
    ]
  }

  if (lastUserText.includes("skill")) {
    return [
      suggestionItem("frontend-skill", 'Find a skill "frontend"'),
      suggestionItem("memory-skill", 'Find a skill "memory"'),
      suggestionItem(
        "skill-docs",
        hasAgentsFile ? "Read AGENTS.md" : "Show workspace files"
      ),
    ]
  }

  // Generic follow-up based on the assistant's last response text
  if (lastAssistantText) {
    return [
      suggestionItem("go-deeper", "Go deeper on this"),
      suggestionItem("next-steps", "What should I do next?"),
      suggestionItem("workspace", "Show workspace files"),
    ]
  }

  return [
    suggestionItem("overview", "Summarize this project"),
    suggestionItem("workspace", "Show workspace files"),
    suggestionItem(
      "docs",
      hasAgentsFile ? "Read AGENTS.md" : "Explore the codebase structure"
    ),
  ]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function findLastMessageByRole(
  messages: ReadonlyArray<ChatMessage>,
  role: ChatMessage["role"]
): ChatMessage | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === role) return messages[i]
  }
  return undefined
}

function suggestionItem(id: string, label: string): SuggestionItem {
  return { id, label, value: label }
}

function extractMessageText(message: ChatMessage | undefined) {
  if (!message) return ""

  return message.parts
    .filter(
      (
        part
      ): part is Extract<(typeof message.parts)[number], { type: "text" }> =>
        part.type === "text" && typeof part.text === "string"
    )
    .map((part) => part.text)
    .join(" ")
}

function getActiveSessionLabel(
  activeSessionId: string | undefined,
  sessions: Array<ChatSessionInfo>,
  messages: Array<ChatMessage>
) {
  const activeSession = sessions.find(
    (session) => session.id === activeSessionId
  )
  if (activeSession) {
    return normalizeSessionLabel(
      activeSession.name ||
        activeSession.firstMessage ||
        activeSession.id.slice(0, 8)
    )
  }

  const lastUserMessage = findLastMessageByRole(messages, "user")
  const label = extractMessageText(lastUserMessage).trim()
  return normalizeSessionLabel(label) || "Session"
}
