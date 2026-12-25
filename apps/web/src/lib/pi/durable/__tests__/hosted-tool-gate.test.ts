import { describe, expect, it } from "vitest"

import {
  decideHostedQuestionnaireGate,
  decideHostedToolGate,
  isAutoApprovableBashCommand,
  normalizePermissionMode,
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

  it("normalizes unknown permission modes safely to manual", () => {
    expect(normalizePermissionMode(undefined)).toBe("manual")
    expect(normalizePermissionMode("manual")).toBe("manual")
    expect(normalizePermissionMode("auto")).toBe("auto")
    expect(normalizePermissionMode("full")).toBe("full")
    expect(normalizePermissionMode("yolo")).toBe("manual")
  })

  it("auto-approves non-protected workspace writes and read-only bash in auto mode", () => {
    expect(
      decideHostedToolGate({
        mode: "agent",
        permissionMode: "auto",
        name: "write",
        args: { path: "scratch/note.txt", content: "hello" },
      }).kind
    ).toBe("allow")
    expect(
      decideHostedToolGate({
        mode: "agent",
        permissionMode: "auto",
        name: "edit",
        args: { path: "plans/plan.md", rationale: "update step" },
      }).kind
    ).toBe("allow")
    expect(
      decideHostedToolGate({
        mode: "agent",
        permissionMode: "auto",
        name: "bash",
        args: { command: "cd /home/daytona/agent-workspace && ls -la scratch" },
      }).kind
    ).toBe("allow")
    expect(
      decideHostedToolGate({
        mode: "agent",
        permissionMode: "auto",
        name: "bash",
        args: {
          command:
            "cd /home/daytona/agent-workspace; cat scratch/a.py; git status",
        },
      }).kind
    ).toBe("allow")

    // Mutating/arbitrary bash still sleeps in auto mode.
    for (const command of [
      "python3 scratch/pi_agm.py",
      "rm scratch/note.txt",
      "echo hi > scratch/out.txt",
      "cd /etc && cat passwd",
      "cd scratch && cd ../.. && ls",
      "cat $(whoami)",
      "cd /home/daytona/agent-workspace; for f in a b; do cat $f; done",
    ]) {
      expect(isAutoApprovableBashCommand(command)).toBe(false)
      expect(
        decideHostedToolGate({
          mode: "agent",
          permissionMode: "auto",
          name: "bash",
          args: { command },
        }).kind
      ).toBe("sleep")
    }

    // Protected writes in harness mode still require human approval in auto mode.
    expect(
      decideHostedToolGate({
        mode: "harness",
        permissionMode: "auto",
        name: "write",
        args: { path: "system/identity.md", content: "x", confirm: true },
      }).kind
    ).toBe("sleep")
  })

  it("auto-approves all legal writes, edits, and bash in full permission mode while keeping safety bounds", () => {
    expect(
      decideHostedToolGate({
        mode: "agent",
        permissionMode: "full",
        name: "write",
        args: { path: "scratch/note.txt", content: "hello" },
      }).kind
    ).toBe("allow")
    expect(
      decideHostedToolGate({
        mode: "agent",
        permissionMode: "full",
        name: "bash",
        args: {
          command:
            'cd /home/daytona/agent-workspace; for f in scratch/a.py scratch/b.py; do cat "$f"; done',
        },
      }).kind
    ).toBe("allow")

    // Hard bounds never weaken in full permission mode.
    expect(
      decideHostedToolGate({
        mode: "agent",
        permissionMode: "full",
        name: "write",
        args: { path: "../secrets.txt", content: "x" },
      }).kind
    ).toBe("block")
    expect(
      decideHostedToolGate({
        mode: "agent",
        permissionMode: "full",
        name: "write",
        args: { path: "system/identity.md", content: "x" },
      }).kind
    ).toBe("block")
    expect(
      decideHostedToolGate({
        mode: "harness",
        permissionMode: "full",
        name: "write",
        args: { path: "system/identity.md", content: "x" },
      }).kind
    ).toBe("block")
    expect(
      decideHostedToolGate({
        mode: "harness",
        permissionMode: "full",
        name: "write",
        args: { path: "system/identity.md", content: "x", confirm: true },
      }).kind
    ).toBe("allow")
    expect(
      decideHostedToolGate({
        mode: "plan",
        permissionMode: "full",
        name: "bash",
        args: { command: "rm scratch/note.txt" },
      }).kind
    ).toBe("block")
  })
})
