import { posix } from "node:path"

import { defineExtension, hook, ToolTask } from "@earendil-works/pi-durable"

import { evaluatePlanCommand } from "../command-policy"
import { USER_VOLUME_ROOT, classifyToolPath } from "../mutation-tier"

import {
  HOSTED_PARK_DEADLINE_MS,
  QuestionnaireSignal,
  ToolApprovalSignal,
} from "./hosted-signals"
import {
  hostedBashBlock,
  hostedPathBlock,
  hostedWriteBlock,
} from "./hosted-tool-registry"

import type { SignalState } from "@earendil-works/pi-durable"
import type {
  ChatMode,
  ChatPermissionMode,
} from "@workspace/pi-protocol/chat-protocol"

export function normalizePermissionMode(value: unknown): ChatPermissionMode {
  return value === "auto" || value === "full" ? value : "manual"
}

export function isHostedMcpToolName(name: string): boolean {
  return name.startsWith("mcp_")
}

const AUTO_BASH_DISALLOWED_SYNTAX = [
  /\$\(/,
  /`/,
  /(^|[^<])>(?!>)/,
  />>/,
  /<\(/,
  />\(/,
  /\|\|/,
  /\b(?:bash|sh|zsh|fish)\s+-c\b/i,
  /\b(?:node|python|python3|perl|ruby)\s+-[ce]\b/i,
]

const PROTECTED_PATH_MENTION = /(?:^|[\s"'`/])(?:system|evals)(?:\/|$|\s|["'`])/

function hasDisallowedControlChars(command: string): boolean {
  for (const char of command) {
    const code = char.charCodeAt(0)
    if (
      (code >= 0 && code <= 8) ||
      (code >= 10 && code <= 31) ||
      code === 127
    ) {
      return true
    }
  }
  return false
}

function splitAutoBashClauses(command: string): Array<string> | null {
  const clauses: Array<string> = []
  let current = ""
  let quote: '"' | "'" | undefined
  let escaped = false

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? ""
    if (escaped) {
      current += char
      escaped = false
      continue
    }
    if (char === "\\" && quote !== "'") {
      current += char
      escaped = true
      continue
    }
    if (quote) {
      current += char
      if (char === quote) quote = undefined
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
      continue
    }
    if (char === ";") {
      const trimmed = current.trim()
      if (trimmed) clauses.push(trimmed)
      current = ""
      continue
    }
    if (char === "&" && command[index + 1] === "&") {
      const trimmed = current.trim()
      if (trimmed) clauses.push(trimmed)
      current = ""
      index += 1
      continue
    }
    // Reject background `&` outside `&&`.
    if (char === "&") return null
    current += char
  }

  if (quote || escaped) return null
  const trimmed = current.trim()
  if (trimmed) clauses.push(trimmed)
  return clauses
}

function parseWorkspaceCdTarget(clause: string): string | undefined {
  const match = /^cd\s+(.+)$/.exec(clause)
  if (!match) return undefined
  const raw = match[1].trim()
  if (!raw) return undefined
  const unquoted =
    (raw.startsWith('"') && raw.endsWith('"')) ||
    (raw.startsWith("'") && raw.endsWith("'"))
      ? raw.slice(1, -1)
      : raw
  if (!unquoted || unquoted.startsWith("-") || /[\s~$*?[\]{}]/.test(unquoted)) {
    return undefined
  }
  return unquoted
}

/**
 * Safe read-only bash commands that `auto` permission mode may run without
 * pausing: anything Plan mode allows, plus `;` / `&&` chains combining
 * workspace-bounded `cd` clauses with Plan-allowed read-only clauses.
 */
export function isAutoApprovableBashCommand(command: string): boolean {
  if (!command || typeof command !== "string") return false
  const trimmed = command.trim()
  if (!trimmed || trimmed.length > 10_000) return false
  if (hasDisallowedControlChars(trimmed)) return false
  if (PROTECTED_PATH_MENTION.test(trimmed)) return false
  if (evaluatePlanCommand(trimmed).allowed) return true
  if (AUTO_BASH_DISALLOWED_SYNTAX.some((pattern) => pattern.test(trimmed))) {
    return false
  }
  const clauses = splitAutoBashClauses(trimmed)
  if (!clauses || clauses.length === 0) return false

  let cwd = USER_VOLUME_ROOT
  let hasReadClause = false
  for (const clause of clauses) {
    if (clause === "cd" || clause.startsWith("cd ")) {
      const target = parseWorkspaceCdTarget(clause)
      if (!target) return false
      const nextCwd = posix.resolve(cwd, target.replace(/\\/g, "/"))
      if (hostedPathBlock(nextCwd)) return false
      cwd = nextCwd
      continue
    }
    if (!evaluatePlanCommand(clause).allowed) return false
    hasReadClause = true
  }
  return hasReadClause
}

function isProtectedWorkspaceWrite(path: string): boolean {
  const classified = classifyToolPath(path)
  return classified.scoped && classified.tier === "protected"
}

export type HostedGateDecision =
  | { kind: "allow" }
  | { kind: "block"; message: string }
  | { kind: "sleep" }

type ApprovalSignal =
  | undefined
  | { kind: "expired" }
  | { kind: "value"; decision: "approve" | "reject" }

type QuestionnaireSignalView =
  | undefined
  | { kind: "expired" }
  | { kind: "value" }

function stringArg(args: Record<string, unknown>, key: string) {
  const value = args[key]
  return typeof value === "string" ? value : ""
}

function optionalString(args: Record<string, unknown>, key: string) {
  const value = args[key]
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function approvalDecision(signal: ApprovalSignal): HostedGateDecision {
  if (signal === undefined) return { kind: "sleep" }
  if (signal.kind === "expired") {
    return { kind: "block", message: "Approval timed out." }
  }
  if (signal.decision === "approve") return { kind: "allow" }
  return { kind: "block", message: "The user rejected this tool call." }
}

/**
 * Path, plan, and confirm checks run before any park or auto-approval.
 * Illegal calls block immediately regardless of permission mode:
 * - `manual`: every legal write, edit, bash, or remote MCP tool sleeps until a person decides.
 * - `auto`: non-protected workspace writes/edits and read-only bash run
 *   automatically; mutating/arbitrary bash, protected writes, and remote MCP tools still sleep.
 * - `full`: all legal write, edit, bash, and remote MCP calls run automatically.
 */
export function decideHostedToolGate(input: {
  mode: ChatMode
  permissionMode?: ChatPermissionMode
  name: string
  args: Record<string, unknown>
  signal?: ApprovalSignal
}): HostedGateDecision {
  const { mode, name, args, signal } = input
  const permissionMode = normalizePermissionMode(input.permissionMode)
  if (name === "read" || name === "search") {
    const path = stringArg(args, "path")
    if (!path) return { kind: "allow" }
    const block = hostedPathBlock(path)
    return block ? { kind: "block", message: block } : { kind: "allow" }
  }
  if (name === "write" || name === "edit") {
    const path = stringArg(args, "path")
    const block = hostedWriteBlock(
      mode,
      path,
      args.confirm === true ? true : undefined,
      optionalString(args, "rationale")
    )
    if (block) return { kind: "block", message: block }
    if (permissionMode === "full") return { kind: "allow" }
    if (permissionMode === "auto" && !isProtectedWorkspaceWrite(path)) {
      return { kind: "allow" }
    }
    return approvalDecision(signal)
  }
  if (name === "bash") {
    const command = stringArg(args, "command")
    const block = hostedBashBlock(
      mode,
      command,
      args.confirm === true ? true : undefined
    )
    if (block) return { kind: "block", message: block }
    if (permissionMode === "full") return { kind: "allow" }
    if (permissionMode === "auto" && isAutoApprovableBashCommand(command)) {
      return { kind: "allow" }
    }
    return approvalDecision(signal)
  }
  if (isHostedMcpToolName(name)) {
    if (mode === "plan") {
      return {
        kind: "block",
        message: "Remote MCP tools are not allowed in Plan mode.",
      }
    }
    if (permissionMode === "full") return { kind: "allow" }
    return approvalDecision(signal)
  }
  return { kind: "allow" }
}

export function decideHostedQuestionnaireGate(input: {
  hasQuestions: boolean
  signal?: QuestionnaireSignalView
}): HostedGateDecision {
  if (!input.hasQuestions) {
    return { kind: "block", message: "No questions provided." }
  }
  if (input.signal === undefined) return { kind: "sleep" }
  if (input.signal.kind === "expired") {
    return { kind: "block", message: "The question timed out." }
  }
  return { kind: "allow" }
}

function approvalView(
  state: SignalState<{ decision: "approve" | "reject" }> | undefined
): ApprovalSignal {
  if (state === undefined) return undefined
  if (state.kind === "expired") return { kind: "expired" }
  return { kind: "value", decision: state.value.decision }
}

function questionnaireView(
  state: SignalState<{ payload: string }> | undefined
): QuestionnaireSignalView {
  if (state === undefined) return undefined
  if (state.kind === "expired") return { kind: "expired" }
  return { kind: "value" }
}

function gateResult(
  decision: HostedGateDecision,
  until: number,
  key: { signal: string; key: string }
) {
  if (decision.kind === "allow") return undefined
  if (decision.kind === "block") return { block: decision.message }
  return {
    sleep: {
      until,
      signals: [key],
    },
  }
}

/** `beforeTool` gate for hosted tools, including Code Mode nested calls. */
export function hostedToolGateExtension(
  mode: ChatMode,
  getPermissionMode: () => ChatPermissionMode = () => "manual"
) {
  return defineExtension({
    name: "hosted-tool-gate",
    hooks: [
      hook(ToolTask, {
        async beforeTool(call, api, hookContext) {
          if (call.name === "questionnaire") {
            const questions = call.arguments.questions
            const state = await api.readSignal(
              QuestionnaireSignal,
              call.id,
              hookContext
            )
            return gateResult(
              decideHostedQuestionnaireGate({
                hasQuestions: Array.isArray(questions) && questions.length > 0,
                signal: questionnaireView(state),
              }),
              api.now() + HOSTED_PARK_DEADLINE_MS,
              QuestionnaireSignal.key(call.id)
            )
          }
          if (
            call.name !== "read" &&
            call.name !== "search" &&
            call.name !== "write" &&
            call.name !== "edit" &&
            call.name !== "bash" &&
            !isHostedMcpToolName(call.name)
          ) {
            return undefined
          }
          const permissionMode = normalizePermissionMode(getPermissionMode())
          const preliminary = decideHostedToolGate({
            mode,
            permissionMode,
            name: call.name,
            args: call.arguments,
          })
          if (preliminary.kind !== "sleep") {
            return gateResult(
              preliminary,
              api.now() + HOSTED_PARK_DEADLINE_MS,
              ToolApprovalSignal.key(call.id)
            )
          }
          const state = await api.readSignal(
            ToolApprovalSignal,
            call.id,
            hookContext
          )
          return gateResult(
            decideHostedToolGate({
              mode,
              permissionMode,
              name: call.name,
              args: call.arguments,
              signal: approvalView(state),
            }),
            api.now() + HOSTED_PARK_DEADLINE_MS,
            ToolApprovalSignal.key(call.id)
          )
        },
      }),
    ],
  })
}
