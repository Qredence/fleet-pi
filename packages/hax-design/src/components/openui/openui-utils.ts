export type OpenUIContentSegment =
  | { content: string; type: "markdown" }
  | { content: string; type: "openui" }

const OPENUI_FENCE_PATTERN =
  /```(?:openui|openui-lang)(?:[ \t]*\r?\n|[ \t]+)([\s\S]*?)```/gi

export function stripOpenUIWrapper(content: string) {
  const cleaned = content.trim()
  const openUIFenceMatch = cleaned.matchAll(OPENUI_FENCE_PATTERN).next().value

  if (openUIFenceMatch?.[0] === cleaned) {
    return openUIFenceMatch[1].trim()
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

  for (const match of content.matchAll(OPENUI_FENCE_PATTERN)) {
    const index = match.index
    const markdown = content.slice(lastIndex, index)
    if (markdown.trim()) {
      segments.push({ type: "markdown", content: markdown })
    }

    const openUI = match[1].trim()
    segments.push(
      openUI.startsWith("root =")
        ? { type: "openui", content: openUI }
        : { type: "markdown", content: match[0] }
    )

    lastIndex = index + match[0].length
  }

  const trailingMarkdown = content.slice(lastIndex)
  if (trailingMarkdown.trim()) {
    segments.push({ type: "markdown", content: trailingMarkdown })
  }

  return segments.length > 0 ? segments : [{ type: "markdown", content }]
}
