import { describe, expect, it } from "vitest"

import {
  decideHostedQuestionnaireGate,
  decideHostedToolGate,
} from "../hosted-tool-gate"

describe("hosted tool gate", () => {
  it("blocks an illegal path before it can park", () => {
    expect(
      decideHostedToolGate({
        mode: "agent",
        name: "write",
        args: { path: "../secrets.txt", content: "x" },
      })
    ).toEqual({
      kind: "block",
      message: expect.stringMatching(/escapes|bound|outside/i),
    })
  })

  it("sleeps a legal write, edit, or bash until a person decides", () => {
    for (const name of ["write", "edit", "bash"] as const) {
      const args =
        name === "bash"
          ? { command: "pwd" }
          : { path: "scratch/note.txt", content: "hello" }
      expect(decideHostedToolGate({ mode: "agent", name, args }).kind).toBe(
        "sleep"
      )
    }
  })

  it("allows an approved call and blocks reject or timeout", () => {
    const args = { path: "scratch/note.txt", content: "hello" }
    expect(
      decideHostedToolGate({
        mode: "agent",
        name: "write",
        args,
        signal: { kind: "value", decision: "approve" },
      }).kind
    ).toBe("allow")
    expect(
      decideHostedToolGate({
        mode: "agent",
        name: "write",
        args,
        signal: { kind: "value", decision: "reject" },
      })
    ).toEqual({
      kind: "block",
      message: "The user rejected this tool call.",
    })
    expect(
      decideHostedToolGate({
        mode: "agent",
        name: "bash",
        args: { command: "pwd" },
        signal: { kind: "expired" },
      })
    ).toEqual({ kind: "block", message: "Approval timed out." })
  })

  it("does not park read, search, or other tools", () => {
    expect(
      decideHostedToolGate({
        mode: "plan",
        name: "read",
        args: { path: "scratch/note.txt" },
      }).kind
    ).toBe("allow")
    expect(
      decideHostedToolGate({
        mode: "agent",
        name: "codemode",
        args: {},
      }).kind
    ).toBe("allow")
  })

  it("still requires confirm before a protected harness write can park", () => {
    expect(
      decideHostedToolGate({
        mode: "harness",
        name: "write",
        args: { path: "system/identity.md", content: "x" },
      }).kind
    ).toBe("block")
    expect(
      decideHostedToolGate({
        mode: "harness",
        name: "write",
        args: { path: "system/identity.md", content: "x", confirm: true },
      }).kind
    ).toBe("sleep")
  })

  it("parks a questionnaire until it is answered", () => {
    expect(decideHostedQuestionnaireGate({ hasQuestions: true }).kind).toBe(
      "sleep"
    )
    expect(
      decideHostedQuestionnaireGate({
        hasQuestions: true,
        signal: { kind: "value" },
      }).kind
    ).toBe("allow")
    expect(
      decideHostedQuestionnaireGate({
        hasQuestions: true,
        signal: { kind: "expired" },
      })
    ).toEqual({ kind: "block", message: "The question timed out." })
    expect(decideHostedQuestionnaireGate({ hasQuestions: false }).kind).toBe(
      "block"
    )
  })
})
