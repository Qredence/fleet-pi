import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { BashTool } from "../bash-tool"
import { EditTool } from "../edit-tool"
import { PlanTool } from "../plan-tool"
import { ToolRowBase } from "../tool-row-base"

describe("BashTool", () => {
  it("renders semantic success badge, copy button, warning-foreground prompt, and expandable preview for long output", () => {
    const longOutput = Array.from(
      { length: 12 },
      (_, index) => `line ${index + 1}`
    ).join("\n")
    const html = renderToStaticMarkup(
      <BashTool
        part={{
          type: "tool-Bash",
          toolCallId: "bash-ok",
          state: "output-available",
          input: { command: "pnpm test" },
          output: { stdout: longOutput, exitCode: 0 },
        }}
      />
    )

    expect(html).toContain('data-status="success"')
    expect(html).toContain("text-success")
    expect(html).toContain('aria-label="Copy command and output"')
    expect(html).toContain("text-warning-foreground")
    expect(html).not.toContain("text-amber-600")
    expect(html).not.toContain("max-h-[80px] overflow-hidden")
    expect(html).toContain("Show all (12 lines)")
  })

  it("renders semantic destructive badge when bash exits non-zero", () => {
    const html = renderToStaticMarkup(
      <BashTool
        part={{
          type: "tool-Bash",
          toolCallId: "bash-fail",
          state: "output-available",
          input: { command: "exit 1" },
          output: { stderr: "boom", exitCode: 1 },
        }}
      />
    )

    expect(html).toContain('data-status="error"')
    expect(html).toContain("text-destructive")
    expect(html).toContain("Failed")
  })
})

describe("PlanTool", () => {
  it("renders Plan.todos checklist items alongside the completed/total summary", () => {
    const html = renderToStaticMarkup(
      <PlanTool
        part={{
          type: "tool-PlanWrite",
          toolCallId: "plan-1",
          state: "output-available",
          input: {
            plan: {
              id: "perf",
              title: "Chat Performance",
              summary: "Split heavy chunks and memoize turns.",
              todos: [
                { step: 1, text: "Lazy load OpenUI", completed: true },
                { step: 2, text: "Lazy load Pierre Diffs", completed: false },
              ],
            },
          },
        }}
      />
    )

    expect(html).toContain("1/2 complete")
    expect(html).toContain('aria-label="Plan steps"')
    expect(html).toContain("Lazy load OpenUI")
    expect(html).toContain("Lazy load Pierre Diffs")
    expect(html).toContain("text-success")
    expect(html).toContain("line-through")
  })
})

describe("EditTool", () => {
  it("lazy-loads MultiFileDiff with a Suspense fallback and exposes focus-visible chevron styling", () => {
    const html = renderToStaticMarkup(
      <EditTool
        isCollapsible
        part={{
          type: "tool-Edit",
          toolCallId: "edit-1",
          state: "output-available",
          input: {
            file_path: "src/app.ts",
            old_string: "const a = 1",
            new_string: "const a = 2",
          },
          output: {
            old_content: "const a = 1",
            content: "const a = 2",
          },
        }}
      />
    )

    expect(html).toContain("Edited")
    expect(html).toContain("app.ts")
    expect(html).toContain("Loading diff…")
    expect(html).toContain("focus-visible:opacity-100")
  })
})

describe("ToolRowBase contrast", () => {
  it("uses full muted foreground token instead of faded /60 for file-name details", () => {
    const staticHtml = renderToStaticMarkup(
      <ToolRowBase
        completeLabel="Read"
        detail="src/app.ts"
        isAnimating={false}
      />
    )
    expect(staticHtml).toContain("text-an-foreground-muted")
    expect(staticHtml).not.toContain("text-an-foreground-muted/60")

    const buttonHtml = renderToStaticMarkup(
      <ToolRowBase
        completeLabel="Read"
        detail="src/app.ts"
        isAnimating={false}
        onDetailClick={() => {}}
      />
    )
    expect(buttonHtml).toContain("text-an-foreground-muted")
    expect(buttonHtml).not.toContain("text-an-foreground-muted/60")
  })
})
