import {
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconCopy,
  IconX,
} from "@tabler/icons-react"
import { memo, useCallback, useEffect, useState } from "react"

import { useToolComplete } from "../hooks/use-tool-complete"
import { TextShimmer } from "../text-shimmer"
import { cn } from "../utils/cn"
import { adaptToolPart } from "../utils/tool-adapters"

import type { StepState, TimelineStep } from "../types/timeline"

const LONG_OUTPUT_LINE_THRESHOLD = 6
const LONG_OUTPUT_CHAR_THRESHOLD = 400

function extractCommandSummary(cmd: string): string {
  return cmd
    .split("|")
    .map((s) => s.trim().split(/\s+/)[0] ?? "")
    .filter(Boolean)
    .slice(0, 4)
    .join(", ")
}

type BashToolTerminalCardProps = {
  step: Extract<TimelineStep, { type: "tool-call" }>
  state: StepState
  onComplete: () => void
  isOutputError?: boolean
}

function BashToolTerminalCard({
  step,
  state,
  onComplete,
  isOutputError = false,
}: BashToolTerminalCardProps) {
  useToolComplete(state === "animating", step.duration, onComplete)
  const [isExpanded, setIsExpanded] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])

  const isPending = state === "animating" && !isOutputError
  const command = step.bashCommand ?? step.toolDetail
  const summary = extractCommandSummary(command)
  const bashOutput = step.bashOutput ?? ""
  const outputLines = bashOutput ? bashOutput.split("\n") : []
  const isLongOutput =
    outputLines.length > LONG_OUTPUT_LINE_THRESHOLD ||
    bashOutput.length > LONG_OUTPUT_CHAR_THRESHOLD

  const isFailed =
    !isPending && (step.bashSuccess === false || Boolean(isOutputError))
  const isSucceeded = !isPending && step.bashSuccess === true && !isOutputError

  const handleCopy = useCallback(() => {
    const text = bashOutput ? `$ ${command}\n${bashOutput}` : command
    if (!text) return
    navigator.clipboard
      ?.writeText(text)
      .then(() => setCopied(true))
      .catch(() => {})
  }, [bashOutput, command])

  return (
    <div className="overflow-hidden rounded-an-tool-border-radius border border-border bg-an-tool-background">
      <div className="flex h-7 items-center justify-between gap-2 pr-1.5 pl-2.5">
        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
          {isPending ? (
            <TextShimmer
              as="span"
              duration={1.2}
              className="m-0 inline-flex h-full items-center truncate text-xs leading-none"
            >
              Running command: {summary}
            </TextShimmer>
          ) : (
            <span className="truncate text-xs text-muted-foreground">
              Ran command: {summary}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {isSucceeded && (
            <span
              data-status="success"
              className="inline-flex items-center gap-0.5 rounded-sm bg-success/10 px-1.5 py-0.5 text-xs leading-none font-medium text-success"
            >
              <IconCheck className="size-2.5" aria-hidden="true" />
              <span>OK</span>
            </span>
          )}
          {isFailed && (
            <span
              data-status="error"
              className="inline-flex items-center gap-0.5 rounded-sm bg-destructive/10 px-1.5 py-0.5 text-xs leading-none font-medium text-destructive"
            >
              <IconX className="size-2.5" aria-hidden="true" />
              <span>Failed</span>
            </span>
          )}
          {command && (
            <button
              type="button"
              onClick={handleCopy}
              aria-label={copied ? "Copied" : "Copy command and output"}
              title={copied ? "Copied" : "Copy command and output"}
              className="inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              {copied ? (
                <IconCheck className="size-3 text-success" aria-hidden="true" />
              ) : (
                <IconCopy className="size-3" aria-hidden="true" />
              )}
            </button>
          )}
          {isPending && (
            <svg
              className="size-3 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <circle
                cx="8"
                cy="8"
                r="6"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeDasharray="28"
                strokeDashoffset="7"
                strokeLinecap="round"
              />
            </svg>
          )}
        </div>
      </div>
      <div className="overflow-hidden border-t border-border bg-background px-2.5 py-1.5 font-mono text-xs leading-4">
        <div className="break-all">
          <span className="text-warning-foreground select-none">$ </span>
          <span className="text-foreground">{command}</span>
        </div>
        {!isPending && bashOutput && (
          <div className="mt-1.5">
            <pre
              className={cn(
                "overflow-x-auto overflow-y-auto font-mono wrap-break-word whitespace-pre-wrap text-muted-foreground",
                isLongOutput && !isExpanded && "max-h-35",
                isLongOutput && isExpanded && "max-h-105"
              )}
            >
              {bashOutput}
            </pre>
            {isLongOutput && (
              <button
                type="button"
                onClick={() => setIsExpanded((prev) => !prev)}
                aria-expanded={isExpanded}
                className="mt-1.5 inline-flex items-center gap-1 rounded-sm px-1 py-0.5 font-sans text-xs font-medium text-muted-foreground transition-colors hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                {isExpanded ? (
                  <>
                    <IconChevronUp className="size-3" aria-hidden="true" />
                    <span>Show less</span>
                  </>
                ) : (
                  <>
                    <IconChevronDown className="size-3" aria-hidden="true" />
                    <span>Show all ({outputLines.length} lines)</span>
                  </>
                )}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export type BashToolProps = {
  part: any
}

const NOOP = () => {}

export const BashTool = memo(function BashToolComponent({
  part,
}: BashToolProps) {
  const { step, stepState } = adaptToolPart(part, "Bash")
  const isOutputError = part.state === "output-error"

  return (
    <BashToolTerminalCard
      step={step}
      state={stepState}
      onComplete={NOOP}
      isOutputError={isOutputError}
    />
  )
})
