import {
  BACKGROUND_CONTEXT,
  withAbortSignal,
} from "@earendil-works/chord/context"

import {
  bindPendingPlanDecisionToolCallId,
  createPlanEvent,
  attachPersistedPlanPart,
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
import type {
  ChatMessage,
  ChatMessagePart,
  ChatToolPart,
} from "@workspace/pi-protocol/chat-types"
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

export async function hostedChatStream(
  session: PiSession,
  conversation: Conversation,
  signal: AbortSignal,
  diagnostics: ReadonlyArray<string>,
  plan?: {
    state: PlanModeState
    assistantId?: string
    onChange: (
      state: PlanModeState,
      assistantId: string
    ) => Promise<PlanModeState | void> | PlanModeState | void
  },
  onComplete?: (entries: ReadonlyArray<EntryRecord>) => void | Promise<void>
) {
  const context = withAbortSignal(signal, BACKGROUND_CONTEXT)
  const watch = await session.watch(undefined, context)
  const { readable, writable } = new TransformStream<Uint8Array>()
  const writer = writable.getWriter()
  const encoder = new TextEncoder()
  let lastEntry: EntryId | undefined
  let entries: Array<EntryRecord> = []
  let processedEntryCount = 0
  let committedMessages: Array<ChatMessage> = []
  const entryMessageStart: Array<number> = []
  const openToolCalls = new Map<
    string,
    { entryIndex: number; messageIndex: number }
  >()
  const sentMessages = new Map<string, string>()
  const dirtyMessageIds = new Set<string>()
  let sentSlots = ""
  let previousSlotTargetIds = new Set<string>()
  let lastPlanAttachedKey = ""
  let lastPlanHostId: string | undefined
  let latestMessages: Array<ChatMessage> = []
  let lastEvent: string | undefined
  let finished = false

  const registerOpenToolCalls = (
    message: ChatMessage,
    entryIndex: number,
    messageIndex: number
  ) => {
    for (const part of message.parts) {
      if (
        isToolPart(part) &&
        part.toolCallId &&
        part.state === "input-available"
      ) {
        openToolCalls.set(part.toolCallId, { entryIndex, messageIndex })
      }
    }
  }

  const syncCommittedMessages = () => {
    if (entries.length <= processedEntryCount) return false
    const newStart = processedEntryCount
    let earliestToolEntryIndex: number | undefined
    let hasToolResult = false

    for (let i = newStart; i < entries.length; i += 1) {
      const model = entries[i]?.model
      if (!Array.isArray(model)) continue
      for (const item of model) {
        if (item.role !== "toolResult") continue
        hasToolResult = true
        const callId =
          typeof item.toolCallId === "string" ? item.toolCallId : undefined
        const open = callId ? openToolCalls.get(callId) : undefined
        if (!open) {
          earliestToolEntryIndex = 0
          break
        }
        if (
          earliestToolEntryIndex === undefined ||
          open.entryIndex < earliestToolEntryIndex
        ) {
          earliestToolEntryIndex = open.entryIndex
        }
      }
      if (earliestToolEntryIndex === 0) break
    }

    if (!hasToolResult) {
      for (let i = newStart; i < entries.length; i += 1) {
        entryMessageStart[i] = committedMessages.length
        const produced = messagesFromEntries([entries[i]])
        for (const msg of produced) {
          const msgIndex = committedMessages.length
          committedMessages.push(msg)
          dirtyMessageIds.add(msg.id)
          registerOpenToolCalls(msg, i, msgIndex)
        }
      }
      processedEntryCount = entries.length
      return true
    }

    const rebuildEntryStart = earliestToolEntryIndex ?? 0
    const rebuildMessageStart =
      rebuildEntryStart === 0 ? 0 : (entryMessageStart[rebuildEntryStart] ?? 0)

    for (const [callId, ref] of openToolCalls) {
      if (ref.entryIndex >= rebuildEntryStart) {
        openToolCalls.delete(callId)
      }
    }

    committedMessages = committedMessages.slice(0, rebuildMessageStart)
    entryMessageStart.length = rebuildEntryStart

    const rebuilt = messagesFromEntries(entries.slice(rebuildEntryStart))
    const entryIndexById = new Map<string, number>()
    for (let i = rebuildEntryStart; i < entries.length; i += 1) {
      entryIndexById.set(String(entries[i].id), i)
    }

    let cursor = 0
    for (let i = rebuildEntryStart; i < entries.length; i += 1) {
      const suffix = `-${String(entries[i].id)}`
      entryMessageStart[i] = rebuildMessageStart + cursor
      while (cursor < rebuilt.length && rebuilt[cursor].id.endsWith(suffix)) {
        cursor += 1
      }
    }

    for (const msg of rebuilt) {
      const msgIndex = committedMessages.length
      committedMessages.push(msg)
      dirtyMessageIds.add(msg.id)
      const dash = msg.id.indexOf("-")
      const entryId = dash >= 0 ? msg.id.slice(dash + 1) : ""
      const entryIndex = entryIndexById.get(entryId) ?? rebuildEntryStart
      registerOpenToolCalls(msg, entryIndex, msgIndex)
    }

    processedEntryCount = entries.length
    return true
  }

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
    const entriesChanged = syncCommittedMessages()
    if (replace || entriesChanged || slotKey !== sentSlots) {
      if (slots.length === 0) {
        latestMessages = committedMessages
        for (const id of previousSlotTargetIds) dirtyMessageIds.add(id)
        previousSlotTargetIds.clear()
      } else {
        const tailStart = findSlotTailStart(committedMessages, slots)
        const updatedTail = applyLiveToolSlots(
          committedMessages.slice(tailStart),
          slots
        )
        latestMessages =
          tailStart === 0
            ? updatedTail
            : committedMessages.slice(0, tailStart).concat(updatedTail)
        for (const id of previousSlotTargetIds) dirtyMessageIds.add(id)
        previousSlotTargetIds = new Set(updatedTail.map((msg) => msg.id))
        for (const id of previousSlotTargetIds) dirtyMessageIds.add(id)
      }
      sentSlots = slotKey
      lastPlanAttachedKey = ""
      if (lastPlanHostId) {
        dirtyMessageIds.add(lastPlanHostId)
      }
    }
    const partial = live?.generation?.message
    let draft = partial
      ? messagesFromEntries([{ id: "hosted-draft", model: [partial] }], {
          thinkingState: "input-streaming",
        })[0]
      : undefined
    // Only committed replies have stable ids. Replaying a snapshot must not reopen an answered plan.
    if (plan && !live?.run && !draft) {
      const reconciled = reconcileCommittedPlanState(
        latestMessages,
        session.id,
        plan.state,
        plan.assistantId
      )
      if (reconciled.changed && reconciled.assistantId) {
        const persisted = await plan.onChange(
          reconciled.state,
          reconciled.assistantId
        )
        plan.state = persisted ?? reconciled.state
        plan.assistantId = reconciled.assistantId
      }
    }
    if (plan?.state.todos.length) {
      if (draft) {
        draft = attachPersistedPlanPart([draft], plan.state)[0]
      } else {
        const nextPlanKey = JSON.stringify(plan.state)
        if (nextPlanKey !== lastPlanAttachedKey) {
          latestMessages = attachPersistedPlanPart(latestMessages, plan.state)
          const host = findLastAssistantMessage(latestMessages)
          if (lastPlanHostId && lastPlanHostId !== host?.id) {
            dirtyMessageIds.add(lastPlanHostId)
          }
          if (host) {
            dirtyMessageIds.add(host.id)
            lastPlanHostId = host.id
          }
          lastPlanAttachedKey = nextPlanKey
        }
      }
    }
    const messages: Array<ChatMessage> = []
    if (replace) {
      for (const message of latestMessages) {
        const encoded = JSON.stringify(message)
        if (sentMessages.get(message.id) === encoded) continue
        sentMessages.set(message.id, encoded)
        messages.push(message)
      }
      dirtyMessageIds.clear()
    } else if (dirtyMessageIds.size > 0) {
      for (const message of latestMessages) {
        if (!dirtyMessageIds.has(message.id)) continue
        const encoded = JSON.stringify(message)
        if (sentMessages.get(message.id) === encoded) continue
        sentMessages.set(message.id, encoded)
        messages.push(message)
      }
      dirtyMessageIds.clear()
    }
    const usage = usageFromLedger(view.docs["pi.usage"])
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
    if (!event.isRunning) {
      if (onComplete) {
        await Promise.resolve(onComplete(entries)).catch(() => undefined)
      }
      await finish()
    }
  }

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

export function reconcileCommittedPlanState(
  messages: ReadonlyArray<ReturnType<typeof messagesFromEntries>[number]>,
  sessionId: string,
  state: PlanModeState,
  assistantId?: string
): {
  changed: boolean
  state: PlanModeState
  assistantId?: string
} {
  if (state.enabled) {
    const lastIndex = messages.length - 1
    if (lastIndex < 0) return { changed: false, state, assistantId }
    const last = messages[lastIndex]
    const previousIndex = assistantId
      ? messages.findIndex((message) => message.id === assistantId)
      : -1
    const isNewerAssistant =
      assistantId === undefined ||
      (previousIndex !== -1 && previousIndex < lastIndex)
    if (last.role === "assistant" && isNewerAssistant) {
      const result = updatePlanStateFromAssistantText(
        state,
        assistantMessageText(last)
      )
      if (result.changed) {
        return {
          changed: true,
          state: bindPendingPlanDecisionToolCallId(
            result.state,
            sessionId + "-" + last.id
          ),
          assistantId: last.id,
        }
      }
    }
    return { changed: false, state, assistantId }
  }
  if (state.executing) {
    const previousIndex = assistantId
      ? messages.findIndex((message) => message.id === assistantId)
      : -1
    const startIndex = previousIndex === -1 ? 0 : previousIndex + 1
    let nextState = state
    let changed = false
    let lastScanned: (typeof messages)[number] | undefined
    for (let index = startIndex; index < messages.length; index += 1) {
      const message = messages[index]
      if (message.role !== "assistant") continue
      lastScanned = message
      const text = assistantMessageText(message)
      if (!text) continue
      const result = updatePlanExecutionProgress(nextState, text)
      if (result.changed) {
        nextState = result.state
        changed = true
      }
    }
    if (changed && lastScanned) {
      return { changed: true, state: nextState, assistantId: lastScanned.id }
    }
  }
  return { changed: false, state, assistantId }
}

function assistantMessageText(
  message: ReturnType<typeof messagesFromEntries>[number]
) {
  return message.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n\n")
}

function isToolPart(part: ChatMessagePart): part is ChatToolPart {
  return (
    part.type !== "text" &&
    part.type !== "error" &&
    part.type !== "compaction" &&
    "toolCallId" in part
  )
}

function findLastAssistantMessage(
  messages: ReadonlyArray<ChatMessage>
): ChatMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === "assistant") return messages[index]
  }
  return undefined
}

function findSlotTailStart(
  messages: ReadonlyArray<ChatMessage>,
  slots: ReadonlyArray<{ callId: string }>
): number {
  if (messages.length === 0) return 0
  let tailStart = messages.length
  let lastAssistantIndex = -1
  const remainingCallIds = new Set(slots.map((slot) => slot.callId))

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (lastAssistantIndex === -1 && message.role === "assistant") {
      lastAssistantIndex = index
    }
    for (const part of message.parts) {
      if (
        isToolPart(part) &&
        part.toolCallId &&
        remainingCallIds.has(part.toolCallId)
      ) {
        remainingCallIds.delete(part.toolCallId)
        if (index < tailStart) tailStart = index
      }
    }
    if (remainingCallIds.size === 0) break
  }

  if (remainingCallIds.size > 0 && lastAssistantIndex !== -1) {
    tailStart = Math.min(tailStart, lastAssistantIndex)
  }

  return tailStart
}
