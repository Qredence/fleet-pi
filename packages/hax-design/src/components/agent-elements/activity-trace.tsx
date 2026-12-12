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

function inputText(input: unknown) {
  if (input === undefined || input === null) return ""
  if (typeof input === "string") return input
  return JSON.stringify(input, null, 2)
}

function ToolActivity({ part }: { part: ActivityPart }) {
  const failed = part.state === "output-error"
  const input = inputText(part.input)
  const output = outputText(part)
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>
        <TraceLine status={failed ? "error" : undefined}>
          <TraceTitle>{toolTitle(part)}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        {input ? <p className="mb-2 whitespace-pre-wrap">{input}</p> : null}
        {output ? (
          <CodeBlock size="sm">
            <CodeBlockContent wrap className="max-h-64">
              {output}
            </CodeBlockContent>
          </CodeBlock>
        ) : null}
      </TraceCollapsibleContent>
    </TraceCollapsible>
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
            return <ToolActivity key={key} part={part} />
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
