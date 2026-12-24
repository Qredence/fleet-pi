import { describe, expect, it } from "vitest"
import { z } from "zod"

import { ChatStreamEventSchema } from "../chat-protocol.zod"
import { extendZod as extendBrowserZod } from "../schemas/z-browser"

describe("ChatStreamEventSchema discriminated union", () => {
  const validEvents = [
    { type: "start", id: "m1", runId: "r1", sessionId: "s1" },
    {
      type: "snapshot",
      sessionId: "durable:1",
      replace: true,
      messages: [],
      isRunning: false,
      steering: [],
      followUp: [],
    },
    { type: "delta", text: "hello" },
    { type: "thinking", text: "reasoning" },
    { type: "tool", part: { type: "tool-Read", toolCallId: "t1" } },
    {
      type: "plan",
      mode: "plan",
      executing: false,
      completed: 0,
      total: 1,
      state: {
        mode: "plan",
        executing: false,
        pendingDecision: false,
        completed: 0,
        total: 1,
        todos: [{ step: 1, text: "Do thing", completed: false }],
      },
    },
    { type: "state", state: { name: "turn_start" } },
    { type: "queue", steering: ["a"], followUp: [] },
    { type: "compaction", phase: "start", reason: "overflow" },
    {
      type: "compaction",
      phase: "end",
      reason: "overflow",
      aborted: false,
      willRetry: true,
    },
    {
      type: "retry",
      phase: "start",
      attempt: 1,
      maxAttempts: 3,
      delayMs: 500,
      errorMessage: "rate limit",
    },
    { type: "retry", phase: "end", success: true, attempt: 1 },
    {
      type: "done",
      runId: "r1",
      sessionId: "s1",
      message: {
        id: "m1",
        role: "assistant",
        parts: [{ type: "text", text: "hi" }],
      },
    },
    { type: "error", message: "boom" },
  ]

  it("parses every supported chat stream event variant", () => {
    for (const event of validEvents) {
      const parsed = ChatStreamEventSchema.safeParse(event)
      expect(parsed.success, JSON.stringify(event)).toBe(true)
    }
  })

  it("rejects unknown event types and invalid compaction/retry phases", () => {
    expect(
      ChatStreamEventSchema.safeParse({ type: "unknown", text: "x" }).success
    ).toBe(false)
    expect(
      ChatStreamEventSchema.safeParse({
        type: "compaction",
        phase: "middle",
        reason: "overflow",
      }).success
    ).toBe(false)
    expect(
      ChatStreamEventSchema.safeParse({
        type: "retry",
        phase: "cancel",
        attempt: 1,
      }).success
    ).toBe(false)
  })
})

describe("z-browser openapi shim", () => {
  it("provides an enumerable no-op .openapi() method compatible with Zod v4", () => {
    class MockZodType {}
    const fakeZod = { ZodType: MockZodType } as unknown as typeof z

    extendBrowserZod(fakeZod)

    const descriptor = Object.getOwnPropertyDescriptor(
      MockZodType.prototype,
      "openapi"
    )
    expect(descriptor?.enumerable).toBe(true)

    const instance = new MockZodType() as unknown as {
      openapi: (meta: unknown) => unknown
    }
    expect(typeof instance.openapi).toBe("function")
    expect(instance.openapi({ description: "test" })).toBe(instance)
  })
})
