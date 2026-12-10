import { describe, expect, it } from "vitest"

import {
  countMessagesFromEntryPages,
  messagesFromEntries,
} from "../durable-events"

describe("durable conversation events", () => {
  it("maps committed assistant text and write results onto chat parts", () => {
    const messages = messagesFromEntries([
      {
        id: 1,
        model: [{ role: "user", content: "write a note" }],
      },
      {
        id: 2,
        model: [
          {
            role: "assistant",
            content: [
              { type: "text", text: "Wrote it." },
              {
                type: "toolCall",
                id: "call-1",
                name: "write",
                arguments: { path: "note.txt", content: "hello" },
              },
            ],
          },
          {
            role: "toolResult",
            toolCallId: "call-1",
            toolName: "write",
            content: [{ type: "text", text: "ok" }],
            isError: false,
          },
        ],
      },
    ])
    expect(messages[1]).toMatchObject({
      role: "assistant",
      parts: [
        { type: "text", text: "Wrote it." },
        {
          type: "tool-Write",
          toolCallId: "call-1",
          state: "output-available",
          output: "ok",
        },
      ],
    })
  })

  it("builds readable messages from committed entries", () => {
    const messages = messagesFromEntries([
      { id: 1, model: [{ role: "user", content: "hello" }] },
      {
        id: 2,
        model: [
          {
            role: "assistant",
            content: [{ type: "text", text: "hi" }],
          },
        ],
      },
    ])
    expect(messages).toEqual([
      { id: "user-1", role: "user", parts: [{ type: "text", text: "hello" }] },
      {
        id: "assistant-2",
        role: "assistant",
        parts: [{ type: "text", text: "hi" }],
      },
    ])
  })

  it("counts messages across entry pages without using that walk for labels", async () => {
    const entries = Array.from({ length: 12 }, (_, index) => ({
      id: index + 1,
      model: [{ role: "user" as const, content: `note ${index}` }],
    }))
    const count = await countMessagesFromEntryPages<number>(async (cursor) => {
      const start = cursor ?? 0
      const items = entries.slice(start, start + 5)
      const next = start + 5
      return { items, next: next < entries.length ? next : undefined }
    })
    expect(count).toBe(12)
  })
})
