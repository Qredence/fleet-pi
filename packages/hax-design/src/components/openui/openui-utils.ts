export type OpenUIContentSegment =
  | { content: string; type: "markdown" }
  | { content: string; type: "openui" }

export type SegmentOpenUIOptions = {
  isStreaming?: boolean
}

type OpenUIFenceMatch = {
  body: string
  closed: boolean
  end: number
  start: number
}

const OPENUI_OPEN_PATTERN = /```(?:openui|openui-lang)(?=[ \t\r\n])/gi

const CLOSING_FENCE_LINE_PATTERN = /^[ \t]*```[ \t]*\r?$/

const PARTIAL_CLOSING_FENCE_SUFFIX_PATTERN = /(?:\r?\n|^)[ \t]*`{1,2}[ \t]*$/

const REACTIVE_DECL_PATTERN = /^\$[A-Za-z_]\w*[ \t]*=/

const ROOT_ASSIGN_PATTERN = /^root[ \t]*=/

function isClosingFenceLine(line: string) {
  return CLOSING_FENCE_LINE_PATTERN.test(line)
}

function skipSpaceAndComments(source: string, start: number): number {
  let i = start
  while (i < source.length) {
    const ch = source[i]
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1
      continue
    }
    if (ch === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i + 2)
      i = nl === -1 ? source.length : nl + 1
      continue
    }
    break
  }
  return i
}

function skipStatementValue(source: string, start: number): number {
  let i = start
  let depth = 0
  let quote: '"' | "'" | '"""' | null = null

  while (i < source.length) {
    if (quote === '"""') {
      if (source.startsWith('"""', i)) {
        quote = null
        i += 3
        continue
      }
      i += 1
      continue
    }

    const ch = source[i]
    if (quote) {
      if (ch === "\\") {
        i += 2
        continue
      }
      if (ch === quote) {
        quote = null
      }
      i += 1
      continue
    }

    if (source.startsWith('"""', i)) {
      quote = '"""'
      i += 3
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      i += 1
      continue
    }
    if (ch === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i + 2)
      if (depth === 0) {
        return nl === -1 ? source.length : nl + 1
      }
      i = nl === -1 ? source.length : nl + 1
      continue
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      depth += 1
    } else if (ch === ")" || ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1)
    } else if ((ch === "\n" || ch === "\r") && depth === 0) {
      return i + 1
    }
    i += 1
  }

  return i
}

function analyzeOpenUIBody(source: string): {
  hasLeadingReactive: boolean
  hasRoot: boolean
} {
  let cursor = skipSpaceAndComments(source, 0)
  let hasLeadingReactive = false

  while (cursor < source.length) {
    const rest = source.slice(cursor)
    if (ROOT_ASSIGN_PATTERN.test(rest)) {
      return { hasRoot: true, hasLeadingReactive }
    }
    const reactiveMatch = REACTIVE_DECL_PATTERN.exec(rest)
    if (reactiveMatch) {
      hasLeadingReactive = true
      cursor = skipStatementValue(source, cursor + reactiveMatch[0].length)
      cursor = skipSpaceAndComments(source, cursor)
      continue
    }
    return { hasRoot: false, hasLeadingReactive: false }
  }

  return { hasRoot: false, hasLeadingReactive }
}

function findOpenUIFences(content: string): Array<OpenUIFenceMatch> {
  const matches: Array<OpenUIFenceMatch> = []
  let cursor = 0

  while (cursor < content.length) {
    OPENUI_OPEN_PATTERN.lastIndex = cursor
    const open = OPENUI_OPEN_PATTERN.exec(content)
    if (!open) break

    const start = open.index
    const afterOpen = start + open[0].length
    let headerEnd = afterOpen
    while (content[headerEnd] === " " || content[headerEnd] === "\t") {
      headerEnd += 1
    }

    const nextChar = content[headerEnd]
    if (nextChar === "\n" || nextChar === "\r") {
      // Multiline fence: require a line-bound closing ``` so embedded
      // backticks inside OpenUI string literals stay inside the program.
      const bodyStart =
        nextChar === "\r" && content[headerEnd + 1] === "\n"
          ? headerEnd + 2
          : headerEnd + 1
      let lineStart = bodyStart
      let foundClose: OpenUIFenceMatch | undefined
      while (lineStart < content.length) {
        const newlineIndex = content.indexOf("\n", lineStart)
        const lineEnd = newlineIndex === -1 ? content.length : newlineIndex
        const line = content.slice(lineStart, lineEnd)
        if (isClosingFenceLine(line)) {
          const end = line.endsWith("\r") ? lineEnd - 1 : lineEnd
          foundClose = {
            start,
            end,
            body: content.slice(bodyStart, lineStart),
            closed: true,
          }
          break
        }
        if (newlineIndex === -1) break
        lineStart = newlineIndex + 1
      }
      if (foundClose) {
        matches.push(foundClose)
        cursor = foundClose.end
      } else {
        // Unclosed multiline fence (e.g. while streaming): treat the remainder
        // as an open segment so OpenUI can render progressively.
        const rawBody = content.slice(bodyStart)
        const body = rawBody.replace(PARTIAL_CLOSING_FENCE_SUFFIX_PATTERN, "")
        matches.push({
          start,
          end: content.length,
          body,
          closed: false,
        })
        cursor = content.length
      }
      continue
    }

    if (headerEnd > afterOpen) {
      // Inline shorthand: ```openui root = A()``` on a single line.
      const crIndex = content.indexOf("\r", headerEnd)
      const lfIndex = content.indexOf("\n", headerEnd)
      const lineEnd =
        crIndex === -1
          ? lfIndex === -1
            ? content.length
            : lfIndex
          : lfIndex === -1
            ? crIndex
            : Math.min(crIndex, lfIndex)
      const closeIndex = content.indexOf("```", headerEnd)
      if (closeIndex !== -1 && closeIndex < lineEnd) {
        matches.push({
          start,
          end: closeIndex + 3,
          body: content.slice(headerEnd, closeIndex),
          closed: true,
        })
        cursor = closeIndex + 3
        continue
      }
    }

    cursor = afterOpen
  }

  return matches
}

export function stripOpenUIWrapper(content: string) {
  const cleaned = content.trim()
  const fences = findOpenUIFences(cleaned)

  if (
    fences.length === 1 &&
    fences[0].start === 0 &&
    fences[0].end === cleaned.length
  ) {
    return fences[0].body.trim()
  }

  return cleaned
}

export function isOpenUIProgram(content: string) {
  return analyzeOpenUIBody(stripOpenUIWrapper(content)).hasRoot
}

export function segmentOpenUIContent(
  content: string,
  options?: SegmentOpenUIOptions
): Array<OpenUIContentSegment> {
  const stripped = content.trim()
  if (analyzeOpenUIBody(stripped).hasRoot) {
    return [{ type: "openui", content: stripped }]
  }

  const segments: Array<OpenUIContentSegment> = []
  let lastIndex = 0

  for (const fence of findOpenUIFences(content)) {
    const markdown = content.slice(lastIndex, fence.start)
    if (markdown.trim()) {
      segments.push({ type: "markdown", content: markdown })
    }

    const openUI = fence.body.trim()
    const analysis = analyzeOpenUIBody(openUI)
    const isValidOpenUI =
      analysis.hasRoot ||
      (Boolean(options?.isStreaming) &&
        !fence.closed &&
        analysis.hasLeadingReactive)

    segments.push(
      isValidOpenUI
        ? { type: "openui", content: openUI }
        : { type: "markdown", content: content.slice(fence.start, fence.end) }
    )

    lastIndex = fence.end
  }

  const trailingMarkdown = content.slice(lastIndex)
  if (trailingMarkdown.trim()) {
    segments.push({ type: "markdown", content: trailingMarkdown })
  }

  return segments.length > 0 ? segments : [{ type: "markdown", content }]
}
