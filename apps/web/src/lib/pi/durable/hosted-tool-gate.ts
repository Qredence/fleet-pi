import { defineExtension, hook, ToolTask } from "@earendil-works/pi-durable"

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
import type { ChatMode } from "@workspace/pi-protocol/chat-protocol"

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
 * Path, plan, and confirm checks run before any park. Illegal calls block
 * immediately. A legal write, edit, or bash sleeps until a person decides.
 */
export function decideHostedToolGate(input: {
  mode: ChatMode
  name: string
  args: Record<string, unknown>
  signal?: ApprovalSignal
}): HostedGateDecision {
  const { mode, name, args, signal } = input
  if (name === "read" || name === "search") {
    const path = stringArg(args, "path")
    if (!path) return { kind: "allow" }
    const block = hostedPathBlock(path)
    return block ? { kind: "block", message: block } : { kind: "allow" }
  }
  if (name === "write" || name === "edit") {
    const block = hostedWriteBlock(
      mode,
      stringArg(args, "path"),
      args.confirm === true ? true : undefined,
      optionalString(args, "rationale")
    )
    if (block) return { kind: "block", message: block }
    return approvalDecision(signal)
  }
  if (name === "bash") {
    const block = hostedBashBlock(
      mode,
      stringArg(args, "command"),
      args.confirm === true ? true : undefined
    )
    if (block) return { kind: "block", message: block }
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
export function hostedToolGateExtension(mode: ChatMode) {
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
            call.name !== "bash"
          ) {
            return undefined
          }
          const state = await api.readSignal(
            ToolApprovalSignal,
            call.id,
            hookContext
          )
          return gateResult(
            decideHostedToolGate({
              mode,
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
