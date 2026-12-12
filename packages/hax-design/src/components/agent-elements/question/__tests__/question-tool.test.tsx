import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { QuestionTool } from "../question-tool"

describe("QuestionTool", () => {
  it("shows the option label for a settled answer and retires the prompt", () => {
    const html = renderToStaticMarkup(
      <QuestionTool
        part={{
          type: "tool-Question",
          toolCallId: "q1",
          state: "output-available" as const,
          input: {
            questions: [
              {
                id: "plan_scope",
                prompt: "Should the plan cover the chat UI or the API?",
                options: [
                  {
                    value: "chat_ui",
                    label: "Chat UI",
                    description: "Plan focuses on the chat user interface.",
                  },
                  { value: "api", label: "API" },
                ],
              },
            ],
          },
          output: JSON.stringify({
            kind: "single",
            questionId: "plan_scope",
            selectedIds: ["chat_ui"],
          }),
        }}
      />
    )
    expect(html).toContain("Chat UI")
    expect(html).not.toContain("chat_ui")
    expect(html).not.toContain("Skip")
    expect(html).not.toContain("Continue")
  })
})
