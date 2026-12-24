import { isValidElement } from "react"
import { describe, expect, it } from "vitest"

import { ActivityTrace } from "../activity-trace"
import { ErrorMessage } from "../error-message"
import { groupMessagesIntoTurns } from "../message-list"
import { buildAssistantElements } from "../message-turns"

import type { CustomToolRendererProps } from "../types"
import type { ToolRendererProps } from "../utils/chat-message-parts"
import type { ChatMessage } from "@workspace/pi-protocol/chat-types"
import type { ReactElement, ReactNode } from "react"

const StubToolRenderer = (_props: ToolRendererProps) => null
const StubTextRenderer = (_props: {
  content: string
  className?: string
  isStreaming?: boolean
  messageId?: string
  onOpenUIAction?: (message: string) => void
}) => null

const toolRenderers: Record<
  string,
  React.ComponentType<CustomToolRendererProps>
> = {}

function buildOptions(
  overrides: Partial<Parameters<typeof buildAssistantElements>[1]> = {}
): Parameters<typeof buildAssistantElements>[1] {
  return {
    messageId: "m1",
    isLast: false,
    isStreaming: false,
    suppressQuestionTool: false,
    ToolRendererComponent: StubToolRenderer,
    TextRendererComponent: StubTextRenderer,
    toolRenderers,
    ...overrides,
  }
}

type ElementProps = {
  part?: ToolRendererProps["part"]
  parts?: Array<ToolRendererProps["part"]>
  nestedTools?: ToolRendererProps["nestedTools"]
  chatStatus?: string
  title?: string
  message?: string
  className?: string
  content?: string
  isStreaming?: boolean
  messageId?: string
  children?: ReactNode
}

function asElement(node: ReactNode): ReactElement<ElementProps> {
  if (!isValidElement(node)) {
    throw new Error("expected a react element")
  }
  return node as ReactElement<ElementProps>
}

describe("buildAssistantElements", () => {
  it("suppresses tool-TaskOutput parts entirely", () => {
    const parts = [
      { type: "tool-TaskOutput", toolCallId: "task1", output: "secret" },
      { type: "text", text: "done" },
    ]
    const elements = buildAssistantElements(parts, buildOptions())

    expect(elements).toHaveLength(1)
    const textWrapper = asElement(elements[0])
    expect(textWrapper.key).toBe("m1-text-final")
    expect(
      elements.some(
        (el) => asElement(el).props.part?.type === "tool-TaskOutput"
      )
    ).toBe(false)
  })

  it("nests subagent child tools under the parent Task part", () => {
    const taskPart = { type: "tool-Task", toolCallId: "task1" }
    const childPart = { type: "tool-Read", toolCallId: "task1:read1" }
    const loosePart = { type: "tool-Bash", toolCallId: "bash1" }
    const elements = buildAssistantElements(
      [taskPart, childPart, loosePart],
      buildOptions()
    )

    expect(elements).toHaveLength(2)
    const taskElement = asElement(
      elements.find((el) => asElement(el).props.part?.toolCallId === "task1")
    )
    expect(taskElement.type).toBe(StubToolRenderer)
    expect(taskElement.props.nestedTools).toEqual([childPart])
    expect(taskElement.props.nestedTools).toHaveLength(1)

    const bashElement = asElement(elements[1])
    expect(bashElement.type).toBe(ActivityTrace)
    expect(bashElement.props.parts).toEqual([loosePart])

    // The child must not render as a standalone top-level card.
    expect(
      elements.some(
        (el) => asElement(el).props.part?.toolCallId === "task1:read1"
      )
    ).toBe(false)
  })

  it("nests children under tool-Agent parents as well", () => {
    const agentPart = { type: "tool-Agent", toolCallId: "agent1" }
    const childPart = { type: "tool-Read", toolCallId: "agent1:read1" }
    const elements = buildAssistantElements(
      [agentPart, childPart],
      buildOptions()
    )

    expect(elements).toHaveLength(1)
    const agentElement = asElement(elements[0])
    expect(agentElement.props.nestedTools).toEqual([childPart])
  })

  it("keeps plan decisions and workspace links interactive in restored turns", () => {
    const parts = [
      { type: "tool-PlanWrite", toolCallId: "plan" },
      { type: "tool-Read", input: { path: "agent-workspace/README.md" } },
      { type: "tool-Read", args: { path: "agent-workspace/README.md" } },
    ]
    const elements = buildAssistantElements(parts, buildOptions())
    expect(elements.map((element) => asElement(element).type)).toEqual([
      StubToolRenderer,
      StubToolRenderer,
      StubToolRenderer,
    ])
  })

  it("keeps failed workspace Read parts in ActivityTrace for diagnostics", () => {
    const failedRead = {
      type: "tool-Read",
      toolCallId: "read-err",
      state: "output-error",
      input: { path: "agent-workspace/missing.md" },
      output: "ENOENT: no such file",
    }
    const elements = buildAssistantElements([failedRead], buildOptions())
    expect(elements).toHaveLength(1)
    expect(asElement(elements[0]).type).toBe(ActivityTrace)
    expect(asElement(elements[0]).props.parts).toEqual([failedRead])
  })

  it("renders colon-suffixed tools without a matching Task parent as top-level cards", () => {
    const looseChild = { type: "tool-Read", toolCallId: "missing:read1" }
    const elements = buildAssistantElements([looseChild], buildOptions())

    expect(elements).toHaveLength(1)
    const element = asElement(elements[0])
    expect(element.type).toBe(ActivityTrace)
    expect(element.props.parts).toEqual([looseChild])
  })

  it("renders error parts with their title and message intact", () => {
    const parts = [
      { type: "tool-Bash", toolCallId: "bash1" },
      { type: "error", title: "Boom", message: "it failed" },
    ]
    const elements = buildAssistantElements(parts, buildOptions())

    expect(elements).toHaveLength(2)
    expect(asElement(elements[0]).type).toBe(ActivityTrace)
    const errorElement = asElement(elements[1])
    expect(errorElement.type).toBe(ErrorMessage)
    expect(errorElement.props.title).toBe("Boom")
    expect(errorElement.props.message).toBe("it failed")
    expect(errorElement.key).toBe("m1-error-1")
  })

  it("joins all text parts into one trailing text block", () => {
    const parts = [
      { type: "text", text: "first" },
      { type: "tool-Bash", toolCallId: "bash1" },
      { type: "text", text: "second" },
    ]
    const elements = buildAssistantElements(
      parts,
      buildOptions({ isLast: true, isStreaming: true })
    )

    expect(elements).toHaveLength(2)
    // Tool renders first, joined text always trails.
    const toolElement = asElement(elements[0])
    expect(toolElement.type).toBe(ActivityTrace)
    expect(toolElement.props.chatStatus).toBe("streaming")

    const textWrapper = asElement(elements[1])
    expect(textWrapper.type).toBe("div")
    expect(textWrapper.props.className).toBe("group/assistant-text text-[14px]")
    const textElement = asElement(textWrapper.props.children)
    expect(textElement.type).toBe(StubTextRenderer)
    expect(textElement.props.content).toBe("first\n\nsecond")
    expect(textElement.props.isStreaming).toBe(true)
    expect(textElement.props.messageId).toBe("m1")
  })

  it("skips empty text parts and emits no text block when nothing remains", () => {
    const parts = [
      { type: "text", text: "" },
      { type: "tool-Bash", toolCallId: "bash1" },
    ]
    const elements = buildAssistantElements(parts, buildOptions())

    expect(elements).toHaveLength(1)
    expect(asElement(elements[0]).type).toBe(ActivityTrace)
  })

  it("hides tool-Question parts only when suppressQuestionTool is set", () => {
    const questionPart = { type: "tool-Question", toolCallId: "q1" }

    const suppressed = buildAssistantElements(
      [questionPart],
      buildOptions({ suppressQuestionTool: true })
    )
    expect(suppressed).toHaveLength(0)

    const visible = buildAssistantElements(
      [questionPart],
      buildOptions({ suppressQuestionTool: false })
    )
    expect(visible).toHaveLength(1)
    expect(asElement(visible[0]).props.part).toBe(questionPart)
  })

  it("marks chatStatus streaming only for the last message while streaming", () => {
    const part = { type: "tool-Bash", toolCallId: "bash1" }

    const streamingLast = buildAssistantElements(
      [part],
      buildOptions({ isLast: true, isStreaming: true })
    )
    expect(asElement(streamingLast[0]).type).toBe(ActivityTrace)
    expect(asElement(streamingLast[0]).props.chatStatus).toBe("streaming")

    const settled = buildAssistantElements(
      [part],
      buildOptions({ isLast: false, isStreaming: true })
    )
    expect(asElement(settled[0]).props.chatStatus).toBeUndefined()

    const notStreaming = buildAssistantElements(
      [part],
      buildOptions({ isLast: true, isStreaming: false })
    )
    expect(asElement(notStreaming[0]).props.chatStatus).toBeUndefined()
  })

  it("keeps tool part keys stable from toolCallId or message-scoped fallback", () => {
    const withId = { type: "tool-Bash", toolCallId: "bash1" }
    const withoutId = { type: "tool-Read" }
    const elements = buildAssistantElements([withId, withoutId], buildOptions())

    expect(elements).toHaveLength(1)
    expect(asElement(elements[0]).key).toBe("bash1")
    expect(asElement(elements[0]).props.parts).toEqual([withId, withoutId])
  })

  it("scopes TextRendererComponent isStreaming to the last message only", () => {
    const parts = [{ type: "text", text: "historical response" }]

    const historical = buildAssistantElements(
      parts,
      buildOptions({ isLast: false, isStreaming: true })
    )
    const historicalTextEl = asElement(asElement(historical[0]).props.children)
    expect(historicalTextEl.props.isStreaming).toBe(false)

    const live = buildAssistantElements(
      parts,
      buildOptions({ isLast: true, isStreaming: true })
    )
    const liveTextEl = asElement(asElement(live[0]).props.children)
    expect(liveTextEl.props.isStreaming).toBe(true)
  })
})

describe("groupMessagesIntoTurns", () => {
  it("preserves stable turn objects and assistantMsgs references for completed historical turns during streaming", () => {
    const u1: ChatMessage = {
      id: "u1",
      role: "user",
      parts: [{ type: "text", text: "first" }],
    }
    const a1: ChatMessage = {
      id: "a1",
      role: "assistant",
      parts: [{ type: "text", text: "reply 1" }],
    }
    const u2: ChatMessage = {
      id: "u2",
      role: "user",
      parts: [{ type: "text", text: "second" }],
    }
    const a2Token1: ChatMessage = {
      id: "a2",
      role: "assistant",
      parts: [{ type: "text", text: "hel" }],
    }
    const a2Token2: ChatMessage = {
      id: "a2",
      role: "assistant",
      parts: [{ type: "text", text: "hello world" }],
    }

    const turnsBefore = groupMessagesIntoTurns([u1, a1, u2, a2Token1])
    const turnsAfter = groupMessagesIntoTurns([u1, a1, u2, a2Token2])

    expect(turnsBefore).toHaveLength(2)
    expect(turnsAfter).toHaveLength(2)
    // Historical turn keeps the exact same object and assistantMsgs array reference.
    expect(turnsAfter[0]).toBe(turnsBefore[0])
    expect(turnsAfter[0]?.assistantMsgs).toBe(turnsBefore[0]?.assistantMsgs)
    // Streaming turn updates cleanly.
    expect(turnsAfter[1]).not.toBe(turnsBefore[1])
    expect(turnsAfter[1]?.assistantMsgs[0]).toBe(a2Token2)
  })
})
