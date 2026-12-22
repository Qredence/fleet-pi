import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { McpTool } from "../tools/mcp-tool"

describe("McpTool", () => {
  it("shows a failed title and error icon while keeping output expandable", () => {
    const html = renderToStaticMarkup(
      <McpTool
        mcpInfo={{
          serverName: "postgres",
          toolName: "query",
          displayName: "Query",
          category: "other",
        }}
        part={{
          type: "tool-mcp__postgres__query",
          toolCallId: "mcp-err-1",
          state: "output-error",
          input: { query: "SELECT 1" },
          output: "connection refused",
        }}
      />
    )

    expect(html).toContain("Query failed")
    expect(html).not.toContain("Queried")
    expect(html).toContain("text-destructive")
    expect(html).toContain('aria-expanded="false"')
  })
})
