import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { ApprovalItem } from "../activity-trace"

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
})
