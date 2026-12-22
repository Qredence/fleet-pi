import { describe, expect, it } from "vitest"

import { decideHostedPlanAnswer } from "../hosted-plan-decision"

import type { PlanModeState } from "../../plan-state"

const ready: PlanModeState = {
  enabled: true,
  executing: false,
  pendingDecision: true,
  todos: [{ step: 1, text: "Ship the fix", completed: false }],
}

describe("hosted plan decision", () => {
  it("returns planAction for execute and refine", () => {
    const execute = decideHostedPlanAnswer(
      ready,
      JSON.stringify({ kind: "single", selectedIds: ["execute"] })
    )
    expect(execute.ok).toBe(true)
    if (execute.ok) {
      expect(execute.response).toMatchObject({
        ok: true,
        mode: "agent",
        planAction: "execute",
      })
      expect(execute.response.message).toContain("Ship the fix")
      expect(execute.state.executing).toBe(true)
    }

    const refine = decideHostedPlanAnswer(
      ready,
      JSON.stringify({
        kind: "single",
        selectedIds: ["refine"],
        text: "Split the migration.",
      })
    )
    expect(refine.ok).toBe(true)
    if (refine.ok) {
      expect(refine.response.planAction).toBe("refine")
      expect(refine.response.mode).toBe("plan")
      expect(refine.response.message).toBe("Split the migration.")
    }
  })

  it("rejects a payload that is not a question answer", () => {
    expect(
      decideHostedPlanAnswer(
        ready,
        JSON.stringify({ kind: "single", selectedIds: [1] })
      ).ok
    ).toBe(false)
    expect(decideHostedPlanAnswer(ready, "not-json")).toEqual({
      ok: false,
      message: "The plan answer could not be read.",
    })
  })
})
