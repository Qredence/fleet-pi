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

type OpenUIBodyAnalysis = {
  hasLeadingReactive: boolean
  hasRoot: boolean
  hasRootCall: boolean
}

const OPENUI_OPEN_PATTERN = /```(?:openui|openui-lang)(?=[ \t\r\n])/gi

const CLOSING_FENCE_LINE_PATTERN = /^[ \t]*```[ \t]*\r?$/

const PARTIAL_CLOSING_FENCE_SUFFIX_PATTERN = /(?:\r?\n|^)[ \t]*`{1,2}[ \t]*$/

const REACTIVE_DECL_PATTERN = /^\$[A-Za-z_]\w*[ \t]*=/

const ROOT_ASSIGN_PATTERN = /^root[ \t]*=/

const ROOT_CALL_ASSIGN_PATTERN = /^[A-Za-z_]\w*[ \t]*=[ \t]*Root[ \t]*\(/

const STATEMENT_ASSIGN_PATTERN = /^\$?[A-Za-z_]\w*[ \t]*=(?!=)/

const OPENUI_MARKER_PREFIX = "]]>openui:"

const OPENUI_MARKER_LINE_PATTERN = /^\]\]>openui:([a-z]+)(?:\?.*)?$/

const OPENUI_RETRY_PATTERN = /([^\n])(?=\]\]>openui:content(?:\?|\r?\n|$))/g

const OPENUI_RETRY_CUT_PATTERN = /[^\n](\]\]>[a-z:]*)$/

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

function analyzeOpenUIBody(source: string): OpenUIBodyAnalysis {
  let cursor = skipSpaceAndComments(source, 0)
  let hasLeadingReactive = false
  let onlyLeadingReactive = true

  while (cursor < source.length) {
    const rest = source.slice(cursor)
    if (onlyLeadingReactive && ROOT_ASSIGN_PATTERN.test(rest)) {
      return {
        hasRoot: true,
        hasRootCall: ROOT_CALL_ASSIGN_PATTERN.test(rest),
        hasLeadingReactive,
      }
    }
    if (ROOT_CALL_ASSIGN_PATTERN.test(rest)) {
      return {
        hasRoot: false,
        hasRootCall: true,
        hasLeadingReactive: onlyLeadingReactive ? hasLeadingReactive : false,
      }
    }
    const reactiveMatch = REACTIVE_DECL_PATTERN.exec(rest)
    if (reactiveMatch) {
      if (onlyLeadingReactive) {
        hasLeadingReactive = true
      }
      cursor = skipStatementValue(source, cursor + reactiveMatch[0].length)
      cursor = skipSpaceAndComments(source, cursor)
      continue
    }
    const statementMatch = STATEMENT_ASSIGN_PATTERN.exec(rest)
    if (statementMatch) {
      onlyLeadingReactive = false
      cursor = skipStatementValue(source, cursor + statementMatch[0].length)
      cursor = skipSpaceAndComments(source, cursor)
      continue
    }
    return {
      hasRoot: false,
      hasRootCall: false,
      hasLeadingReactive: false,
    }
  }

  return {
    hasRoot: false,
    hasRootCall: false,
    hasLeadingReactive: onlyLeadingReactive ? hasLeadingReactive : false,
  }
}

function extractFramedOpenUIContent(
  raw: string,
  options?: SegmentOpenUIOptions
): string | null {
  if (!raw.includes(OPENUI_MARKER_PREFIX)) return null

  const isStreaming = Boolean(options?.isStreaming)
  let text = raw.replace(OPENUI_RETRY_PATTERN, "$1\n")
  if (isStreaming) {
    const cut = OPENUI_RETRY_CUT_PATTERN.exec(text)
    if (cut && `${OPENUI_MARKER_PREFIX}content`.startsWith(cut[1])) {
      text = text.slice(0, cut.index + 1)
    }
  }

  const lines = text.split("\n")
  const lastLine = lines[lines.length - 1] ?? ""
  const held =
    isStreaming &&
    lastLine !== "" &&
    (lastLine.startsWith(OPENUI_MARKER_PREFIX) ||
      OPENUI_MARKER_PREFIX.startsWith(lastLine))
  if (held) lines.pop()

  const sections: Array<{ kind: string | null; lines: Array<string> }> = [
    { kind: null, lines: [] },
  ]
  const closeCurrentSection = () => {
    const body = sections[sections.length - 1].lines
    if (body.length > 0) {
      body[body.length - 1] = body[body.length - 1].replace(/\r$/, "")
    }
  }

  let hasMarker = false
  for (const [index, line] of lines.entries()) {
    const match = OPENUI_MARKER_LINE_PATTERN.exec(line.replace(/\r$/, ""))
    if (!match) {
      sections[sections.length - 1].lines.push(line)
      continue
    }

    hasMarker = true
    closeCurrentSection()
    if (match[1] === "end") {
      if (index === lines.length - 2 && lines[index + 1] === "") break
      continue
    }
    sections.push({ kind: match[1], lines: [] })
  }

  if (!hasMarker) {
    return held && lastLine.startsWith(OPENUI_MARKER_PREFIX) ? "" : null
  }
  if (held) closeCurrentSection()

  const kinds = sections.map((section) => section.kind)
  const winningIndex = Math.max(0, kinds.lastIndexOf("content"))
  const winningLines = sections[winningIndex].lines
  if (winningLines.length > 0) {
    winningLines[winningLines.length - 1] = winningLines[
      winningLines.length - 1
    ].replace(/\r$/, "")
  }
  return winningLines.join("\n")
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
  const framed = extractFramedOpenUIContent(content)
  if (framed !== null) {
    const analysis = analyzeOpenUIBody(framed.trim())
    return analysis.hasRoot || analysis.hasRootCall
  }

  const cleaned = content.trim()
  const fences = findOpenUIFences(cleaned)
  if (
    fences.length === 1 &&
    fences[0].start === 0 &&
    fences[0].end === cleaned.length
  ) {
    const analysis = analyzeOpenUIBody(fences[0].body.trim())
    return analysis.hasRoot || analysis.hasRootCall
  }

  return analyzeOpenUIBody(cleaned).hasRoot
}

function segmentUnframedOpenUIContent(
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
      analysis.hasRootCall ||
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

export function segmentOpenUIContent(
  content: string,
  options?: SegmentOpenUIOptions
): Array<OpenUIContentSegment> {
  const framed = extractFramedOpenUIContent(content, options)
  if (framed !== null) {
    const analysis = analyzeOpenUIBody(framed.trim())
    if (
      analysis.hasRoot ||
      analysis.hasRootCall ||
      (Boolean(options?.isStreaming) && analysis.hasLeadingReactive)
    ) {
      return [{ type: "openui", content }]
    }
    return segmentUnframedOpenUIContent(framed, options)
  }

  return segmentUnframedOpenUIContent(content, options)
}
