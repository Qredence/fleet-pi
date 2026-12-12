import { CheckIcon, XIcon } from "lucide-react"

import { Button } from "../button"
import { CodeBlock, CodeBlockContent } from "../code-block"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "../item"
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceLine,
  TraceTitle,
} from "../trace"

import { useToolApproval } from "./tool-approval-context"

import type { ToolRendererProps } from "./utils/chat-message-parts"
import type { ComponentType } from "react"

type ActivityPart = ToolRendererProps["part"]

const DIFF_TOOLS = new Set(["tool-Edit", "tool-Write", "tool-Bash"])

function stringField(value: unknown, key: string) {
  if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) {
    return undefined
  }
  const field: unknown = Reflect.get(value, key)
  return typeof field === "string" ? field : undefined
}

function toolTitle(part: ActivityPart) {
  const name = part.type.replace(/^tool-/, "")
  const detail =
    stringField(part.input, "path") ?? stringField(part.input, "command")
  return detail ? `${name} ${detail}` : name
}

const previewLimit = 280

function clip(text: string) {
  const trimmed = text.trim()
  if (trimmed.length <= previewLimit) return trimmed
  return `${trimmed.slice(0, previewLimit)}…`
}

function editLines(input: unknown) {
  if (!input || typeof input !== "object" || !Object.hasOwn(input, "edits")) {
    return []
  }
  const edits: unknown = Reflect.get(input, "edits")
  if (!Array.isArray(edits)) return []
  return edits.flatMap((edit) => {
    const oldText = stringField(edit, "oldText")
    const nextText = stringField(edit, "newText")
    if (oldText === undefined && nextText === undefined) return []
    return [`${oldText ?? ""} → ${nextText ?? ""}`]
  })
}

function approvalPreview(part: ActivityPart) {
  const content = stringField(part.input, "content")
  const command = stringField(part.input, "command")
  if (part.type === "tool-Write" && content) return clip(content)
  if (part.type === "tool-Edit") {
    const lines = editLines(part.input)
    if (lines.length > 0) return clip(lines.join("\n"))
    const oldText = stringField(part.input, "oldText")
    const nextText = stringField(part.input, "newText")
    if (oldText !== undefined || nextText !== undefined) {
      return clip(`${oldText ?? ""} → ${nextText ?? ""}`)
    }
    if (content) return clip(content)
  }
  if (
    part.type === "tool-Bash" &&
    command &&
    !toolTitle(part).includes(command)
  ) {
    return clip(command)
  }
  return undefined
}

function outputText(part: ActivityPart) {
  if (typeof part.output === "string") return part.output
  if (part.output === undefined || part.output === null) return ""
  return JSON.stringify(part.output, null, 2)
}

function hasSettledOutput(part: ActivityPart) {
  return part.state === "output-available" || part.state === "output-error"
}

export function ApprovalItem({ part }: { part: ActivityPart }) {
  const decide = useToolApproval()
  const callId = part.toolCallId
  const preview = approvalPreview(part)
  return (
    <Item variant="outline" size="sm">
      <ItemContent>
        <ItemTitle>{toolTitle(part)}</ItemTitle>
        <ItemDescription className="whitespace-pre-wrap">
          {preview ?? "Waiting for approval"}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!decide || !callId}
          onClick={() => callId && decide?.({ callId, decision: "reject" })}
        >
          <XIcon data-icon="inline-start" />
          Reject
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!decide || !callId}
          onClick={() => callId && decide?.({ callId, decision: "approve" })}
        >
          <CheckIcon data-icon="inline-start" />
          Approve
        </Button>
      </ItemActions>
    </Item>
  )
}

export function ThinkingTrace({ part }: { part: ActivityPart }) {
  const thought =
    stringField(part.input, "thought") ??
    (typeof part.output === "string" ? part.output : "")
  if (part.state === "input-streaming") {
    return (
      <Trace>
        <TraceLine status="running">
          <TraceTitle>Thinking</TraceTitle>
        </TraceLine>
      </Trace>
    )
  }
  return (
    <Trace>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceTitle>Thought</TraceTitle>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>{thought}</TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}

export function ActivityTrace({
  parts,
  chatStatus,
  ToolRendererComponent,
  toolRenderers,
}: {
  parts: Array<ActivityPart>
  chatStatus?: string
  ToolRendererComponent: ComponentType<ToolRendererProps>
  toolRenderers?: ToolRendererProps["toolRenderers"]
}) {
  const running = chatStatus === "streaming"
  const cards = parts.filter(
    (part) => hasSettledOutput(part) && DIFF_TOOLS.has(part.type)
  )
  return (
    <div className="flex flex-col gap-2">
      <Trace>
        {parts.map((part) => {
          const title = toolTitle(part)
          const key = part.toolCallId ?? title
          if (hasSettledOutput(part) && !DIFF_TOOLS.has(part.type)) {
            return (
              <TraceCollapsible key={key}>
                <TraceCollapsibleTrigger>
                  <TraceTitle>{title}</TraceTitle>
                </TraceCollapsibleTrigger>
                <TraceCollapsibleContent>
                  <CodeBlock>
                    <CodeBlockContent>{outputText(part)}</CodeBlockContent>
                  </CodeBlock>
                </TraceCollapsibleContent>
              </TraceCollapsible>
            )
          }
          return (
            <TraceLine
              key={key}
              status={
                running && !hasSettledOutput(part) ? "running" : undefined
              }
            >
              <TraceTitle>{title}</TraceTitle>
            </TraceLine>
          )
        })}
      </Trace>
      {cards.map((part) => (
        <ToolRendererComponent
          key={part.toolCallId ?? part.type}
          part={part}
          chatStatus={chatStatus}
          toolRenderers={toolRenderers}
        />
      ))}
    </div>
  )
}
