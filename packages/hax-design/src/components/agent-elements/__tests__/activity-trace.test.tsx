import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { ActivityTrace, ApprovalItem } from "../activity-trace"

describe("ApprovalItem", () => {
  it("shows the write contents while approval is pending", () => {
    const html = renderToStaticMarkup(
      <ApprovalItem
        part={{
          type: "tool-Write",
          toolCallId: "call-1",
          state: "approval-requested",
          input: { path: "scratch/note.txt", content: "hello from the model" },
        }}
      />
    )
    expect(html).toContain("scratch/note.txt")
    expect(html).toContain("hello from the model")
  })

  it("shows an edit replacement before it is approved", () => {
    const html = renderToStaticMarkup(
      <ApprovalItem
        part={{
          type: "tool-Edit",
          toolCallId: "call-2",
          state: "approval-requested",
          input: {
            path: "scratch/note.txt",
            oldText: "alpha",
            newText: "omega",
          },
        }}
      />
    )
    expect(html).toContain("alpha → omega")
  })

  it("shows remote MCP tool name and JSON arguments while approval is pending", () => {
    const html = renderToStaticMarkup(
      <ApprovalItem
        part={{
          type: "tool-mcp_docs_create_abc1234567",
          toolCallId: "call-mcp-1",
          state: "approval-requested",
          input: { title: "Security note" },
        }}
      />
    )
    expect(html).toContain("mcp_docs_create_abc1234567")
    expect(html).toContain("Security note")
  })
})

describe("ActivityTrace", () => {
  it("shows a settled read path on a tool row", () => {
    const html = renderToStaticMarkup(
      <ActivityTrace
        parts={[
          {
            type: "tool-Read",
            toolCallId: "read-1",
            state: "output-available",
            input: { path: "README.md" },
            output: "# Agent Workspace",
          },
        ]}
        ToolRendererComponent={() => null}
      />
    )
    expect(html).toContain("Read README.md")
    expect(html).toContain('aria-expanded="false"')
  })
})
