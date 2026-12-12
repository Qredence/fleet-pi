import { resolvePlanDecision } from "../plan-state"

import type { PlanModeState } from "../plan-state"
import type {
  ChatQuestionAnswer,
  ChatQuestionAnswerResponse,
} from "@workspace/pi-protocol/chat-protocol"

export type HostedPlanDecision =
  | { ok: false; message: string }
  | {
      ok: true
      state: PlanModeState
      response: ChatQuestionAnswerResponse
    }

function isAnswerKind(value: string): value is ChatQuestionAnswer["kind"] {
  return (
    value === "single" ||
    value === "multi" ||
    value === "text" ||
    value === "skip"
  )
}

function isStringList(value: unknown): value is Array<string> {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
}

function readAnswer(payload: string | undefined) {
  if (!payload) return undefined
  let value: unknown
  try {
    value = JSON.parse(payload)
  } catch {
    return undefined
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined
  }
  const kind = Reflect.get(value, "kind")
  if (typeof kind !== "string" || !isAnswerKind(kind)) return undefined
  const questionId = Reflect.get(value, "questionId")
  const selectedIds = Reflect.get(value, "selectedIds")
  const text = Reflect.get(value, "text")
  return {
    kind,
    ...(typeof questionId === "string" ? { questionId } : {}),
    ...(isStringList(selectedIds) ? { selectedIds } : {}),
    ...(typeof text === "string" ? { text } : {}),
  }
}

/** Applies an Execute, Refine, or stay answer without a parked questionnaire. */
export function decideHostedPlanAnswer(
  state: PlanModeState,
  payload: string | undefined
): HostedPlanDecision {
  const answer = readAnswer(payload)
  if (!answer) {
    return { ok: false, message: "The plan answer could not be read." }
  }
  const resolved = resolvePlanDecision(state, answer)
  return { ok: true, state: resolved.state, response: resolved.response }
}
