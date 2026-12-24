import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { enhanceQuestionToolMessages } from "../agent-chat"
import { SpiralLoader } from "../spiral-loader"
import { areToolPropsEqual } from "../utils/format-tool"

import type { ChatMessage } from "@workspace/pi-protocol/chat-types"

describe("enhanceQuestionToolMessages", () => {
  it("only clones messages that contain an active tool-Question part", () => {
    const onAnswer = vi.fn()
    const questionMessage: ChatMessage = {
      id: "a1",
      role: "assistant",
      parts: [
        {
          type: "tool-Question",
          toolCallId: "q1",
          input: {
            question: {
              id: "q1",
              header: "Choice",
              question: "Pick one",
              options: [{ label: "A", value: "a" }],
            },
          },
        } as unknown as ChatMessage["parts"][number],
      ],
    }
    const plainAssistantMessage: ChatMessage = {
      id: "a2",
      role: "assistant",
      parts: [{ type: "text", text: "Follow-up text only" }],
    }
    const userMessage: ChatMessage = {
      id: "u1",
      role: "user",
      parts: [{ type: "text", text: "Hello" }],
    }

    const result = enhanceQuestionToolMessages(
      [questionMessage, userMessage, plainAssistantMessage],
      { onAnswer, submitLabel: "Confirm" }
    )

    expect(result[0]).not.toBe(questionMessage)
    expect(result[1]).toBe(userMessage)
    // Regression check: a shared `changed` flag previously cloned every
    // subsequent assistant message even when it had no tool-Question part.
    expect(result[2]).toBe(plainAssistantMessage)
  })

  it("returns the original array reference when no message has a tool-Question part", () => {
    const messages: Array<ChatMessage> = [
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "Hi" }] },
    ]
    const result = enhanceQuestionToolMessages(messages, { onAnswer: vi.fn() })
    expect(result).toBe(messages)
  })
})

describe("areToolPropsEqual", () => {
  it("returns true for equivalent prev and next props on the very first comparison", () => {
    const prevPart = {
      type: "tool-PlanWrite",
      toolCallId: "plan-1",
      state: "output-available",
      input: { plan: { title: "Ship" }, completed: 1, total: 2 },
      output: { ok: true },
    }
    const nextPart = {
      type: "tool-PlanWrite",
      toolCallId: "plan-1",
      state: "output-available",
      input: { plan: { title: "Ship" }, completed: 1, total: 2 },
      output: { ok: true },
    }

    expect(
      areToolPropsEqual(
        { part: prevPart, chatStatus: "ready" },
        { part: nextPart, chatStatus: "ready" }
      )
    ).toBe(true)
  })

  it("detects state, input, output, and extra prop changes", () => {
    const basePart = {
      type: "tool-mcp__db__query",
      toolCallId: "mcp-1",
      state: "input-streaming",
      input: { query: "SELECT 1" },
    }

    expect(
      areToolPropsEqual(
        { part: basePart, chatStatus: "streaming", defaultOpen: false },
        {
          part: { ...basePart, input: { query: "SELECT 2" } },
          chatStatus: "streaming",
          defaultOpen: false,
        }
      )
    ).toBe(false)

    expect(
      areToolPropsEqual(
        { part: basePart, chatStatus: "streaming", defaultOpen: false },
        { part: basePart, chatStatus: "streaming", defaultOpen: true }
      )
    ).toBe(false)

    // Pending tool re-renders when chatStatus changes.
    expect(
      areToolPropsEqual(
        { part: basePart, chatStatus: "streaming" },
        { part: basePart, chatStatus: "ready" }
      )
    ).toBe(false)

    // Completed tool ignores chatStatus transitions.
    const completedPart = {
      ...basePart,
      state: "output-available",
      output: { rows: [] },
    }
    expect(
      areToolPropsEqual(
        { part: completedPart, chatStatus: "streaming" },
        { part: completedPart, chatStatus: "ready" }
      )
    ).toBe(true)
  })
})

describe("SpiralLoader", () => {
  it("renders a lightweight currentColor SVG loader with reduced-motion support", () => {
    const html = renderToStaticMarkup(<SpiralLoader size={20} />)

    expect(html).toContain("<svg")
    expect(html).toContain('width="20"')
    expect(html).toContain('height="20"')
    expect(html).toContain('stroke="currentColor"')
    expect(html).toContain("motion-reduce:animate-none")
    expect(html).not.toContain("invert")
  })
})
