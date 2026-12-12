import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { QuestionTool } from "../question-tool"

import type { QuestionToolPart } from "../question-tool"

type PartOverrides = Partial<Omit<QuestionToolPart, "type">> & {
  type?: string
}

/** Build a settled tool-Question part with per-test overrides. */
function questionPart(overrides: PartOverrides): QuestionToolPart {
  return {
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
    ...overrides,
  }
}

function renderQuestion(overrides: PartOverrides) {
  return renderToStaticMarkup(<QuestionTool part={questionPart(overrides)} />)
}

describe("QuestionTool", () => {
  it("shows the option label for a settled answer and retires the prompt", () => {
    const html = renderQuestion({
      output: JSON.stringify({
        kind: "single",
        questionId: "plan_scope",
        selectedIds: ["chat_ui"],
      }),
    })
    expect(html).toContain("Chat UI")
    expect(html).not.toContain("chat_ui")
    expect(html).not.toContain("Skip")
    expect(html).not.toContain("Continue")
  })

  it("reads the stored questionnaire result shape after reload", () => {
    const html = renderQuestion({
      output: {
        content: "User answered: Chat UI",
        details: {
          questions: [{ id: "plan_scope" }],
          answers: [{ id: "plan_scope", value: "chat_ui", label: "Chat UI" }],
          cancelled: false,
        },
      },
    })
    expect(html).toContain("Chat UI")
    expect(html).not.toContain(">Answered<")
  })

  it("shows Skipped for a cancelled stored result", () => {
    const html = renderQuestion({
      output: {
        content: "User skipped the question.",
        details: { questions: [], answers: [], cancelled: true },
      },
    })
    expect(html).toContain("Skipped")
  })

  it("resolves repeated option values within the answered question", () => {
    const html = renderQuestion({
      toolCallId: "q4",
      input: {
        questions: [
          {
            id: "logging",
            prompt: "Enable logging?",
            options: [
              { value: "yes", label: "Enable logging" },
              { value: "no", label: "Disable logging" },
            ],
          },
          {
            id: "backups",
            prompt: "Enable backups?",
            options: [
              { value: "yes", label: "Enable backups" },
              { value: "no", label: "Disable backups" },
            ],
          },
        ],
      },
      output: {
        content: "User answered: Enable backups",
        details: {
          questions: [{ id: "logging" }, { id: "backups" }],
          answers: [{ id: "backups", value: "yes", label: "Enable backups" }],
          cancelled: false,
        },
      },
    })
    expect(html).toContain("Enable backups")
    expect(html).not.toContain("Enable logging")
  })

  it("shows a failure summary for output-error without an answer", () => {
    const html = renderQuestion({
      state: "output-error" as const,
    })
    expect(html).toContain("Failed")
    expect(html).not.toContain("Answered")
  })
})
