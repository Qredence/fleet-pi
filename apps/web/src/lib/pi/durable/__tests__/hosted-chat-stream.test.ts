import { describe, expect, it, vi } from "vitest"

import { createEmptyPlanState } from "../../plan-state"
import {
  hostedChatStream,
  reconcileCommittedPlanState,
} from "../hosted-chat-stream"

import type { PlanModeState } from "../../plan-state"
import type {
  Conversation,
  ConversationView,
  EntryRecord,
} from "@earendil-works/pi-durable"
import type { ChatStreamEvent } from "@workspace/pi-protocol/chat-protocol"
import type { PiSession } from "agents/harness/pi"

function entry(
  id: number,
  role: "user" | "assistant",
  content: unknown
): EntryRecord {
  return {
    id,
    conversationId: 1,
    kind: role === "user" ? "pi.user" : "pi.assistant",
    model: [{ role, content, timestamp: id * 1000 }],
  } as unknown as EntryRecord
}

function createFakeStreamTarget(
  initialEntries: Array<EntryRecord>,
  views?: Array<ConversationView>
) {
  const firstView: ConversationView =
    views?.[0] ??
    ({
      conversation: { id: 1 },
      entries: initialEntries,
      docs: {},
    } as unknown as ConversationView)
  const watch = {
    value: firstView,
    start(
      callback: (call: {
        kind: "value"
        value: ConversationView
      }) => Promise<void>
    ) {
      if (!views || views.length <= 1) return
      void (async () => {
        for (const view of views.slice(1)) {
          await callback({ kind: "value", value: view })
        }
      })()
    },
    stop: vi.fn(() => Promise.resolve()),
    closed: new Promise<never>(() => undefined),
  }
  const session = {
    id: "7",
    watch: vi.fn(() => Promise.resolve(watch)),
  } as unknown as PiSession
  const conversation = {
    entries: vi.fn(() => Promise.resolve({ items: [], next: undefined })),
  } as unknown as Conversation
  return { session, conversation }
}

async function readEvents(response: Response) {
  const body = await response.text()
  return body
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ChatStreamEvent)
}

describe("hostedChatStream plan state handling", () => {
  it("scans all assistant messages after assistantId during execution, skipping empty ones", async () => {
    const entries = [
      entry(1, "user", "Plan two steps"),
      entry(2, "assistant", "Plan:\n1. First step\n2. Second step"),
      entry(3, "user", "Execute"),
      entry(4, "assistant", "Step one complete [DONE:1]"),
      entry(5, "assistant", [
        {
          type: "toolCall",
          id: "t1",
          name: "read",
          arguments: { path: "a.md" },
        },
      ]),
      entry(6, "assistant", "Step two complete [DONE:2]"),
      entry(7, "assistant", "All work summarized with no marker."),
    ]
    const { session, conversation } = createFakeStreamTarget(entries)
    const onChange = vi.fn(() => Promise.resolve())
    const planState: PlanModeState = {
      enabled: false,
      executing: true,
      todos: [
        { step: 1, text: "First step", completed: false },
        { step: 2, text: "Second step", completed: false },
      ],
      pendingDecision: false,
    }

    const snapshots = await readEvents(
      await hostedChatStream(
        session,
        conversation,
        new AbortController().signal,
        [],
        { state: planState, assistantId: "assistant-2", onChange }
      )
    )

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(
      {
        enabled: false,
        executing: false,
        todos: [
          { step: 1, text: "First step", completed: true },
          { step: 2, text: "Second step", completed: true },
        ],
        pendingDecision: false,
      },
      "assistant-7"
    )
    expect(snapshots.at(-1)).toMatchObject({
      type: "snapshot",
      isRunning: false,
      planLabel: null,
    })
  })

  it("scans from index 0 when executing and assistantId is not in latestMessages", async () => {
    const entries = [
      entry(10, "assistant", "Done one [DONE:1]"),
      entry(11, "assistant", "Summary without marker"),
    ]
    const { session, conversation } = createFakeStreamTarget(entries)
    const onChange = vi.fn(() => Promise.resolve())
    const planState: PlanModeState = {
      enabled: false,
      executing: true,
      todos: [
        { step: 1, text: "First step", completed: false },
        { step: 2, text: "Second step", completed: false },
      ],
      pendingDecision: false,
    }

    await readEvents(
      await hostedChatStream(
        session,
        conversation,
        new AbortController().signal,
        [],
        { state: planState, assistantId: "assistant-missing", onChange }
      )
    )

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(
      {
        enabled: false,
        executing: true,
        todos: [
          { step: 1, text: "First step", completed: true },
          { step: 2, text: "Second step", completed: false },
        ],
        pendingDecision: false,
      },
      "assistant-11"
    )
  })

  it("keeps assistantId in memory even when onChange returns early for an already-recorded plan", async () => {
    const planEntries = [
      entry(1, "user", "Plan"),
      entry(2, "assistant", "Plan:\n1. First step"),
    ]
    const { session, conversation } = createFakeStreamTarget(planEntries, [
      {
        entries: planEntries,
        docs: { "pi.live": { run: undefined } },
      } as unknown as ConversationView,
    ])
    // Even if onChange does not write (because storage already holds assistant-2),
    // the second idle snapshot in the same stream must not call onChange again.
    const onChange = vi.fn<
      (state: PlanModeState, assistantId: string) => Promise<void>
    >(() => Promise.resolve())
    const plan = {
      state: { ...createEmptyPlanState(), enabled: true },
      assistantId: undefined as string | undefined,
      onChange,
    }

    await readEvents(
      await hostedChatStream(
        session,
        conversation,
        new AbortController().signal,
        [],
        plan
      )
    )
    expect(plan.assistantId).toBe("assistant-2")
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0]?.[1]).toBe("assistant-2")

    await readEvents(
      await hostedChatStream(
        session,
        conversation,
        new AbortController().signal,
        [],
        plan
      )
    )
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it("does not mutate plan state while a run is active or a draft is present", async () => {
    const planEntries = [
      entry(1, "user", "Plan"),
      entry(2, "assistant", "Plan:\n1. First step"),
    ]
    const watch = {
      value: {
        entries: planEntries,
        docs: { "pi.live": { run: { id: 1 } } },
      } as unknown as ConversationView,
      start(
        callback: (call: {
          kind: "value"
          value: ConversationView
        }) => Promise<void>
      ) {
        void callback({
          kind: "value",
          value: {
            entries: planEntries,
            docs: {
              "pi.live": {
                run: { id: 1 },
                generation: {
                  message: {
                    role: "assistant",
                    content: [{ type: "text", text: "Plan:\n1. Draft step" }],
                  },
                },
              },
            },
          } as unknown as ConversationView,
        }).then(() =>
          callback({
            kind: "value",
            value: {
              entries: planEntries,
              docs: {},
            } as unknown as ConversationView,
          })
        )
      },
      stop: vi.fn(() => Promise.resolve()),
      closed: new Promise<never>(() => undefined),
    }
    const session = {
      id: "7",
      watch: vi.fn(() => Promise.resolve(watch)),
    } as unknown as PiSession
    const conversation = {
      entries: vi.fn(() => Promise.resolve({ items: [], next: undefined })),
    } as unknown as Conversation
    const onChange = vi.fn<
      (state: PlanModeState, assistantId: string) => Promise<void>
    >(() => Promise.resolve())

    await readEvents(
      await hostedChatStream(
        session,
        conversation,
        new AbortController().signal,
        [],
        {
          state: { ...createEmptyPlanState(), enabled: true },
          assistantId: undefined,
          onChange,
        }
      )
    )
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0]?.[1]).toBe("assistant-2")
    expect(onChange.mock.calls[0]?.[0]).toMatchObject({
      pendingDecision: true,
      pendingDecisionToolCallId: "plan-mode-decision-7-assistant-2",
      todos: [{ step: 1, text: "First step", completed: false }],
    })

    // Also guard against a snapshot that carries a draft without live.run.
    const draftOnly = createFakeStreamTarget(planEntries, [
      {
        entries: planEntries,
        docs: {
          "pi.live": {
            generation: {
              message: {
                role: "assistant",
                content: [{ type: "text", text: "Plan:\n1. Draft step" }],
              },
            },
          },
        },
      } as unknown as ConversationView,
    ])
    const draftOnChange = vi.fn<
      (state: PlanModeState, assistantId: string) => Promise<void>
    >(() => Promise.resolve())
    await readEvents(
      await hostedChatStream(
        draftOnly.session,
        draftOnly.conversation,
        new AbortController().signal,
        [],
        {
          state: { ...createEmptyPlanState(), enabled: true },
          assistantId: undefined,
          onChange: draftOnChange,
        }
      )
    )
    expect(draftOnChange).not.toHaveBeenCalled()
  })

  it("does not regress plan state to an older or unknown assistantId in plan mode", () => {
    const messages = [
      {
        id: "assistant-2",
        role: "assistant" as const,
        parts: [{ type: "text" as const, text: "Plan:\n1. Older plan" }],
      },
      {
        id: "assistant-3",
        role: "assistant" as const,
        parts: [{ type: "text" as const, text: "Plan:\n1. Latest plan" }],
      },
    ]
    const state: PlanModeState = {
      enabled: true,
      executing: false,
      pendingDecision: true,
      todos: [{ step: 1, text: "Stored plan", completed: false }],
    }

    expect(
      reconcileCommittedPlanState(messages, "7", state, "assistant-next")
    ).toEqual({ changed: false, state, assistantId: "assistant-next" })
    expect(
      reconcileCommittedPlanState(messages, "7", state, "assistant-3")
    ).toEqual({ changed: false, state, assistantId: "assistant-3" })
    expect(
      reconcileCommittedPlanState(messages, "7", state, "assistant-2")
    ).toMatchObject({
      changed: true,
      assistantId: "assistant-3",
      state: { todos: [{ step: 1, text: "Latest plan", completed: false }] },
    })
  })

  it("applies the canonical persisted state returned by onChange before emitting the snapshot", async () => {
    const planEntries = [
      entry(1, "user", "Plan"),
      entry(2, "assistant", "Plan:\n1. First step"),
    ]
    const canonicalState: PlanModeState = {
      enabled: true,
      executing: false,
      pendingDecision: false,
      todos: [{ step: 1, text: "First step", completed: false }],
    }
    const onChange = vi.fn<
      (state: PlanModeState, assistantId: string) => Promise<PlanModeState>
    >(() => Promise.resolve(canonicalState))
    const plan = {
      state: { ...createEmptyPlanState(), enabled: true },
      assistantId: undefined as string | undefined,
      onChange,
    }
    const first = createFakeStreamTarget(planEntries, [
      {
        entries: planEntries,
        docs: { "pi.live": { run: undefined } },
      } as unknown as ConversationView,
    ])

    const snapshots = await readEvents(
      await hostedChatStream(
        first.session,
        first.conversation,
        new AbortController().signal,
        [],
        plan
      )
    )

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(plan.assistantId).toBe("assistant-2")
    expect(plan.state).toEqual(canonicalState)
    expect(snapshots.at(-1)).toMatchObject({
      type: "snapshot",
      isRunning: false,
      planLabel: "Plan mode",
    })
    const emittedPlan = snapshots
      .flatMap((event) => (event.type === "snapshot" ? event.messages : []))
      .flatMap((message) => message.parts)
      .find((part) => part.type === "tool-PlanWrite")
    expect(emittedPlan).toMatchObject({
      input: { pendingDecision: false },
    })

    const second = createFakeStreamTarget(planEntries, [
      {
        entries: planEntries,
        docs: { "pi.live": { run: undefined } },
      } as unknown as ConversationView,
    ])
    await readEvents(
      await hostedChatStream(
        second.session,
        second.conversation,
        new AbortController().signal,
        [],
        plan
      )
    )
    expect(onChange).toHaveBeenCalledTimes(1)
  })
})

describe("hostedChatStream incremental message updates", () => {
  it("skips stringifying immutable historical messages across streaming deltas and applies trailing tool results incrementally", async () => {
    const history = [
      entry(1, "user", "Historical question 1"),
      entry(2, "assistant", "Historical answer 1"),
      entry(3, "user", "Historical question 2"),
      entry(4, "assistant", "Historical answer 2"),
      entry(5, "user", "Run tool now"),
    ]
    const toolCallEntry = entry(6, "assistant", [
      {
        type: "toolCall",
        id: "call-1",
        name: "read",
        arguments: { path: "notes.md" },
      },
    ])
    const toolResultEntry = {
      id: 7,
      conversationId: 1,
      kind: "pi.tool-result",
      model: [
        {
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "read",
          content: [{ type: "text", text: "file body" }],
          isError: false,
          timestamp: 7000,
        },
      ],
    } as unknown as EntryRecord

    const views: Array<ConversationView> = [
      {
        entries: history,
        docs: { "pi.live": { run: { id: 1 } } },
      } as unknown as ConversationView,
      {
        entries: history,
        docs: {
          "pi.live": {
            run: { id: 1 },
            generation: {
              message: {
                role: "assistant",
                content: [{ type: "text", text: "Streaming delta 1" }],
              },
            },
          },
        },
      } as unknown as ConversationView,
      {
        entries: history,
        docs: {
          "pi.live": {
            run: { id: 1 },
            generation: {
              message: {
                role: "assistant",
                content: [{ type: "text", text: "Streaming delta 2" }],
              },
            },
          },
        },
      } as unknown as ConversationView,
      {
        entries: [...history, toolCallEntry],
        docs: { "pi.live": { run: { id: 1 } } },
      } as unknown as ConversationView,
      {
        entries: [...history, toolCallEntry, toolResultEntry],
        docs: {},
      } as unknown as ConversationView,
    ]
    const { session, conversation } = createFakeStreamTarget(history, views)
    const stringifySpy = vi.spyOn(JSON, "stringify")
    const onComplete = vi.fn()
    try {
      const snapshots = await readEvents(
        await hostedChatStream(
          session,
          conversation,
          new AbortController().signal,
          [],
          undefined,
          onComplete
        )
      )

      // Initial replace emits all 5 historical messages.
      expect(snapshots[0]).toMatchObject({
        type: "snapshot",
        replace: true,
      })
      if (snapshots[0]?.type === "snapshot") {
        expect(snapshots[0].messages).toHaveLength(5)
      }

      // Streaming delta ticks emit empty `messages` and only the draft.
      if (snapshots[1]?.type === "snapshot") {
        expect(snapshots[1].messages).toEqual([])
        expect(snapshots[1].draft?.parts).toEqual([
          { type: "text", text: "Streaming delta 1" },
        ])
      }
      if (snapshots[2]?.type === "snapshot") {
        expect(snapshots[2].messages).toEqual([])
      }

      // Tool result updates only assistant-6 without re-emitting historical messages 1..5.
      const finalSnapshot = snapshots.at(-1)
      expect(finalSnapshot).toMatchObject({
        type: "snapshot",
        isRunning: false,
      })
      if (finalSnapshot?.type === "snapshot") {
        expect(finalSnapshot.messages.map((m) => m.id)).toEqual(["assistant-6"])
        expect(finalSnapshot.messages[0]?.parts[0]).toMatchObject({
          type: "tool-Read",
          toolCallId: "call-1",
          state: "output-available",
          output: "file body",
        })
      }

      // Historical message 1 should only have been passed directly to JSON.stringify once
      // (on the initial replace snapshot), never again on streaming delta ticks.
      const directHistoricalStringifies = stringifySpy.mock.calls.filter(
        ([arg]) =>
          Boolean(arg) &&
          typeof arg === "object" &&
          "id" in (arg as Record<string, unknown>) &&
          (arg as { id?: unknown }).id === "user-1"
      )
      expect(directHistoricalStringifies).toHaveLength(1)
      expect(onComplete).toHaveBeenCalledTimes(1)
      expect(onComplete.mock.calls[0]?.[0]).toHaveLength(7)
    } finally {
      stringifySpy.mockRestore()
    }
  })
})
