import type { CustomToolRendererProps } from "../types"
import type { ComponentType } from "react"

export type ToolPartBase = {
  type: string
  toolCallId?: string
  state?: string
  input?: unknown
  output?: unknown
  result?: unknown
}

export type ToolRendererProps = {
  part: ToolPartBase
  nestedTools?: Array<ToolPartBase>
  chatStatus?: string
  toolRenderers?: Record<string, ComponentType<CustomToolRendererProps>>
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

/** Read a string field off a possibly-unknown record (e.g. tool input). */
export function stringField(value: unknown, key: string): string | undefined {
  if (!isRecord(value) || !Object.hasOwn(value, key)) return undefined
  const field: unknown = Reflect.get(value, key)
  return typeof field === "string" ? field : undefined
}

export function isTextPart(
  part: unknown
): part is { type: "text"; text: string } {
  return isRecord(part) && part.type === "text" && typeof part.text === "string"
}

export function isErrorPart(
  part: unknown
): part is { type: "error"; title?: string; message: string } {
  return (
    isRecord(part) && part.type === "error" && typeof part.message === "string"
  )
}

export function isV5ToolPart(part: unknown): part is ToolPartBase {
  if (!isRecord(part)) return false
  const partType = part.type
  return (
    partType === "dynamic-tool" ||
    (typeof partType === "string" && partType.startsWith("tool-"))
  )
}

export function getTextFromParts(
  parts: Array<unknown>,
  joiner: string
): string {
  return parts
    .filter(isTextPart)
    .map((part) => part.text)
    .join(joiner)
}
