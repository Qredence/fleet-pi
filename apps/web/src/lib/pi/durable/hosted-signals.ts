import { defineSignal } from "@earendil-works/pi-durable"
import { obj, oneOf, str } from "@earendil-works/pi-schema"

/** A parked write, edit, bash, or question must not hold the only conversation. */
export const HOSTED_PARK_DEADLINE_MS = 15 * 60 * 1000

export const ToolApprovalSignal = defineSignal({
  name: "fleet.tool-approval",
  version: 1,
  schema: obj({
    decision: oneOf(["approve", "reject"] as const),
  }),
})

export const QuestionnaireSignal = defineSignal({
  name: "fleet.questionnaire",
  version: 1,
  schema: obj({
    payload: str(),
  }),
})
