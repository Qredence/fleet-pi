import { useState } from "react"

import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceLine,
  TraceTitle,
} from "../trace"

import type { ToolRendererProps } from "./utils/chat-message-parts"

type ActivityPart = ToolRendererProps["part"]

function stringField(value: unknown, key: string) {
  if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) {
    return undefined
  }
  const field: unknown = Reflect.get(value, key)
  return typeof field === "string" ? field : undefined
}

function thoughtText(part: ActivityPart) {
  return (
    stringField(part.input, "thought") ??
    (typeof part.output === "string" ? part.output : "")
  )
}

/** Reasoning: "Thinking" and open while the thought streams, then "Thought" and collapsed. */
export function Reasoning({ part }: { part: ActivityPart }) {
  const running = part.state === "input-streaming"
  const text = thoughtText(part)
  const [open, setOpen] = useState<boolean>()
  const line = (
    <TraceLine status={running ? "running" : undefined}>
      <TraceTitle>{running ? "Thinking" : "Thought"}</TraceTitle>
    </TraceLine>
  )

  if (!text) {
    return <Trace>{line}</Trace>
  }

  return (
    <Trace>
      <TraceCollapsible open={open ?? running} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="whitespace-pre-wrap">
          {text}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}
