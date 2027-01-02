import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { buildSafeCodeFence } from "../../fleet-pi/pi/workspace-panel"
import { Markdown, codePlugin, isSafeMarkdownHref } from "../markdown"

describe("Markdown", () => {
  it("renders fenced code blocks matching agent-ui.css streamdown selectors", () => {
    const html = renderToStaticMarkup(
      <Markdown
        content={`\`\`\`ts
const answer = 42
console.log(answer)
\`\`\``}
      />
    )

    expect(html).toContain('class="an-markdown ')
    expect(html).toContain('data-streamdown="code-block"')
    expect(html).toContain('data-language="ts"')
    expect(html).toContain('data-streamdown="code-block-header"')
    // agent-ui.css targets `.an-markdown div:has(> [data-streamdown="code-block-actions"])`
    // and `.an-markdown [data-streamdown="code-block-actions"] button > svg`.
    expect(html).toMatch(
      /<div[^>]*><div[^>]*data-streamdown="code-block-actions"[^>]*>/
    )
    expect(html).toMatch(
      /data-streamdown="code-block-actions"[\s\S]*?<button[^>]*><svg/
    )
    expect(html).toContain('data-streamdown="code-block-body"')
    // agent-ui.css targets `.an-markdown pre code > span` for line number reset.
    expect(html).toMatch(/<pre[^>]*><code[^>]*><span[^>]*>/)
  })

  it("normalizes unknown code fence languages to text and keeps inline and bare fences", () => {
    const html = renderToStaticMarkup(
      <Markdown
        content={`Use \`const x = 1\` inline.

\`\`\`unknownlang
plain text
\`\`\`

\`\`\`
bare code
\`\`\``}
      />
    )

    expect(html).toContain('data-streamdown="inline-code"')
    expect(html).toContain('data-language="text"')
    expect(html).not.toContain('data-language="unknownlang"')
    expect(html).toContain('data-language=""')
    expect(html).toContain("bare code")
  })

  it("preserves numbered list fix, tables, and safe external links", () => {
    const html = renderToStaticMarkup(
      <Markdown
        content={`1.

First item

[Docs](https://example.com)

| A | B |
| - | - |
| 1 | 2 |`}
      />
    )

    expect(html).toContain("an-md-ol")
    expect(html).toMatch(/<ol[^>]*>[\s\S]*?<li[^>]*>First item<\/li>/)
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).toContain("an-md-table")
  })

  it("supports upstream Shiki code fence languages and exports shared codePlugin", () => {
    expect(codePlugin).toBeDefined()
    for (const lang of [
      "python",
      "py",
      "typescript",
      "ts",
      "sql",
      "rust",
      "rs",
      "go",
      "css",
      "scss",
      "toml",
      "java",
      "c",
      "cpp",
      "csharp",
      "cs",
      "graphql",
      "dockerfile",
      "xml",
      "php",
      "ruby",
      "swift",
      "kotlin",
      "zig",
      "ini",
      "dotenv",
    ]) {
      expect(
        codePlugin.supportsLanguage(
          lang as Parameters<typeof codePlugin.supportsLanguage>[0]
        )
      ).toBe(true)
    }

    const html = renderToStaticMarkup(
      <Markdown
        content={`\`\`\`python
def greet():
    return "hi"
\`\`\`

\`\`\`typescript
const x: number = 1
\`\`\`

\`\`\`rust
fn main() {}
\`\`\`

\`\`\`sql
SELECT 1;
\`\`\``}
      />
    )

    expect(html).toContain('data-language="python"')
    expect(html).toContain('data-language="typescript"')
    expect(html).toContain('data-language="rust"')
    expect(html).toContain('data-language="sql"')
  })

  it("preserves embedded backticks, nested markdown fences, and buildSafeCodeFence output", () => {
    const embeddedTs = renderToStaticMarkup(
      <Markdown
        content={`\`\`\`ts
const fence = "\`\`\`" + lang
console.log(fence)
\`\`\``}
      />
    )
    expect(embeddedTs).toContain('data-language="ts"')
    expect(embeddedTs).toContain("const fence = &quot;```&quot; + lang")
    expect(embeddedTs).not.toContain("```text")

    const embeddedTsPrefix = renderToStaticMarkup(
      <Markdown content={'```ts\nconst fence = "```" + lang'} />
    )
    expect(embeddedTsPrefix).toContain('data-language="ts"')
    expect(embeddedTsPrefix).toContain("const fence = &quot;```&quot; + lang")
    expect(embeddedTsPrefix).not.toContain("```text")

    const nestedMd = renderToStaticMarkup(
      <Markdown
        content={`\`\`\`\`markdown
\`\`\`ts
const x = 1
\`\`\`
\`\`\`\``}
      />
    )
    expect(nestedMd).toContain('data-language="markdown"')
    expect(nestedMd.match(/data-streamdown="code-block"/g)).toHaveLength(1)
    expect(nestedMd).toContain("```ts")
    expect(nestedMd).toContain("const x = 1")

    const nestedMdMidInner = renderToStaticMarkup(
      <Markdown content={"````markdown\n```ts\nconst x = 1"} />
    )
    expect(nestedMdMidInner).toContain('data-language="markdown"')
    expect(
      nestedMdMidInner.match(/data-streamdown="code-block"/g)
    ).toHaveLength(1)
    expect(nestedMdMidInner).toContain("```ts")

    const nestedMdAfterInnerClose = renderToStaticMarkup(
      <Markdown content={"````markdown\n```ts\nconst x = 1\n```"} />
    )
    expect(nestedMdAfterInnerClose).toContain('data-language="markdown"')
    expect(
      nestedMdAfterInnerClose.match(/data-streamdown="code-block"/g)
    ).toHaveLength(1)
    expect(nestedMdAfterInnerClose).toContain("```ts")

    const safeFenced = buildSafeCodeFence(
      "hello\n```ts\nconst x = 1\n```",
      "markdown"
    )
    const workspacePreview = renderToStaticMarkup(
      <Markdown content={safeFenced} />
    )
    expect(workspacePreview).toContain('data-language="markdown"')
    expect(
      workspacePreview.match(/data-streamdown="code-block"/g)
    ).toHaveLength(1)
    expect(workspacePreview).toContain("```ts")
    expect(workspacePreview).toContain("const x = 1")
  })

  it("applies numbered list fix only to prose outside code fences", () => {
    const numberedCode = renderToStaticMarkup(
      <Markdown content={"```text\n1.\n\nSecond line\n```"} />
    )
    expect(numberedCode).toContain('data-language="text"')
    expect(numberedCode).not.toContain("1. Second line")
    expect(numberedCode).toMatch(/1\.<\/span>[\s\S]*?\n[\s\S]*?Second line/)

    const numberedCodePrefix = renderToStaticMarkup(
      <Markdown content={"```text\n1.\n\nSecond line"} />
    )
    expect(numberedCodePrefix).toContain('data-language="text"')
    expect(numberedCodePrefix).not.toContain("1. Second line")

    const numberedTilde = renderToStaticMarkup(
      <Markdown content={"~~~text\n1.\n\nInside tilde\n~~~"} />
    )
    expect(numberedTilde).toContain('data-language="text"')
    expect(numberedTilde).not.toContain("1. Inside tilde")

    const proseAndCode = renderToStaticMarkup(
      <Markdown
        content={`1.

First item

\`\`\`text
1.

Inside code
\`\`\`

2.

Second item`}
      />
    )
    expect(proseAndCode).toMatch(/<ol[^>]*>[\s\S]*?<li[^>]*>First item<\/li>/)
    expect(proseAndCode).toMatch(/<ol[^>]*>[\s\S]*?<li[^>]*>Second item<\/li>/)
    expect(proseAndCode).not.toContain("1. Inside code")

    const proseBeforeFence = renderToStaticMarkup(
      <Markdown content={"1.\n\n```ts\nconst x = 1\n```"} />
    )
    expect(proseBeforeFence).toContain('data-language="ts"')
    expect(proseBeforeFence).toContain("const x = 1")

    const indentedNotFence = renderToStaticMarkup(
      <Markdown content={"    ```ts\n\n1.\n\nAfter indented"} />
    )
    expect(indentedNotFence).toMatch(
      /<ol[^>]*>[\s\S]*?<li[^>]*>After indented<\/li>/
    )
  })

  it("keeps safe link protocol filtering and HTML sanitization intact", () => {
    expect(isSafeMarkdownHref("https://example.com")).toBe(true)
    expect(isSafeMarkdownHref("mailto:dev@example.com")).toBe(true)
    expect(isSafeMarkdownHref("/docs")).toBe(true)
    expect(isSafeMarkdownHref("//evil.example")).toBe(false)
    expect(isSafeMarkdownHref("javascript:alert(1)")).toBe(false)
    expect(isSafeMarkdownHref("vbscript:msgbox(1)")).toBe(false)
    expect(isSafeMarkdownHref("data:text/html,<script>alert(1)</script>")).toBe(
      false
    )
    expect(isSafeMarkdownHref("https://example.com/\nfoo")).toBe(false)

    const html = renderToStaticMarkup(
      <Markdown
        content={`[bad](javascript:alert(1)) [proto](//evil.example) <script>alert(1)</script>`}
      />
    )
    expect(html).not.toContain('href="javascript:')
    expect(html).not.toContain('href="//evil.example')
    expect(html).not.toContain("<script")
    expect(html).toContain("bad [blocked]")
    expect(html).toContain("proto [blocked]")
  })
})
