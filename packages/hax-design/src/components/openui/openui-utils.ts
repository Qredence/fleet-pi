export type OpenUIContentSegment =
  | { content: string; type: "markdown" }
  | { content: string; type: "openui" }

type OpenUIFenceMatch = {
  body: string
  end: number
  start: number
}

const OPENUI_OPEN_PATTERN = /```(?:openui|openui-lang)(?=[ \t\r\n])/gi

const CLOSING_FENCE_LINE_PATTERN = /^[ \t]*```[ \t]*\r?$/

function isClosingFenceLine(line: string) {
  return CLOSING_FENCE_LINE_PATTERN.test(line)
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
        cursor = bodyStart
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
  return stripOpenUIWrapper(content).startsWith("root =")
}

export function segmentOpenUIContent(
  content: string
): Array<OpenUIContentSegment> {
  const stripped = content.trim()
  if (stripped.startsWith("root =")) {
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
    segments.push(
      openUI.startsWith("root =")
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
