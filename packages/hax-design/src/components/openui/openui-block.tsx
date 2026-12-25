import {
  BuiltinActionType,
  Renderer,
  parseMessage,
} from "@openuidev/react-lang"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import { openUILibrary } from "./openui-library"

import type {
  ActionEvent,
  OpenUIError,
  ParseResult,
} from "@openuidev/react-lang"

export type OpenUIBlockProps = {
  blockId: string
  content: string
  initialState?: Record<string, unknown>
  isStreaming?: boolean
  onAction?: (message: string) => void
  onStateUpdate: (blockId: string, state: Record<string, unknown>) => void
}

export type OpenUIDiagnostic =
  | OpenUIError
  | {
      source: "parser"
      code: "unresolved-reference"
      message: string
      severity?: "warning"
      component?: string
      path?: string
      statementId?: string
    }

const OPENUI_MARKER_PREFIX = "]]>openui:"

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function formatContinueConversationMessage(
  event: ActionEvent
): string | null {
  if (event.type !== BuiltinActionType.ContinueConversation) return null

  const message = event.humanFriendlyMessage.trim()
  if (!message) return null

  const hasFormState =
    isPlainObject(event.formState) && Object.keys(event.formState).length > 0
  const hasContext = event.params.context !== undefined

  if (!hasFormState && !hasContext) {
    return message
  }

  const payload: Record<string, unknown> = {}
  if (hasFormState) {
    payload.formState = event.formState
  }
  if (hasContext) {
    payload.context = event.params.context
  }

  return `${message}\n\nOpenUI context: ${JSON.stringify(payload)}`
}

export function resolveInitialState(
  content: string,
  initialState: Record<string, unknown> | undefined,
  isStreaming?: boolean
): Record<string, unknown> | undefined {
  if (initialState && Object.keys(initialState).length > 0) {
    return initialState
  }

  if (!content.includes(OPENUI_MARKER_PREFIX)) {
    return initialState
  }

  const parsed = parseMessage(content, { streaming: isStreaming })
  if (!isPlainObject(parsed.context)) {
    return initialState
  }

  if (isPlainObject(parsed.context.formState)) {
    const reactiveEntries = Object.entries(parsed.context).filter(([key]) =>
      key.startsWith("$")
    )
    return {
      ...parsed.context.formState,
      ...Object.fromEntries(reactiveEntries),
    }
  }

  return parsed.context
}

function getDiagnosticKey(item: OpenUIDiagnostic): string {
  return `${item.code}|${item.component ?? ""}|${item.path ?? ""}|${item.statementId ?? ""}|${item.message}`
}

export function collectOpenUIDiagnostics(
  runtimeErrors: ReadonlyArray<OpenUIError>,
  parseResult: ParseResult | null,
  isStreaming?: boolean
): {
  errors: Array<OpenUIDiagnostic>
  warnings: Array<OpenUIDiagnostic>
  hasRenderedTree: boolean
} {
  if (isStreaming) {
    return { errors: [], warnings: [], hasRenderedTree: false }
  }

  const combined: Array<OpenUIDiagnostic> = []
  const seenParserKeys = new Set<string>()

  for (const error of runtimeErrors) {
    if (error.source === "parser") {
      const key = getDiagnosticKey(error)
      if (seenParserKeys.has(key)) continue
      seenParserKeys.add(key)
    }
    combined.push(error)
  }

  if (parseResult) {
    for (const error of parseResult.meta.errors) {
      const diagnostic: OpenUIError = {
        source: "parser",
        code: error.code,
        component: error.component,
        path: error.path,
        message: error.message,
        ...(error.statementId !== undefined
          ? { statementId: error.statementId }
          : {}),
        ...(error.severity !== undefined ? { severity: error.severity } : {}),
      }
      const key = getDiagnosticKey(diagnostic)
      if (seenParserKeys.has(key)) continue
      seenParserKeys.add(key)
      combined.push(diagnostic)
    }

    for (const ref of parseResult.meta.unresolved) {
      const diagnostic: OpenUIDiagnostic = {
        source: "parser",
        code: "unresolved-reference",
        message: `Reference "${ref}" was used but never defined.`,
      }
      const key = getDiagnosticKey(diagnostic)
      if (seenParserKeys.has(key)) continue
      seenParserKeys.add(key)
      combined.push(diagnostic)
    }
  }

  const errors: Array<OpenUIDiagnostic> = []
  const warnings: Array<OpenUIDiagnostic> = []

  for (const item of combined) {
    if (item.severity === "warning") {
      warnings.push(item)
    } else {
      errors.push(item)
    }
  }

  return {
    errors,
    warnings,
    hasRenderedTree: Boolean(parseResult?.root || parseResult?.rootExpression),
  }
}

function OpenUIDiagnostics({
  errors,
  hasRenderedTree = false,
  raw,
}: {
  errors: ReadonlyArray<OpenUIDiagnostic>
  hasRenderedTree?: boolean
  raw: string
}) {
  if (errors.length === 0) return null

  const messages = errors
    .map((error) => error.message)
    .filter((message): message is string => Boolean(message))

  const summary = messages[0] ?? "OpenUI output could not be rendered."
  const lead = hasRenderedTree
    ? "Some OpenUI elements could not be rendered."
    : "The generated UI could not be rendered."

  return (
    <div className="mt-4 w-full overflow-x-auto rounded-md border border-destructive/40 bg-destructive/10 p-4 text-xs text-destructive">
      <h4 className="mb-2 font-bold">OpenUI Render Error</h4>
      <p className="mb-3 leading-relaxed text-pretty">
        {lead} {summary}
      </p>
      <details className="border-t border-destructive/30 pt-3">
        <summary className="cursor-pointer font-semibold">
          Technical details
        </summary>
        <pre className="mt-3 mb-4 font-mono whitespace-pre-wrap">
          {JSON.stringify(errors, null, 2)}
        </pre>
        <div className="border-t border-destructive/30 pt-4">
          <h5 className="mb-2 font-bold text-balance">
            Raw output generated by AI:
          </h5>
          <pre className="font-mono whitespace-pre-wrap">{raw}</pre>
        </div>
      </details>
    </div>
  )
}

export default function OpenUIBlock({
  blockId,
  content,
  initialState,
  isStreaming,
  onAction,
  onStateUpdate,
}: OpenUIBlockProps) {
  const [runtimeErrors, setRuntimeErrors] = useState<Array<OpenUIError>>([])
  const [parseResult, setParseResult] = useState<ParseResult | null>(null)
  const lastWarningKeyRef = useRef("")

  const handleError = useCallback((nextErrors: Array<OpenUIError>) => {
    const blockingErrors = nextErrors.filter(
      (error) => error.severity !== "warning"
    )
    if (blockingErrors.length > 0) {
      console.warn("OpenUI parsing/validation errors:", blockingErrors)
    }

    setTimeout(() => {
      setRuntimeErrors((previousErrors) =>
        JSON.stringify(previousErrors) === JSON.stringify(nextErrors)
          ? previousErrors
          : nextErrors
      )
    }, 0)
  }, [])

  const handleAction = useCallback(
    (event: ActionEvent) => {
      const message = formatContinueConversationMessage(event)
      if (message) onAction?.(message)
    },
    [onAction]
  )

  const handleStateUpdate = useCallback(
    (state: Record<string, unknown>) => {
      onStateUpdate(blockId, state)
    },
    [blockId, onStateUpdate]
  )

  const resolvedInitialState = useMemo(
    () => resolveInitialState(content, initialState, isStreaming),
    [content, initialState, isStreaming]
  )

  const diagnostics = useMemo(
    () => collectOpenUIDiagnostics(runtimeErrors, parseResult, isStreaming),
    [runtimeErrors, parseResult, isStreaming]
  )

  useEffect(() => {
    if (diagnostics.warnings.length === 0) {
      lastWarningKeyRef.current = ""
      return
    }
    const warningKey = JSON.stringify(diagnostics.warnings)
    if (warningKey === lastWarningKeyRef.current) return
    lastWarningKeyRef.current = warningKey
    console.warn("OpenUI parsing/validation warnings:", diagnostics.warnings)
  }, [diagnostics.warnings])

  return (
    <div className="flex w-full flex-col gap-2">
      <Renderer
        initialState={resolvedInitialState}
        isStreaming={isStreaming}
        library={openUILibrary}
        response={content}
        onAction={handleAction}
        onError={handleError}
        onParseResult={setParseResult}
        onStateUpdate={handleStateUpdate}
      />
      {diagnostics.errors.length > 0 ? (
        <OpenUIDiagnostics
          errors={diagnostics.errors}
          hasRenderedTree={diagnostics.hasRenderedTree}
          raw={content}
        />
      ) : null}
    </div>
  )
}
