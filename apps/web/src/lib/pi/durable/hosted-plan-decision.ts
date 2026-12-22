import { ChatQuestionAnswerSchema } from "@workspace/pi-protocol/chat-protocol.zod"

import { resolvePlanDecision } from "../plan-state"

import type { PlanModeState } from "../plan-state"
import type { ChatQuestionAnswerResponse } from "@workspace/pi-protocol/chat-protocol"

export type HostedPlanDecision =
  | { ok: false; message: string }
  | {
      ok: true
      state: PlanModeState
      response: ChatQuestionAnswerResponse
    }

function readAnswer(payload: string | undefined) {
  if (!payload) return undefined
  try {
    return ChatQuestionAnswerSchema.safeParse(JSON.parse(payload)).data
  } catch {
    return undefined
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
