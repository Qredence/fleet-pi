import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { PiSessionSummaryRow } from "@/lib/db/pi-session-mirror"
import type { ChatSessionInfo } from "@workspace/pi-protocol/chat-protocol"

const SessionManager = {
  create: vi.fn(),
  list: vi.fn(),
  open: vi.fn(),
}

vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@earendil-works/pi-coding-agent")>()
  return {
    SessionManager: {
      ...SessionManager,
      inMemory: actual.SessionManager.inMemory,
    },
  }
})

const archive = vi.hoisted(() => ({
  findSession: vi.fn(),
  fetchEntries: vi.fn(),
}))

vi.mock("@/lib/db/pi-session-ownership-db", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/db/pi-session-ownership-db")
  >()),
  resolveOwnedMirrorSession: archive.findSession,
  getChatPostgresPool: () => ({}),
}))

vi.mock("@/lib/db/pi-session-recovery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db/pi-session-recovery")>()),
  fetchMirrorEntries: archive.fetchEntries,
}))

describe("hosted archive", () => {
  it("hydrates the recorded branch without exposing a filesystem path and rejects non-owners", async () => {
    const { readArchivedChatSession } = await import("../server-sessions")
    archive.findSession.mockImplementation(async ({ userId }) =>
      userId === "owner"
        ? {
            id: "archive",
            cwd: "/old/workspace",
            leaf_entry_id: "old-leaf",
          }
        : undefined
    )
    const entry = (id: string, parentId: string | null, content: string) => ({
      raw_entry: {
        type: "message",
        id,
        parentId,
        timestamp: "2026-01-01T00:00:00.000Z",
        message: { role: "user", content, timestamp: 0 },
      },
    })
    archive.fetchEntries.mockResolvedValue([
      entry("start", null, "begin"),
      entry("old-leaf", "start", "saved branch"),
      entry("other-leaf", "start", "different branch"),
    ])

    await expect(
      readArchivedChatSession("other-user", { sessionId: "archive" })
    ).resolves.toBeUndefined()
    expect(archive.fetchEntries).not.toHaveBeenCalled()
    const result = await readArchivedChatSession("owner", {
      sessionId: "archive",
    })
    expect(result).toMatchObject({
      session: { sessionId: "archive", archived: true },
      messages: [
        { role: "user", parts: [{ type: "text", text: "begin" }] },
        { role: "user", parts: [{ type: "text", text: "saved branch" }] },
      ],
    })
    expect(result?.session.sessionFile).toBeUndefined()
    expect(archive.fetchEntries).toHaveBeenCalledWith(
      expect.anything(),
      "archive",
      "owner"
    )
  })
})

describe("createSessionManager", () => {
  let repoRoot = ""
  let outsideRoot = ""
  let sessionDir = ""
  let sessionFileA = ""
  let sessionFileB = ""
  let outsideSessionFile = ""

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), "fleet-pi-server-sessions-"))
    outsideRoot = mkdtempSync(join(tmpdir(), "fleet-pi-server-sessions-out-"))
    sessionDir = join(repoRoot, ".fleet", "sessions")
    mkdirSync(sessionDir, { recursive: true })

    sessionFileA = join(sessionDir, "session-a.jsonl")
    sessionFileB = join(sessionDir, "session-b.jsonl")
    outsideSessionFile = join(outsideRoot, "outside.jsonl")

    writeFileSync(sessionFileA, "")
    writeFileSync(sessionFileB, "")
    writeFileSync(outsideSessionFile, "")

    SessionManager.create.mockReset()
    SessionManager.list.mockReset()
    SessionManager.open.mockReset()
  })

  afterEach(() => {
    vi.resetModules()
    rmSync(repoRoot, { force: true, recursive: true })
    rmSync(outsideRoot, { force: true, recursive: true })
  })

  it("resets instead of falling back to sessionId when sessionFile is outside", async () => {
    const freshSessionManager = { kind: "fresh" }
    SessionManager.create.mockReturnValue(freshSessionManager)
    SessionManager.list.mockResolvedValue([
      { id: "still-valid", path: sessionFileA },
    ])

    const { createSessionManager } = await import("../server-sessions")

    const result = await createSessionManager(
      {
        sessionFile: outsideSessionFile,
        sessionId: "still-valid",
      },
      repoRoot,
      sessionDir
    )

    expect(result).toEqual({
      sessionManager: freshSessionManager,
      sessionReset: true,
    })
    expect(SessionManager.list).not.toHaveBeenCalled()
    expect(SessionManager.open).not.toHaveBeenCalled()
  })

  it("prefers a provided sessionFile over a conflicting sessionId", async () => {
    const openedSessionManager = { kind: "opened-from-file" }
    SessionManager.open.mockReturnValue(openedSessionManager)
    SessionManager.list.mockResolvedValue([
      { id: "other-session", path: sessionFileB },
    ])

    const { createSessionManager } = await import("../server-sessions")

    const result = await createSessionManager(
      {
        sessionFile: sessionFileA,
        sessionId: "other-session",
      },
      repoRoot,
      sessionDir
    )

    expect(result).toEqual({
      sessionManager: openedSessionManager,
      sessionReset: false,
    })
    expect(SessionManager.list).not.toHaveBeenCalled()
    expect(SessionManager.open).toHaveBeenCalledWith(
      sessionFileA,
      sessionDir,
      repoRoot
    )
  })

  it("uses sessionId lookup when no sessionFile is provided", async () => {
    const openedSessionManager = { kind: "opened-from-id" }
    SessionManager.list.mockResolvedValue([
      { id: "session-from-id", path: sessionFileB },
    ])
    SessionManager.open.mockReturnValue(openedSessionManager)

    const { createSessionManager } = await import("../server-sessions")

    const result = await createSessionManager(
      { sessionId: "session-from-id" },
      repoRoot,
      sessionDir
    )

    expect(result).toEqual({
      sessionManager: openedSessionManager,
      sessionReset: false,
    })
    expect(SessionManager.list).toHaveBeenCalledWith(repoRoot, sessionDir)
    expect(SessionManager.open).toHaveBeenCalledWith(
      sessionFileB,
      sessionDir,
      repoRoot
    )
  })

  it("creates a fresh session when no metadata is supplied", async () => {
    const freshSessionManager = { kind: "fresh-without-metadata" }
    SessionManager.create.mockReturnValue(freshSessionManager)

    const { createSessionManager } = await import("../server-sessions")

    const result = await createSessionManager({}, repoRoot, sessionDir)

    expect(result).toEqual({
      sessionManager: freshSessionManager,
      sessionReset: false,
    })
    expect(SessionManager.create).toHaveBeenCalledWith(repoRoot, sessionDir)
    expect(SessionManager.list).not.toHaveBeenCalled()
    expect(SessionManager.open).not.toHaveBeenCalled()
  })

  it("creates a reset session when the requested session cannot be opened", async () => {
    const freshSessionManager = { kind: "fresh-after-open-failure" }
    SessionManager.open.mockReturnValue(undefined)
    SessionManager.create.mockReturnValue(freshSessionManager)

    const { createSessionManager } = await import("../server-sessions")

    const result = await createSessionManager(
      { sessionFile: sessionFileA },
      repoRoot,
      sessionDir
    )

    expect(result).toEqual({
      sessionManager: freshSessionManager,
      sessionReset: true,
    })
    expect(SessionManager.open).toHaveBeenCalledWith(
      sessionFileA,
      sessionDir,
      repoRoot
    )
  })

  it("rejects missing, outside, and unresolved session files", async () => {
    const { isUsableSessionFile, resolveSessionFile } =
      await import("../server-sessions")

    await expect(
      resolveSessionFile(
        { sessionFile: join(sessionDir, "missing.jsonl") },
        repoRoot,
        sessionDir
      )
    ).resolves.toBeUndefined()
    await expect(
      resolveSessionFile(
        { sessionFile: outsideSessionFile },
        repoRoot,
        sessionDir
      )
    ).resolves.toBeUndefined()
    expect(isUsableSessionFile(sessionFileA, sessionDir)).toBe(true)
    expect(isUsableSessionFile(outsideSessionFile, sessionDir)).toBe(false)
    expect(
      isUsableSessionFile(sessionFileA, join(repoRoot, "missing-dir"))
    ).toBe(false)
  })

  it("returns session metadata from a session manager", async () => {
    const { toSessionMetadata } = await import("../server-sessions")

    expect(
      toSessionMetadata({
        getSessionFile: () => sessionFileA,
        getSessionId: () => "session-a",
      } as never)
    ).toEqual({
      sessionFile: sessionFileA,
      sessionId: "session-a",
    })
  })
})

describe("mergeChatSessionLists", () => {
  const local = (
    id: string,
    modified: string,
    messageCount = 2
  ): ChatSessionInfo => ({
    path: `/sessions/${id}.jsonl`,
    id,
    cwd: "/repo",
    created: "2026-05-22T09:00:00.000Z",
    modified,
    messageCount,
    firstMessage: `local ${id}`,
  })
  const mirror = (
    id: string,
    updatedAt: string,
    messageCount = 2
  ): PiSessionSummaryRow => ({
    id,
    session_file_path: `/old/${id}.jsonl`,
    cwd: "/repo",
    name: null,
    first_message_preview: `mirror ${id}`,
    message_count: messageCount,
    created_at: new Date("2026-05-22T09:00:00.000Z"),
    updated_at: updatedAt,
  })

  it("adds mirror-only sessions so history survives a missing local JSONL", async () => {
    const { mergeChatSessionLists } = await import("../server-sessions")

    const result = mergeChatSessionLists(
      [],
      [mirror("from-neon", "2026-05-22T10:00:00.000Z")]
    )

    expect(result).toEqual([
      {
        path: "/old/from-neon.jsonl",
        id: "from-neon",
        cwd: "/repo",
        created: "2026-05-22T09:00:00.000Z",
        modified: "2026-05-22T10:00:00.000Z",
        messageCount: 2,
        firstMessage: "mirror from-neon",
      },
    ])
  })

  it("prefers the local working copy when both exist and hides unowned local files", async () => {
    const { mergeChatSessionLists } = await import("../server-sessions")

    const result = mergeChatSessionLists(
      [
        local("both", "2026-05-22T12:00:00.000Z", 5),
        local("not-owned", "2026-05-22T13:00:00.000Z"),
      ],
      [
        mirror("both", "2026-05-22T11:00:00.000Z", 3),
        mirror("neon-only", "2026-05-22T11:30:00.000Z"),
      ]
    )

    expect(result.map((s) => [s.id, s.firstMessage, s.messageCount])).toEqual([
      ["both", "local both", 5],
      ["neon-only", "mirror neon-only", 2],
    ])
  })

  it("skips empty mirror-only sessions and sorts newest first", async () => {
    const { mergeChatSessionLists } = await import("../server-sessions")

    const result = mergeChatSessionLists(
      [],
      [
        mirror("older", "2026-05-20T10:00:00.000Z"),
        mirror("empty", "2026-05-23T10:00:00.000Z", 0),
        mirror("newer", "2026-05-22T10:00:00.000Z"),
      ]
    )

    expect(result.map((s) => s.id)).toEqual(["newer", "older"])
  })
})

describe("deleteLocalChatSession", () => {
  let repoRoot = ""
  let outsideRoot = ""
  let sessionDir = ""
  let insideSessionFile = ""
  let outsideSessionFile = ""

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), "fleet-pi-local-delete-"))
    outsideRoot = mkdtempSync(join(tmpdir(), "fleet-pi-local-delete-out-"))
    sessionDir = join(repoRoot, ".pi", "sessions")
    mkdirSync(sessionDir, { recursive: true })
    insideSessionFile = join(sessionDir, "session-1.jsonl")
    outsideSessionFile = join(outsideRoot, "outside.jsonl")
    writeFileSync(insideSessionFile, "")
    writeFileSync(outsideSessionFile, "")
    SessionManager.create.mockReset()
    SessionManager.list.mockReset()
    SessionManager.open.mockReset()
  })

  afterEach(() => {
    vi.resetModules()
    rmSync(repoRoot, { force: true, recursive: true })
    rmSync(outsideRoot, { force: true, recursive: true })
  })

  it("deletes a local .jsonl session inside sessionDir and rejects outside or mismatched files", async () => {
    vi.resetModules()
    vi.doMock("../server-shared", () => ({
      createSessionServices: vi.fn(async () => ({})),
      getSessionDir: vi.fn(() => sessionDir),
      safeRealpath: (path: string) => (existsSync(path) ? path : undefined),
    }))
    const markPiSessionDeleted = vi.fn()
    vi.doMock("@/lib/db/pi-session-tombstones", () => ({
      markPiSessionDeleted,
    }))
    const evictPiRuntimeForDeletedSession = vi.fn()
    vi.doMock("../server-runtime", () => ({
      evictPiRuntimeForDeletedSession,
    }))

    SessionManager.open.mockReturnValue({ getSessionId: () => "session-1" })
    const { deleteLocalChatSession } = await import("../server-sessions")

    const outsideResult = await deleteLocalChatSession(
      { projectRoot: repoRoot } as never,
      { sessionId: "outside", sessionFile: outsideSessionFile }
    )
    expect(outsideResult).toEqual({
      deleted: false,
      reason: "session-not-owned-or-missing",
    })
    expect(existsSync(outsideSessionFile)).toBe(true)

    const mismatchResult = await deleteLocalChatSession(
      { projectRoot: repoRoot } as never,
      { sessionId: "wrong-id", sessionFile: insideSessionFile }
    )
    expect(mismatchResult).toEqual({
      deleted: false,
      reason: "session-not-owned-or-missing",
    })
    expect(existsSync(insideSessionFile)).toBe(true)

    const deletedResult = await deleteLocalChatSession(
      { projectRoot: repoRoot } as never,
      { sessionId: "session-1", sessionFile: insideSessionFile }
    )
    expect(deletedResult).toEqual({
      deleted: true,
      sessionId: "session-1",
      sessionFile: insideSessionFile,
    })
    expect(existsSync(insideSessionFile)).toBe(false)
    expect(markPiSessionDeleted).toHaveBeenCalledWith("session-1")
    expect(evictPiRuntimeForDeletedSession).toHaveBeenCalledWith({
      sessionId: "session-1",
      sessionFile: insideSessionFile,
      userId: undefined,
    })
  })
})
