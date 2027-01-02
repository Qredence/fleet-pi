"use client"

import { createCodePlugin } from "@streamdown/code"
import { memo } from "react"
import { Streamdown, defaultRemarkPlugins } from "streamdown"

import { cn } from "./utils/cn"

import type { Components } from "streamdown"

const FENCE_OPEN_PATTERN = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/
const NUMBERED_LIST_BREAK_PATTERN =
  /^(\d+)\.[ \t]*\r?\n(?:[ \t]*\r?\n)*[ \t]*(?=\S)/gm

function isClosingFenceLine(
  line: string,
  fenceChar: "`" | "~",
  fenceLength: number
): boolean {
  let index = 0
  while (index < line.length && index < 3 && line[index] === " ") {
    index += 1
  }
  let run = 0
  while (index < line.length && line[index] === fenceChar) {
    run += 1
    index += 1
  }
  if (run < fenceLength) return false
  while (index < line.length) {
    const ch = line[index]
    if (ch !== " " && ch !== "\t") return false
    index += 1
  }
  return true
}

function fixNumberedListBreaks(text: string): string {
  const lines = text.split("\n")
  const output: Array<string> = []
  const proseLines: Array<string> = []
  let fenceChar: "`" | "~" | null = null
  let fenceLength = 0

  const flushProse = () => {
    if (proseLines.length === 0) return
    const chunk = proseLines.join("\n")
    output.push(chunk.replace(NUMBERED_LIST_BREAK_PATTERN, "$1. "))
    proseLines.length = 0
  }

  for (const rawLine of lines) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine
    if (fenceChar === null) {
      const match = FENCE_OPEN_PATTERN.exec(line)
      if (match) {
        const marker = match[1]
        const info = match[2] ?? ""
        const char = marker.startsWith("`") ? "`" : "~"
        if (!(char === "`" && info.includes("`"))) {
          flushProse()
          fenceChar = char
          fenceLength = marker.length
          output.push(rawLine)
          continue
        }
      }
      proseLines.push(rawLine)
    } else {
      output.push(rawLine)
      if (isClosingFenceLine(line, fenceChar, fenceLength)) {
        fenceChar = null
        fenceLength = 0
      }
    }
  }

  flushProse()
  return output.join("\n")
}

const SAFE_MARKDOWN_PROTOCOLS = new Set(["http:", "https:", "mailto:"])

/**
 * Defense-in-depth URL protocol allowlist for rendered markdown links so
 * `javascript:`, `vbscript:`, or `data:` links can never become clickable.
 */
export function isSafeMarkdownHref(href: string): boolean {
  const trimmed = href.trim()
  if (!trimmed) return false
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i)
    if (code <= 31 || code === 127) return false
  }
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    (trimmed.startsWith("/") && !trimmed.startsWith("//"))
  ) {
    return true
  }
  try {
    const parsed = new URL(trimmed)
    return SAFE_MARKDOWN_PROTOCOLS.has(parsed.protocol.toLowerCase())
  } catch {
    return false
  }
}

export type MarkdownProps = {
  content: string
  className?: string
  textContrast?: "normal" | "high"
}

export const codePlugin = createCodePlugin({
  themes: ["github-light", "github-dark"],
})

type SupportedLanguageArg = Parameters<typeof codePlugin.supportsLanguage>[0]

function supportsCodeLanguage(lang: string): boolean {
  return codePlugin.supportsLanguage(lang as SupportedLanguageArg)
}

const MARKDOWN_PLUGINS = { code: codePlugin }

type MarkdownAstNode = {
  type?: string
  lang?: string | null
  children?: Array<MarkdownAstNode>
}

function isMarkdownAstNode(value: unknown): value is MarkdownAstNode {
  return typeof value === "object" && value !== null
}

function walkMarkdownAst(
  node: MarkdownAstNode,
  visitor: (current: MarkdownAstNode) => void
): void {
  visitor(node)
  if (!Array.isArray(node.children)) return
  for (const child of node.children) {
    walkMarkdownAst(child, visitor)
  }
}

function normalizeCodeFenceLanguagePlugin() {
  return (tree: unknown) => {
    if (!isMarkdownAstNode(tree)) return
    walkMarkdownAst(tree, (node) => {
      if (node.type !== "code" || typeof node.lang !== "string") return
      const normalized = node.lang.trim().toLowerCase()
      if (!normalized) return
      node.lang = supportsCodeLanguage(normalized) ? normalized : "text"
    })
  }
}

const MARKDOWN_REMARK_PLUGINS = [
  ...Object.values(defaultRemarkPlugins),
  normalizeCodeFenceLanguagePlugin,
]

const MARKDOWN_COMPONENTS: Components = {
  h1: ({ children, ...props }) => (
    <h1 className="an-md-h1 mt-3 mb-1.5 text-base font-semibold" {...props}>
      {children}
    </h1>
  ),
  h2: ({ children, ...props }) => (
    <h2 className="an-md-h2 mt-3 mb-1.5 text-base font-semibold" {...props}>
      {children}
    </h2>
  ),
  h3: ({ children, ...props }) => (
    <h3 className="an-md-h3 mt-2 mb-1 text-sm font-semibold" {...props}>
      {children}
    </h3>
  ),
  h4: ({ children, ...props }) => (
    <h4 className="an-md-h4 mt-2 mb-1 text-sm font-medium" {...props}>
      {children}
    </h4>
  ),
  p: ({ children, ...props }) => (
    <p
      className="an-md-p text-sm leading-relaxed text-an-foreground/80"
      {...props}
    >
      {children}
    </p>
  ),
  ul: ({ children, ...props }) => (
    <ul
      className="an-md-ul mb-2 flex list-outside list-disc flex-col gap-0.5 pl-4 text-sm text-an-foreground/80"
      {...props}
    >
      {children}
    </ul>
  ),
  ol: ({ children, ...props }) => (
    <ol
      className="an-md-ol mb-2 flex list-outside list-decimal flex-col gap-0.5 pl-5 text-sm text-an-foreground/80"
      {...props}
    >
      {children}
    </ol>
  ),
  li: ({ children, ...props }) => (
    <li className="an-md-li pl-0.5 text-sm text-an-foreground/80" {...props}>
      {children}
    </li>
  ),
  strong: ({ children, ...props }) => (
    <strong className="font-medium text-an-foreground" {...props}>
      {children}
    </strong>
  ),
  a: ({ href, children, ...props }) => {
    if (!href || !isSafeMarkdownHref(href)) return <span>{children}</span>
    const trimmed = href.trim()
    const isExternal =
      trimmed.startsWith("http:") ||
      trimmed.startsWith("https:") ||
      trimmed.startsWith("mailto:")
    return (
      <a
        {...props}
        href={trimmed}
        target={isExternal ? "_blank" : undefined}
        rel={isExternal ? "noopener noreferrer" : undefined}
        className="an-md-link text-an-primary-color underline-offset-2 hover:underline"
      >
        {children}
      </a>
    )
  },
  blockquote: ({ children, ...props }) => (
    <blockquote
      className="an-md-blockquote mb-2 border-l-2 border-an-border-color pl-3 text-sm text-an-foreground/70 italic"
      {...props}
    >
      {children}
    </blockquote>
  ),
  hr: ({ ...props }) => (
    <hr className="an-md-hr my-4 border-an-border-color" {...props} />
  ),
  table: ({ children, ...props }) => (
    <div className="my-3 overflow-x-auto rounded-an-tool-border-radius border border-an-border-color">
      <table
        className="an-md-table w-full text-sm [&>thead]:bg-an-tool-background [&>thead>tr>th]:bg-an-tool-background"
        {...props}
      >
        {children}
      </table>
    </div>
  ),
  th: ({ children, ...props }) => (
    <th
      className="bg-an-background-secondary px-3 py-2 text-left font-medium"
      {...props}
    >
      {children}
    </th>
  ),
  td: ({ children, ...props }) => (
    <td
      className="border-t border-an-border-color px-3 py-2 text-an-foreground/80"
      {...props}
    >
      {children}
    </td>
  ),
}

export const Markdown = memo(function MarkdownComponent({
  content,
  className,
}: MarkdownProps) {
  const safeContent = fixNumberedListBreaks(content)

  return (
    <div
      className={cn(
        "an-markdown",
        "overflow-hidden wrap-break-word",
        "[&_li>p]:mb-0 [&_li>p]:inline",
        className
      )}
    >
      <Streamdown
        components={MARKDOWN_COMPONENTS}
        plugins={MARKDOWN_PLUGINS}
        remarkPlugins={MARKDOWN_REMARK_PLUGINS}
      >
        {safeContent}
      </Streamdown>
    </div>
  )
})
