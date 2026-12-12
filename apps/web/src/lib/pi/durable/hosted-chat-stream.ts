import {
  BACKGROUND_CONTEXT,
  withAbortSignal,
} from "@earendil-works/chord/context"

import {
  createPlanEvent,
  createPlanToolPart,
  updatePlanExecutionProgress,
  updatePlanStateFromAssistantText,
} from "../plan-state"

import { applyLiveToolSlots, messagesFromEntries } from "./durable-events"
import { durableSessionId } from "./durable-session"

import type { PlanModeState } from "../plan-state"
import type { Context } from "@earendil-works/chord/context"
import type {
  Conversation,
  ConversationView,
  Cursor,
  EntryId,
  EntryRecord,
  InboxState,
  LiveState,
} from "@earendil-works/pi-durable"
import type {
  ChatStreamEvent,
  ChatUsageSnapshot,
} from "@workspace/pi-protocol/chat-protocol"
import type { ChatMessage } from "@workspace/pi-protocol/chat-types"
import type { PiSession } from "agents/harness/pi"

export async function readHostedEntries(
  conversation: Conversation,
  bounds: { minEntryId?: EntryId; maxEntryId?: EntryId } = {},
  context: Context = BACKGROUND_CONTEXT
) {
  const entries: Array<EntryRecord> = []
  let cursor: Cursor | undefined
  do {
    const page = await conversation.entries(
      { order: "ascending", ...bounds },
      100,
      cursor,
      context
    )
    for (const entry of page.items) entries.push(entry)
    cursor = page.next
  } while (cursor)
  return entries
}

type UsageBucket = Record<
  string,
  {
    input?: number
    output?: number
    totalTokens?: number
    cost?: { total?: number }
  }
>

export function usageFromLedger(
  ledger: { models?: UsageBucket; tools?: UsageBucket } | undefined
): ChatUsageSnapshot | undefined {
  if (!ledger) return undefined
  const totals = { input: 0, output: 0, totalTokens: 0, cost: 0 }
  let seen = false
  for (const bucket of [ledger.models, ledger.tools]) {
    if (!bucket) continue
    for (const usage of Object.values(bucket)) {
      seen = true
      totals.input += usage.input ?? 0
      totals.output += usage.output ?? 0
      totals.totalTokens += usage.totalTokens ?? 0
      totals.cost += usage.cost?.total ?? 0
    }
  }
  if (!seen) return undefined
  return totals.cost > 0 ? totals : { ...totals, cost: undefined }
}

function assistantText(
  messages: ReadonlyArray<{
    role: string
    parts: ReadonlyArray<{ type?: string; text?: unknown }>
  }>
) {
  let last: (typeof messages)[number] | undefined
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.role === "assistant") {
      last = message
      break
    }
  }
  if (!last) return ""
  return last.parts
    .flatMap((part) =>
      part.type === "text" && typeof part.text === "string" ? [part.text] : []
    )
    .join("\n\n")
}

function messageWithPlanCard(message: ChatMessage, state: PlanModeState) {
  const part =
    state.todos.length > 0 ? createPlanToolPart(message.id, state) : undefined
  const parts = message.parts.filter((item) => item.type !== "tool-PlanWrite")
  if (part) parts.push(part)
  return { ...message, parts }
}

/** Puts the current plan card on the live draft, or the latest assistant message. */
function applyPlanCard(
  messages: Array<ChatMessage>,
  draft: ChatMessage | undefined,
  state: PlanModeState | undefined
) {
  if (!state) return { messages, draft }
  if (draft) {
    return { messages, draft: messageWithPlanCard(draft, state) }
  }
  let index = -1
  for (let cursor = messages.length - 1; cursor >= 0; cursor -= 1) {
    const message = messages[cursor]
    if (message.role === "assistant") {
      index = cursor
      break
    }
  }
  if (index < 0) return { messages, draft }
  return {
    messages: messages.map((item, itemIndex) =>
      itemIndex === index ? messageWithPlanCard(item, state) : item
    ),
    draft,
  }
}

export async function hostedChatStream(
  session: PiSession,
  conversation: Conversation,
  signal: AbortSignal,
  diagnostics: ReadonlyArray<string>,
  plan?: {
    state: PlanModeState
    onChange: (state: PlanModeState) => void
  }
) {
  const context = withAbortSignal(signal, BACKGROUND_CONTEXT)
  const watch = await session.watch(undefined, context)
  const { readable, writable } = new TransformStream<Uint8Array>()
  const writer = writable.getWriter()
  const encoder = new TextEncoder()
  let lastEntry: EntryId | undefined
  let entries: Array<EntryRecord> = []
  const sentMessages = new Map<string, string>()
  let sentSlots = ""
  let latestMessages: ReturnType<typeof messagesFromEntries> = []
  let lastEvent: string | undefined
  let finished = false

  const finish = async () => {
    if (finished) return
    finished = true
    await watch.stop()
    await writer.close().catch(() => undefined)
  }

  const publish = async (view: ConversationView) => {
    const replace = lastEvent === undefined
    const through = view.entries.at(-1)?.id
    if (replace || through !== lastEntry) {
      // A watch may fold updates while a client is slow. Page the gap before
      // applying the current window so the client never loses an entry.
      if (
        view.before !== undefined &&
        (lastEntry === undefined || view.before > lastEntry)
      ) {
        const gap = await readHostedEntries(
          conversation,
          {
            minEntryId: lastEntry,
            maxEntryId: view.before,
          },
          context
        )
        entries = entries.concat(gap.filter((entry) => entry.id !== lastEntry))
      }
      entries = entries.concat(
        view.entries.filter(
          (entry) => lastEntry === undefined || entry.id > lastEntry
        )
      )
      lastEntry = through ?? lastEntry
    }

    const live = view.docs["pi.live"] as LiveState | undefined
    const inbox = view.docs["pi.inbox"] as InboxState | undefined
    const steering: Array<string> = []
    const followUp: Array<string> = []
    for (const item of inbox?.items ?? []) {
      if (item.mode === "write" || typeof item.content !== "string") continue
      const queue = item.mode === "steer" ? steering : followUp
      queue.push(item.content)
    }

    const slots = [...(live?.tools ?? []), ...(live?.nestedTools ?? [])].map(
      (slot) => ({
        callId: slot.callId,
        name: slot.name,
        status: slot.status,
        output: slot.output,
        arguments: "arguments" in slot ? slot.arguments : undefined,
      })
    )
    const slotKey = JSON.stringify(slots)
    if (replace || entries.length !== sentEntryCount || slotKey !== sentSlots) {
      latestMessages = applyLiveToolSlots(messagesFromEntries(entries), slots)
      sentEntryCount = entries.length
      sentSlots = slotKey
    }
    const partial = live?.generation?.message
    let draft = partial
      ? messagesFromEntries([{ id: "hosted-draft", model: [partial] }], {
          thinkingState: "input-streaming",
        })[0]
      : undefined
    if (plan) {
      const text = assistantText(
        draft ? [...latestMessages, draft] : latestMessages
      )
      const fromPlan = plan.state.enabled
        ? updatePlanStateFromAssistantText(plan.state, text)
        : updatePlanExecutionProgress(plan.state, text)
      if (fromPlan.changed) {
        plan.state = fromPlan.state
        plan.onChange(fromPlan.state)
      }
    }
    const displayed = applyPlanCard(latestMessages, draft, plan?.state)
    latestMessages = displayed.messages
    draft = displayed.draft
    const messages = latestMessages.filter((message) => {
      const encoded = JSON.stringify(message)
      if (sentMessages.get(message.id) === encoded) return false
      sentMessages.set(message.id, encoded)
      return true
    })
    const usage = usageFromLedger(
      view.docs["pi.usage"]
    )
    const failure = live?.runFailure
    const activityLabel = live?.generation?.retry
      ? "Retrying model request"
      : live?.compactions?.length
        ? "Compacting session"
        : failure?.reason === "aborted"
          ? "Stopped"
          : diagnostics.join(" · ") || undefined
    const event: ChatStreamEvent = {
      type: "snapshot",
      sessionId: durableSessionId(session.id),
      replace,
      messages,
      draft,
      isRunning: Boolean(live?.run),
      steering,
      followUp,
      activityLabel,
      planLabel: plan ? (createPlanEvent(plan.state).message ?? null) : null,
      usage: usage ?? null,
      failure:
        failure && !live.run && failure.reason !== "aborted"
          ? failure.reason === "no_model"
            ? "The selected model is unavailable. Choose a model in Settings."
            : "The hosted turn ended before the model finished."
          : undefined,
    }
    const encoded = JSON.stringify(event)
    if (encoded !== lastEvent) {
      lastEvent = encoded
      await writer.write(encoder.encode(encoded + "\n"))
    }
    if (!event.isRunning) await finish()
  }
  let sentEntryCount = 0

  const observe = async () => {
    try {
      await publish(watch.value)
      if (finished) return
      watch.start(async (call) => {
        if (call.kind === "value") await publish(call.value)
      })
      const terminal = await watch.closed
      if (
        terminal.kind === "listener_error" ||
        terminal.kind === "failed" ||
        terminal.kind === "ended"
      ) {
        await writer
          .abort(new Error("Hosted chat stream disconnected."))
          .catch(() => undefined)
      }
    } catch (error) {
      await writer.abort(error).catch(() => undefined)
    } finally {
      await finish()
    }
  }
  void observe()
  void writer.closed.catch(() => watch.stop())

  return new Response(readable, {
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  })
}
