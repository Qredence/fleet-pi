import { existsSync, unlinkSync } from "node:fs"
import { isAbsolute, relative, resolve } from "node:path"

import { SessionManager } from "@earendil-works/pi-coding-agent"

import {
  fetchUserSessionSummaries,
  syncPiSessionMirrorSafely,
} from "@/lib/db/pi-session-mirror"
import {
  getChatPostgresPool,
  isPiSessionMirrorEnabled,
  resolveOwnedMirrorSession,
} from "@/lib/db/pi-session-ownership-db"
import {
  fetchMirrorEntries,
  recoverOwnedSessionFile,
} from "@/lib/db/pi-session-recovery"
import { markPiSessionDeleted } from "@/lib/db/pi-session-tombstones"
import { isDurableSessionId } from "@/lib/pi/durable/durable-session"
import { normalizeSessionLabel } from "@workspace/pi-protocol/session-label"

import { attachPersistedPlanPart, restorePlanState } from "./plan-state"
import { evictPiRuntimeForDeletedSession } from "./server-runtime"
import {
  createSessionServices,
  getSessionDir,
  safeRealpath,
} from "./server-shared"
import {
  applyChatMessageIdMap,
  restoreChatMessageIdMap,
  sessionEntriesToChatMessages,
} from "./server-utils"

import type { AppRuntimeContext } from "@/lib/app-runtime"
import type { SessionDeletionResult } from "@/lib/db/pi-session-deletion"
import type { PiSessionSummaryRow } from "@/lib/db/pi-session-mirror"
import type {
  ChatSessionInfo,
  ChatSessionMetadata,
  ChatSessionResponse,
} from "@workspace/pi-protocol/chat-protocol"

export type SessionManagerResult = {
  sessionManager: SessionManager
  sessionReset: boolean
}

export async function createNewChatSession(
  context: AppRuntimeContext,
  options: { userId?: string } = {}
): Promise<ChatSessionResponse> {
  const services = await createSessionServices(context, undefined, {
    userId: options.userId,
  })
  const sessionManager = SessionManager.create(
    context.projectRoot,
    getSessionDir(context.projectRoot, services, { userId: options.userId })
  )
  await syncPiSessionMirrorSafely(sessionManager, { userId: options.userId })
  // Do not upload empty JSONL blobs on create — that poisons cold hydrate.

  return {
    session: toSessionMetadata(sessionManager),
    messages: [],
  }
}

export async function hydrateChatSession(
  context: AppRuntimeContext,
  metadata: ChatSessionMetadata,
  options: { userId?: string } = {}
): Promise<ChatSessionResponse> {
  if (isDurableSessionId(metadata.sessionId) && !metadata.sessionFile) {
    throw new Error("Durable sessions are not JSONL transcripts")
  }
  const services = await createSessionServices(context, undefined, {
    userId: options.userId,
  })
  const sessionDir = getSessionDir(context.projectRoot, services, {
    userId: options.userId,
  })
  const sessionFile = await resolveSessionFileWithRecovery(
    metadata,
    context.projectRoot,
    sessionDir,
    options
  )
  const sessionReset = didRequestedSessionReset(metadata, sessionFile)

  if (!sessionFile) {
    const sessionManager = SessionManager.create(
      context.projectRoot,
      sessionDir
    )
    await syncPiSessionMirrorSafely(sessionManager, options)
    return {
      session: toSessionMetadata(sessionManager),
      messages: [],
      sessionReset,
    }
  }

  const sessionManager = openSessionManager(
    sessionFile,
    sessionDir,
    context.projectRoot
  )
  if (!sessionManager) {
    const fresh = SessionManager.create(context.projectRoot, sessionDir)
    await syncPiSessionMirrorSafely(fresh, options)
    return {
      session: toSessionMetadata(fresh),
      messages: [],
      sessionReset: true,
    }
  }

  await syncPiSessionMirrorSafely(sessionManager, options)

  return {
    session: toSessionMetadata(sessionManager),
    messages: attachPersistedPlanPart(
      hydrateSessionMessages(sessionManager),
      restorePersistedPlanState(sessionManager)
    ),
  }
}

export async function listChatSessions(
  context: AppRuntimeContext,
  options: { userId?: string } = {}
): Promise<Array<ChatSessionInfo>> {
  const services = await createSessionServices(context, undefined, {
    userId: options.userId,
  })
  const sessions = await SessionManager.list(
    context.projectRoot,
    getSessionDir(context.projectRoot, services, { userId: options.userId })
  )
  const localSessions: Array<ChatSessionInfo> = sessions.map((session) => ({
    path: session.path,
    id: session.id,
    cwd: session.cwd,
    name: session.name,
    created: session.created.toISOString(),
    modified: session.modified.toISOString(),
    messageCount: session.messageCount,
    firstMessage: normalizeSessionLabel(session.firstMessage),
  }))

  if (!options.userId || !isPiSessionMirrorEnabled()) {
    return localSessions
  }

  // Neon is the source of truth for which sessions a user owns: local JSONL is
  // only a working copy (ephemeral on Cloudflare). Opening a
  // mirror-only entry goes through resolveSessionFileWithRecovery, which
  // rebuilds the JSONL from pi_session_entries.
  const mirrored = await fetchUserSessionSummaries(options.userId)
  return mergeChatSessionLists(localSessions, mirrored)
}

export async function listArchivedChatSessions(userId: string) {
  return (await fetchUserSessionSummaries(userId))
    .filter((row) => row.message_count > 0 && !isDurableSessionId(row.id))
    .map((row): ChatSessionInfo => ({
      ...toChatSessionInfoFromMirror(row),
      path: "",
      archived: true,
    }))
}

export async function readArchivedChatSession(
  userId: string,
  metadata: ChatSessionMetadata
): Promise<ChatSessionResponse | undefined> {
  if (isDurableSessionId(metadata.sessionId)) return undefined
  const pool = getChatPostgresPool()
  if (!pool) return undefined
  const session = await resolveOwnedMirrorSession({ ...metadata, userId })
  if (!session || isDurableSessionId(session.id)) return undefined
  const rows = await fetchMirrorEntries(pool, session.id, userId)
  const manager = SessionManager.inMemory(
    session.cwd,
    undefined,
    rows.map((row) => row.raw_entry)
  )
  return {
    session: { sessionId: session.id, archived: true },
    messages: attachPersistedPlanPart(
      hydrateSessionMessages(manager, session.leaf_entry_id ?? undefined),
      restorePersistedPlanState(manager)
    ),
  }
}

/**
 * Merges local JSONL sessions with the caller's Neon-mirrored sessions by id.
 *
 * - Only sessions present in the mirror are returned (ownership is decided by
 *   Postgres/RLS; unowned or tombstoned local files are hidden).
 * - When both exist, the local entry wins: it can hold entries newer than the
 *   last mirror sync.
 * - Mirror-only sessions with no messages are skipped (fresh, unused chats).
 * - Result is sorted by `modified`, newest first.
 */
export function mergeChatSessionLists(
  localSessions: Array<ChatSessionInfo>,
  mirroredSessions: Array<PiSessionSummaryRow>
): Array<ChatSessionInfo> {
  const mirroredById = new Map(mirroredSessions.map((row) => [row.id, row]))
  const merged = new Map<string, ChatSessionInfo>()

  for (const session of localSessions) {
    if (mirroredById.has(session.id)) merged.set(session.id, session)
  }

  for (const row of mirroredSessions) {
    if (merged.has(row.id) || row.message_count <= 0) continue
    merged.set(row.id, toChatSessionInfoFromMirror(row))
  }

  return [...merged.values()].sort((a, b) =>
    b.modified.localeCompare(a.modified)
  )
}

function toChatSessionInfoFromMirror(
  row: PiSessionSummaryRow
): ChatSessionInfo {
  return {
    path: row.session_file_path,
    id: row.id,
    cwd: row.cwd,
    ...(row.name ? { name: row.name } : {}),
    created: new Date(row.created_at).toISOString(),
    modified: new Date(row.updated_at).toISOString(),
    messageCount: row.message_count,
    firstMessage: normalizeSessionLabel(row.first_message_preview ?? ""),
  }
}

export async function createSessionManager(
  metadata: ChatSessionMetadata,
  repoRoot: string,
  sessionDir: string,
  options: { userId?: string } = {}
): Promise<SessionManagerResult> {
  const sessionFile = await resolveSessionFileWithRecovery(
    metadata,
    repoRoot,
    sessionDir,
    options
  )
  const sessionReset = didRequestedSessionReset(metadata, sessionFile)
  const createFreshSession = (nextSessionReset: boolean) => ({
    sessionManager: SessionManager.create(repoRoot, sessionDir),
    sessionReset: nextSessionReset,
  })

  if (!sessionFile) {
    return createFreshSession(sessionReset)
  }

  const opened = openSessionManager(sessionFile, sessionDir, repoRoot)
  if (!opened) return createFreshSession(true)

  return { sessionManager: opened, sessionReset: false }
}

export async function resolveSessionFile(
  metadata: ChatSessionMetadata,
  repoRoot: string,
  sessionDir: string
) {
  const fromFile = metadata.sessionFile
  if (fromFile) {
    return isUsableSessionFile(fromFile, sessionDir)
      ? resolve(fromFile)
      : undefined
  }

  if (!metadata.sessionId) return undefined

  const sessions = await SessionManager.list(repoRoot, sessionDir)
  const match = sessions.find((session) => session.id === metadata.sessionId)
  if (!match || !isUsableSessionFile(match.path, sessionDir)) {
    return undefined
  }

  return match.path
}

export async function resolveSessionFileWithRecovery(
  metadata: ChatSessionMetadata,
  repoRoot: string,
  sessionDir: string,
  options: { userId?: string } = {}
) {
  const sessionFile = await resolveSessionFile(metadata, repoRoot, sessionDir)
  if (sessionFile) {
    return sessionFile
  }

  if (!options.userId) {
    return undefined
  }

  const recovery = await recoverOwnedSessionFile({
    sessionId: metadata.sessionId,
    sessionFile: metadata.sessionFile,
    userId: options.userId,
    sessionDir,
  })

  if (recovery.recovered && recovery.sessionFile) {
    return recovery.sessionFile
  }

  return undefined
}

function didRequestedSessionReset(
  metadata: ChatSessionMetadata,
  sessionFile: string | undefined
) {
  if (metadata.sessionFile) {
    return !sessionFile
  }

  if (metadata.sessionId) {
    return !sessionFile
  }

  return false
}

export function isUsableSessionFile(sessionFile: string, sessionDir: string) {
  const resolvedSessionFile = resolve(sessionFile)
  if (!existsSync(resolvedSessionFile)) return false

  const realSessionDir = safeRealpath(sessionDir)
  const realSessionFile = safeRealpath(resolvedSessionFile)
  if (!realSessionDir || !realSessionFile) return false

  return isPathInside(realSessionDir, realSessionFile)
}

export function openSessionManager(
  sessionFile: string,
  sessionDir: string,
  repoRoot: string
) {
  try {
    return SessionManager.open(sessionFile, sessionDir, repoRoot)
  } catch {
    return undefined
  }
}

export function toSessionMetadata(
  sessionManager: SessionManager
): ChatSessionMetadata {
  return {
    sessionFile: sessionManager.getSessionFile(),
    sessionId: sessionManager.getSessionId(),
  }
}

export async function deleteLocalChatSession(
  context: AppRuntimeContext,
  metadata: ChatSessionMetadata,
  options: { userId?: string } = {}
): Promise<SessionDeletionResult> {
  if (!metadata.sessionId && !metadata.sessionFile) {
    return { deleted: false, reason: "session-not-owned-or-missing" }
  }

  const services = await createSessionServices(context, undefined, {
    userId: options.userId,
  })
  const sessionDir = getSessionDir(context.projectRoot, services, {
    userId: options.userId,
  })
  const sessionFile = await resolveSessionFile(
    metadata,
    context.projectRoot,
    sessionDir
  )
  if (!sessionFile || !sessionFile.endsWith(".jsonl")) {
    return { deleted: false, reason: "session-not-owned-or-missing" }
  }

  const openedSessionId = openSessionManager(
    sessionFile,
    sessionDir,
    context.projectRoot
  )?.getSessionId()
  if (
    metadata.sessionId &&
    openedSessionId &&
    openedSessionId !== metadata.sessionId
  ) {
    return { deleted: false, reason: "session-not-owned-or-missing" }
  }

  const resolvedSessionId = openedSessionId ?? metadata.sessionId
  try {
    unlinkSync(sessionFile)
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return { deleted: false, reason: "session-not-owned-or-missing" }
    }
    return { deleted: false, reason: "delete-failed" }
  }

  if (resolvedSessionId) {
    markPiSessionDeleted(resolvedSessionId)
    evictPiRuntimeForDeletedSession({
      sessionId: resolvedSessionId,
      sessionFile,
      userId: options.userId,
    })
  }

  return {
    deleted: true,
    sessionId: resolvedSessionId,
    sessionFile,
  }
}

function isPathInside(parent: string, child: string) {
  const path = relative(parent, child)
  return path === "" || (!path.startsWith("..") && !isAbsolute(path))
}

function hydrateSessionMessages(
  sessionManager: SessionManager,
  leafId?: string
) {
  const entries = sessionManager.getBranch(leafId)
  return applyChatMessageIdMap(
    sessionEntriesToChatMessages(entries),
    restoreChatMessageIdMap(entries)
  )
}

function restorePersistedPlanState(sessionManager: SessionManager) {
  const entry = sessionManager
    .getEntries()
    .filter((item) => {
      return (
        item.type === "custom" &&
        "customType" in item &&
        item.customType === "plan-mode"
      )
    })
    .pop() as { data?: unknown } | undefined

  return restorePlanState(entry?.data)
}
