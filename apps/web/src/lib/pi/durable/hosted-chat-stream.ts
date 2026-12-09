import {
  BACKGROUND_CONTEXT,
  withAbortSignal,
} from "@earendil-works/chord/context"

import { messagesFromEntries } from "./durable-events"
import { durableSessionId } from "./durable-session"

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
import type { ChatStreamEvent } from "@workspace/pi-protocol/chat-protocol"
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

export async function hostedChatStream(
  session: PiSession,
  conversation: Conversation,
  signal: AbortSignal,
  diagnostics: ReadonlyArray<string>
) {
  const context = withAbortSignal(signal, BACKGROUND_CONTEXT)
  const watch = await session.watch(undefined, context)
  const { readable, writable } = new TransformStream<Uint8Array>()
  const writer = writable.getWriter()
  const encoder = new TextEncoder()
  let lastEntry: EntryId | undefined
  let entries: Array<EntryRecord> = []
  const sentMessages = new Map<string, string>()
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

    let messages: ReturnType<typeof messagesFromEntries> = []
    if (replace || entries.length !== sentEntryCount) {
      messages = messagesFromEntries(entries).filter((message) => {
        const encoded = JSON.stringify(message)
        if (sentMessages.get(message.id) === encoded) return false
        sentMessages.set(message.id, encoded)
        return true
      })
      sentEntryCount = entries.length
    }
    const partial = live?.generation?.message
    const draft = partial
      ? messagesFromEntries([{ id: "hosted-draft", model: [partial] }])[0]
      : undefined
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
