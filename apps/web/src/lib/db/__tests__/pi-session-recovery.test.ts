import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { SessionManager } from "@earendil-works/pi-coding-agent"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { resolveOwnedMirrorSession } from "../pi-session-ownership-db"
import { recoverOwnedSessionFile } from "../pi-session-recovery"

import type * as PiSessionOwnershipDbModule from "../pi-session-ownership-db"

const { poolQuery, withUserContext, getChatPostgresPool } = vi.hoisted(() => {
  const queryMock = vi.fn()
  const userContextMock = vi.fn(
    (
      _pool: unknown,
      _userId: string | undefined,
      handler: (client: { query: typeof queryMock }) => Promise<unknown>
    ) => handler({ query: queryMock })
  )
  const poolMock = vi.fn(() => ({}))
  return {
    poolQuery: queryMock,
    withUserContext: userContextMock,
    getChatPostgresPool: poolMock,
  }
})

vi.mock("@neondatabase/serverless", () => ({
  Pool: class MockPool {},
}))

vi.mock("../pi-session-ownership-db", async (importOriginal) => {
  const actual = await importOriginal<typeof PiSessionOwnershipDbModule>()
  return {
    ...actual,
    getChatPostgresPool,
    withUserContext,
    isPiSessionMirrorEnabled: vi.fn(() => true),
    resolveOwnedMirrorSession: vi.fn(),
  }
})

describe("recoverOwnedSessionFile", () => {
  let sessionDir: string
  const originalChatUrl = process.env.FLEET_PI_CHAT_DATABASE_URL

  beforeEach(() => {
    sessionDir = mkdtempSync(join(tmpdir(), "fleet-pi-recovery-"))
    process.env.FLEET_PI_CHAT_DATABASE_URL = "postgres://example"
    poolQuery.mockReset()
    withUserContext.mockClear()
    vi.mocked(resolveOwnedMirrorSession).mockReset()
  })

  afterEach(() => {
    rmSync(sessionDir, { recursive: true, force: true })
    if (originalChatUrl === undefined) {
      delete process.env.FLEET_PI_CHAT_DATABASE_URL
    } else {
      process.env.FLEET_PI_CHAT_DATABASE_URL = originalChatUrl
    }
  })

  it("reconstructs JSONL from mirrored entries when disk copy is missing", async () => {
    vi.mocked(resolveOwnedMirrorSession).mockResolvedValue({
      id: "session-1",
      user_id: "user-1",
      session_file_path: join(sessionDir, "missing.jsonl"),
      cwd: "/repo",
      version: 1,
      parent_session_file_path: null,
      leaf_entry_id: null,
      name: null,
    })

    poolQuery.mockResolvedValueOnce({
      rows: [
        {
          entry_id: "entry-1",
          parent_entry_id: null,
          raw_entry: {
            type: "message",
            id: "entry-1",
            parentId: null,
            timestamp: "2026-07-10T12:00:00.000Z",
            message: {
              role: "user",
              content: [{ type: "text", text: "hello" }],
            },
          },
          entry_timestamp: "2026-07-10T12:00:00.000Z",
        },
      ],
    })

    const result = await recoverOwnedSessionFile({
      sessionId: "session-1",
      userId: "user-1",
      sessionDir,
    })

    expect(result.recovered).toBe(true)
    expect(result.sessionFile).toBe(join(sessionDir, "missing.jsonl"))
    expect(existsSync(result.sessionFile!)).toBe(true)
  })

  it("resolves owned sessions by sessionFile path", async () => {
    const sessionFile = join(sessionDir, "owned.jsonl")
    writeFileSync(sessionFile, '{"type":"session"}\n', "utf8")
    vi.mocked(resolveOwnedMirrorSession).mockResolvedValue({
      id: "session-file-1",
      user_id: "user-1",
      session_file_path: sessionFile,
      cwd: "/repo",
      version: 1,
      parent_session_file_path: null,
      leaf_entry_id: null,
      name: null,
    })

    const result = await recoverOwnedSessionFile({
      sessionFile,
      userId: "user-1",
      sessionDir,
    })

    expect(resolveOwnedMirrorSession).toHaveBeenCalledWith({
      sessionFile,
      userId: "user-1",
    })
    expect(result.recovered).toBe(true)
    expect(result.reason).toBe("existing-jsonl")
  })

  it("rejects orphan sessions", async () => {
    vi.mocked(resolveOwnedMirrorSession).mockResolvedValue(undefined)

    const result = await recoverOwnedSessionFile({
      sessionId: "session-orphan",
      userId: "user-1",
      sessionDir,
    })

    expect(result.recovered).toBe(false)
    expect(result.reason).toBe("session-not-owned-or-missing")
  })

  it("does not trust mirrored paths that only share the sessionDir prefix", async () => {
    const evilDir = `${sessionDir}-evil`
    vi.mocked(resolveOwnedMirrorSession).mockResolvedValue({
      id: "session-1",
      user_id: "user-1",
      session_file_path: join(evilDir, "hijack.jsonl"),
      cwd: "/repo",
      version: 1,
      parent_session_file_path: null,
      leaf_entry_id: null,
      name: null,
    })

    poolQuery.mockResolvedValueOnce({
      rows: [
        {
          entry_id: "entry-1",
          parent_entry_id: null,
          raw_entry: {
            type: "message",
            id: "entry-1",
            parentId: null,
            timestamp: "2026-07-10T12:00:00.000Z",
            message: {
              role: "user",
              content: [{ type: "text", text: "hello" }],
            },
          },
          entry_timestamp: "2026-07-10T12:00:00.000Z",
        },
      ],
    })

    const result = await recoverOwnedSessionFile({
      sessionId: "session-1",
      userId: "user-1",
      sessionDir,
    })

    expect(result.recovered).toBe(true)
    expect(result.sessionFile).toBe(join(sessionDir, "session-1.jsonl"))
    expect(existsSync(join(evilDir, "hijack.jsonl"))).toBe(false)
  })
})

describe("recoverOwnedSessionFile with Pi 1.x context_edit entries", () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fleet-pi-recovery-edit-"))
    vi.mocked(resolveOwnedMirrorSession).mockReset()
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it("replays context_edit verbatim so Pi omits the target from model context", async () => {
    vi.mocked(resolveOwnedMirrorSession).mockResolvedValue({
      id: "session-edit",
      user_id: "user-1",
      session_file_path: join(dir, "edited.jsonl"),
      cwd: "/repo",
      version: 3,
      parent_session_file_path: null,
      leaf_entry_id: null,
      name: null,
    })

    const row = (raw: Record<string, unknown>) => ({
      entry_id: raw.id,
      parent_entry_id: raw.parentId,
      raw_entry: raw,
      entry_timestamp: raw.timestamp,
    })
    poolQuery.mockResolvedValueOnce({
      rows: [
        row({
          type: "message",
          id: "m1",
          parentId: null,
          timestamp: "2026-10-11T00:00:00.000Z",
          message: {
            role: "user",
            content: [{ type: "text", text: "secret draft" }],
            timestamp: 1,
          },
        }),
        row({
          type: "message",
          id: "m2",
          parentId: "m1",
          timestamp: "2026-10-11T00:00:01.000Z",
          message: {
            role: "user",
            content: [{ type: "text", text: "keep me" }],
            timestamp: 2,
          },
        }),
        row({
          type: "context_edit",
          id: "e1",
          parentId: "m2",
          timestamp: "2026-10-11T00:00:02.000Z",
          targetId: "m1",
          replacement: null,
        }),
      ],
    })

    const result = await recoverOwnedSessionFile({
      sessionId: "session-edit",
      userId: "user-1",
      sessionDir: dir,
    })
    expect(result.recovered).toBe(true)

    const manager = SessionManager.open(result.sessionFile!, dir)
    expect(manager.getEntries().map((entry) => entry.type)).toEqual([
      "message",
      "message",
      "context_edit",
    ])
    const contextText = JSON.stringify(manager.buildSessionContext().messages)
    expect(contextText).toContain("keep me")
    expect(contextText).not.toContain("secret draft")
  })
})
