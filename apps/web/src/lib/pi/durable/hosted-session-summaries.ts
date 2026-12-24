import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context"

import {
  countMessagesFromEntryPages,
  messagesFromEntries,
} from "./durable-events"
import { readHostedEntries } from "./hosted-chat-stream"

import type { WorkspaceSql } from "./do-workspace-store"
import type { HostedSessionSummary } from "./hosted-agent-turn"
import type {
  Conversation,
  Cursor,
  EntryId,
  EntryRecord,
} from "@earendil-works/pi-durable"

const context = BACKGROUND_CONTEXT
const SESSION_SUMMARY_PAGE = 8
const SESSION_COUNT_PAGE = 200
const SESSION_FALLBACK_LABEL = "New chat"
const SUMMARY_COLUMNS =
  "conversation_id, first_message, message_count, created, modified, last_entry_id, dirty"
const CREATE_TABLE_SQL = `CREATE TABLE IF NOT EXISTS fleet_session_summaries (
  conversation_id TEXT PRIMARY KEY,
  first_message TEXT NOT NULL,
  message_count INTEGER NOT NULL,
  created TEXT NOT NULL,
  modified TEXT NOT NULL,
  last_entry_id INTEGER NOT NULL DEFAULT 0,
  dirty INTEGER NOT NULL DEFAULT 0
)`
const UPSERT_SUMMARY_SQL = `INSERT INTO fleet_session_summaries (${SUMMARY_COLUMNS})
  VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(conversation_id) DO UPDATE SET
    first_message = excluded.first_message,
    message_count = excluded.message_count,
    created = excluded.created,
    modified = excluded.modified,
    last_entry_id = excluded.last_entry_id,
    dirty = excluded.dirty`

export type StoredSessionSummary = HostedSessionSummary & {
  lastEntryId: number
  dirty: boolean
}

export type ComputedSessionSummary = Omit<HostedSessionSummary, "id"> & {
  lastEntryId: number
}

export type HostedSessionSummaryStore = {
  readAll: () => Map<string, StoredSessionSummary>
  read: (id: string) => StoredSessionSummary | undefined
  upsert: (summary: StoredSessionSummary) => void
  insertEmpty: (id: string) => void
  markDirty: (id: string, promptHint?: string) => void
  remove: (id: string) => void
  updateFromEntries: (
    id: string,
    entries: ReadonlyArray<EntryRecord>,
    dirty: boolean
  ) => void
}

export function createHostedSessionSummaryStore(
  sql: WorkspaceSql
): HostedSessionSummaryStore {
  sql.exec(CREATE_TABLE_SQL)

  const read = (id: string): StoredSessionSummary | undefined => {
    const row = sql
      .exec(
        `SELECT ${SUMMARY_COLUMNS} FROM fleet_session_summaries WHERE conversation_id = ?`,
        id
      )
      .toArray()
      .at(0)
    return row ? rowToStoredSummary(row) : undefined
  }

  const upsert = (summary: StoredSessionSummary) => {
    sql.exec(
      UPSERT_SUMMARY_SQL,
      summary.id,
      summary.firstMessage,
      summary.messageCount,
      summary.created,
      summary.modified,
      summary.lastEntryId,
      summary.dirty ? 1 : 0
    )
  }

  return {
    readAll() {
      const summaries = new Map<string, StoredSessionSummary>()
      for (const row of sql
        .exec(`SELECT ${SUMMARY_COLUMNS} FROM fleet_session_summaries`)
        .toArray()) {
        const parsed = rowToStoredSummary(row)
        if (parsed) summaries.set(parsed.id, parsed)
      }
      return summaries
    },
    read,
    upsert,
    insertEmpty(id) {
      const now = new Date().toISOString()
      upsert({
        id,
        firstMessage: SESSION_FALLBACK_LABEL,
        messageCount: 0,
        created: now,
        modified: now,
        lastEntryId: 0,
        dirty: false,
      })
    },
    markDirty(id, promptHint) {
      const existing = read(id)
      const now = new Date().toISOString()
      const trimmed = promptHint?.trim()
      upsert(
        existing
          ? {
              ...existing,
              firstMessage:
                existing.firstMessage === SESSION_FALLBACK_LABEL && trimmed
                  ? trimmed
                  : existing.firstMessage,
              modified: now,
              dirty: true,
            }
          : {
              id,
              firstMessage: trimmed || SESSION_FALLBACK_LABEL,
              messageCount: 0,
              created: now,
              modified: now,
              lastEntryId: 0,
              dirty: true,
            }
      )
    },
    remove(id) {
      sql.exec(
        "DELETE FROM fleet_session_summaries WHERE conversation_id = ?",
        id
      )
    },
    updateFromEntries(id, entries, dirty) {
      const existing = read(id)
      upsert({
        id,
        ...summarizeFromEntries(entries, existing?.created),
        dirty,
      })
    },
  }
}

export function toPublicSessionSummary(
  summary: StoredSessionSummary
): HostedSessionSummary {
  return {
    id: summary.id,
    firstMessage: summary.firstMessage,
    messageCount: summary.messageCount,
    created: summary.created,
    modified: summary.modified,
  }
}

export function summarizeFromEntries(
  entries: ReadonlyArray<EntryRecord>,
  fallbackCreated?: string
): ComputedSessionSummary {
  const messages = messagesFromEntries(entries)
  const firstEntry = entries.at(0)
  const lastEntry = entries.at(-1)
  const created = firstEntry
    ? entryDate(firstEntry)
    : (fallbackCreated ?? new Date().toISOString())
  return {
    firstMessage: firstUserMessageText(messages) ?? SESSION_FALLBACK_LABEL,
    messageCount: messages.length,
    created,
    modified: lastEntry ? entryDate(lastEntry) : created,
    lastEntryId: lastEntry ? Number(lastEntry.id) : 0,
  }
}

export async function refreshHostedSessionSummary(
  conversation: Conversation,
  existing: StoredSessionSummary
): Promise<ComputedSessionSummary> {
  const deltaEntries = (
    await readHostedEntries(
      conversation,
      { minEntryId: existing.lastEntryId as EntryId },
      context
    )
  ).filter((entry) => Number(entry.id) > existing.lastEntryId)
  const lastEntry = deltaEntries.at(-1)
  if (!lastEntry) {
    return {
      firstMessage: existing.firstMessage,
      messageCount: existing.messageCount,
      created: existing.created,
      modified: existing.modified,
      lastEntryId: existing.lastEntryId,
    }
  }
  const deltaMessages = messagesFromEntries(deltaEntries)
  return {
    firstMessage:
      existing.firstMessage === SESSION_FALLBACK_LABEL
        ? (firstUserMessageText(deltaMessages) ?? existing.firstMessage)
        : existing.firstMessage,
    messageCount: existing.messageCount + deltaMessages.length,
    created: existing.created,
    modified: entryDate(lastEntry),
    lastEntryId: Number(lastEntry.id),
  }
}

export async function summarizeHostedSession(
  conversation: Conversation
): Promise<ComputedSessionSummary> {
  const [first, latest, messageCount] = await Promise.all([
    conversation.entries(
      { order: "ascending" },
      SESSION_SUMMARY_PAGE,
      undefined,
      context
    ),
    conversation.entries({ order: "descending" }, 1, undefined, context),
    countMessagesFromEntryPages<Cursor>((cursor) =>
      conversation.entries(
        { order: "ascending" },
        SESSION_COUNT_PAGE,
        cursor,
        context
      )
    ),
  ])
  const messages = messagesFromEntries(first.items)
  const firstEntry = first.items.at(0)
  const latestEntry = latest.items.at(0) ?? firstEntry
  return {
    firstMessage: firstUserMessageText(messages) ?? SESSION_FALLBACK_LABEL,
    messageCount,
    created: entryDate(firstEntry),
    modified: entryDate(latestEntry),
    lastEntryId: latestEntry ? Number(latestEntry.id) : 0,
  }
}

function rowToStoredSummary(
  row: Record<string, unknown>
): StoredSessionSummary | undefined {
  if (typeof row.conversation_id !== "string" || !row.conversation_id) {
    return undefined
  }
  const now = new Date().toISOString()
  return {
    id: row.conversation_id,
    firstMessage:
      typeof row.first_message === "string"
        ? row.first_message
        : SESSION_FALLBACK_LABEL,
    messageCount: Number(row.message_count ?? 0),
    created: typeof row.created === "string" ? row.created : now,
    modified: typeof row.modified === "string" ? row.modified : now,
    lastEntryId: Number(row.last_entry_id ?? 0),
    dirty: Number(row.dirty ?? 0) === 1,
  }
}

function firstUserMessageText(
  messages: ReturnType<typeof messagesFromEntries>
): string | undefined {
  const textPart = messages
    .find((message) => message.role === "user")
    ?.parts.find((part) => part.type === "text")
  return textPart &&
    "text" in textPart &&
    typeof textPart.text === "string" &&
    textPart.text.trim()
    ? textPart.text
    : undefined
}

function entryDate(
  entry: { model?: ReadonlyArray<{ timestamp?: number }> } | undefined
) {
  const timestamp = entry?.model?.[0]?.timestamp ?? Date.now()
  return new Date(timestamp).toISOString()
}
