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

  it("reads the stored questionnaire result shape after reload", () => {
    const html = renderToStaticMarkup(
      <QuestionTool
        part={{
          type: "tool-Question",
          toolCallId: "q2",
          state: "output-available" as const,
          input: {
            questions: [
              {
                id: "plan_scope",
                prompt: "Should the plan cover the chat UI or the API?",
                options: [
                  { value: "chat_ui", label: "Chat UI" },
                  { value: "api", label: "API" },
                ],
              },
            ],
          },
          output: {
            content: "User answered: Chat UI",
            details: {
              questions: [{ id: "plan_scope" }],
              answers: [
                { id: "plan_scope", value: "chat_ui", label: "Chat UI" },
              ],
              cancelled: false,
            },
          },
        }}
      />
    )
    expect(html).toContain("Chat UI")
    expect(html).not.toContain(">Answered<")
  })

  it("shows Skipped for a cancelled stored result", () => {
    const html = renderToStaticMarkup(
      <QuestionTool
        part={{
          type: "tool-Question",
          toolCallId: "q3",
          state: "output-available" as const,
          input: {
            questions: [
              {
                id: "plan_scope",
                prompt: "Should the plan cover the chat UI or the API?",
                options: [{ value: "chat_ui", label: "Chat UI" }],
              },
            ],
          },
          output: {
            content: "User skipped the question.",
            details: { questions: [], answers: [], cancelled: true },
          },
        }}
      />
    )
    expect(html).toContain("Skipped")
  })

  it("resolves repeated option values within the answered question", () => {
    const html = renderToStaticMarkup(
      <QuestionTool
        part={{
          type: "tool-Question",
          toolCallId: "q4",
          state: "output-available" as const,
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
              answers: [
                { id: "backups", value: "yes", label: "Enable backups" },
              ],
              cancelled: false,
            },
          },
        }}
      />
    )
    expect(html).toContain("Enable backups")
    expect(html).not.toContain("Enable logging")
  })

  it("shows a failure summary for output-error without an answer", () => {
    const html = renderToStaticMarkup(
      <QuestionTool
        part={{
          type: "tool-Question",
          toolCallId: "q5",
          state: "output-error" as const,
          input: {
            questions: [
              {
                id: "plan_scope",
                prompt: "Should the plan cover the chat UI or the API?",
                options: [{ value: "chat_ui", label: "Chat UI" }],
              },
            ],
          },
        }}
      />
    )
    expect(html).toContain("Failed")
    expect(html).not.toContain("Answered")
  })
})
