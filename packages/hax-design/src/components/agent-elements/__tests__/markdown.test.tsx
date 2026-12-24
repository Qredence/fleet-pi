import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { CODE_FENCE_LANGS, Markdown, codePlugin } from "../markdown"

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

  it("normalizes unknown code fence languages to text and keeps inline code", () => {
    const html = renderToStaticMarkup(
      <Markdown
        content={`Use \`const x = 1\` inline.

\`\`\`unknownlang
plain text
\`\`\``}
      />
    )

    expect(html).toContain('data-streamdown="inline-code"')
    expect(html).toContain('data-language="text"')
    expect(html).not.toContain('data-language="unknownlang"')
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
    expect(html).toContain("First item")
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).toContain("an-md-table")
  })

  it("supports expanded developer code fence languages and exports shared codePlugin", () => {
    expect(codePlugin).toBeDefined()
    for (const lang of [
      "python",
      "py",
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
      "env",
    ]) {
      expect(CODE_FENCE_LANGS.has(lang)).toBe(true)
    }

    const html = renderToStaticMarkup(
      <Markdown
        content={`\`\`\`python
def greet():
    return "hi"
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
    expect(html).toContain('data-language="rust"')
    expect(html).toContain('data-language="sql"')
  })
})
