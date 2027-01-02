import { describe, expect, it } from "vitest"

import {
  applyLiveToolSlots,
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

  it("keeps thinking, a compaction summary, and a parked approval", () => {
    const messages = applyLiveToolSlots(
      messagesFromEntries([
        {
          id: 3,
          kind: "pi.compaction",
          model: [{ role: "user", content: "Earlier work, summarized." }],
        },
        {
          id: 4,
          model: [
            {
              role: "assistant",
              content: [
                { type: "thinking", thinking: "Check the note." },
                {
                  type: "toolCall",
                  id: "call-2",
                  name: "write",
                  arguments: { path: "scratch/note.txt", content: "hi" },
                },
                {
                  type: "toolCall",
                  id: "call-3",
                  name: "questionnaire",
                  arguments: {
                    questions: [{ id: "q", prompt: "Go?", options: [] }],
                  },
                },
              ],
            },
          ],
        },
      ]),
      [
        {
          callId: "call-2",
          name: "write",
          status: "sleeping",
        },
        {
          callId: "call-3",
          name: "questionnaire",
          status: "sleeping",
        },
      ]
    )
    expect(messages[0]).toMatchObject({
      id: "compaction-3",
      role: "assistant",
      parts: [{ type: "compaction", text: "Earlier work, summarized." }],
    })
    expect(messages[1]?.parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool-Thinking",
          input: { thought: "Check the note." },
        }),
        expect.objectContaining({
          type: "tool-Write",
          toolCallId: "call-2",
          state: "approval-requested",
        }),
        expect.objectContaining({
          type: "tool-Question",
          toolCallId: "call-3",
          state: "input-available",
          input: {
            questions: [{ id: "q", prompt: "Go?", options: [] }],
          },
        }),
      ])
    )
    const approval = messages[1]?.parts.find(
      (part) => part.type === "tool-Write"
    )
    expect(
      approval && "output" in approval ? approval.output : undefined
    ).toBeUndefined()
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

  it("marks sleeping remote MCP tools as approval-requested without premature output", () => {
    const messages = applyLiveToolSlots(
      messagesFromEntries([
        {
          id: 10,
          model: [
            {
              role: "assistant",
              content: [
                {
                  type: "toolCall",
                  id: "call-mcp-1",
                  name: "mcp_docs_find_abc1234567",
                  arguments: { query: "security" },
                },
              ],
            },
          ],
        },
      ]),
      [
        {
          callId: "call-mcp-1",
          name: "mcp_docs_find_abc1234567",
          status: "sleeping",
          output: "should stay hidden",
        },
      ]
    )
    const part = messages[0]?.parts.find(
      (item) => item.type === "tool-mcp_docs_find_abc1234567"
    )
    expect(part).toMatchObject({
      type: "tool-mcp_docs_find_abc1234567",
      toolCallId: "call-mcp-1",
      state: "approval-requested",
    })
    expect(part && "output" in part ? part.output : undefined).toBeUndefined()
  })
})
