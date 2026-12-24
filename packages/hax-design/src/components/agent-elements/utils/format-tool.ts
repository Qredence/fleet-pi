const MAX_COMPARE_DEPTH = 8

function areValuesEqual(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true
  if (depth >= MAX_COMPARE_DEPTH) return false
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  ) {
    return false
  }

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (!areValuesEqual(a[i], b[i], depth + 1)) return false
    }
    return true
  }

  const recordA = a as Record<string, unknown>
  const recordB = b as Record<string, unknown>
  const keysA = Object.keys(recordA)
  const keysB = Object.keys(recordB)
  if (keysA.length !== keysB.length) return false

  for (const key of keysA) {
    if (!Object.hasOwn(recordB, key)) return false
    if (!areValuesEqual(recordA[key], recordB[key], depth + 1)) return false
  }
  return true
}

function arePartsEqual(prev: any, next: any): boolean {
  if (prev === next) return true
  if (!prev || !next) return false
  if (prev.toolCallId !== next.toolCallId) return false
  if (prev.type !== next.type) return false
  if (prev.state !== next.state) return false
  if (!areValuesEqual(prev.input, next.input)) return false
  if (!areValuesEqual(prev.output, next.output)) return false
  if (!areValuesEqual(prev.args, next.args)) return false
  if (!areValuesEqual(prev.result, next.result)) return false
  return true
}

function isToolCompleted(part: any): boolean {
  if (!part) return false
  if (part.output !== undefined && part.output !== null) return true
  if (
    part.state === "output-available" ||
    part.state === "output-error" ||
    part.state === "error" ||
    part.state === "result"
  ) {
    return true
  }
  return false
}

/** Deep compare function for tool part props. Used with React.memo(). */
export function areToolPropsEqual<T extends { part: any; chatStatus?: string }>(
  prevProps: T,
  nextProps: T
): boolean {
  if (!arePartsEqual(prevProps.part, nextProps.part)) return false

  const prevRecord = prevProps as Record<string, unknown>
  const nextRecord = nextProps as Record<string, unknown>
  const prevKeys = Object.keys(prevRecord)
  const nextKeys = Object.keys(nextRecord)
  if (prevKeys.length !== nextKeys.length) return false

  for (const key of prevKeys) {
    if (key === "part" || key === "chatStatus") continue
    if (!Object.hasOwn(nextRecord, key)) return false
    if (!areValuesEqual(prevRecord[key], nextRecord[key])) return false
  }

  if (isToolCompleted(nextProps.part)) return true
  return prevProps.chatStatus === nextProps.chatStatus
}

/** Format elapsed milliseconds into a human-readable string */
export function formatElapsedTime(ms: number): string {
  if (ms < 1000) return ""
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const remainingSeconds = seconds % 60
  if (remainingSeconds === 0) return `${minutes}m`
  return `${minutes}m ${remainingSeconds}s`
}

/** Get tool status from part state */
export function getToolStatus(part: any, chatStatus?: string) {
  const basePending =
    part.state !== "output-available" && part.state !== "output-error"
  const isError =
    part.state === "output-error" ||
    (part.state === "output-available" && part.output?.success === false)
  const isSuccess = part.state === "output-available" && !isError
  const isPending = basePending && chatStatus === "streaming"
  const isInterrupted =
    basePending && chatStatus !== "streaming" && chatStatus !== undefined

  return { isPending, isError, isSuccess, isInterrupted }
}
