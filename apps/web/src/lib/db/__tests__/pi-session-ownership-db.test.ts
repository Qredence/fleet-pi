import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { bindWorkerCtx, runInRequestScope } from "../../runtime/request-scope"
import {
  assertChatRuntimeRole,
  getChatPostgresPool,
  isUserScopedEphemeralSessionFile,
  resetChatRuntimeRoleCheckForTests,
  verifyRunOwnership,
  verifySessionOwnership,
} from "../pi-session-ownership-db"

const poolQuery = vi.hoisted(() => vi.fn())
const poolEnd = vi.hoisted(() => vi.fn(() => Promise.resolve()))
const clientRelease = vi.hoisted(() => vi.fn())
const poolConnect = vi.hoisted(() =>
  vi.fn(async () => ({
    query: poolQuery,
    release: clientRelease,
  }))
)
const poolConstructor = vi.hoisted(() => vi.fn())
const existsSync = vi.hoisted(() => vi.fn(() => false))

vi.mock("node:fs", () => ({
  existsSync,
  statSync: vi.fn(() => ({ isFile: () => true })),
}))

vi.mock("@neondatabase/serverless", () => ({
  Pool: class MockPool {
    constructor(options?: unknown) {
      poolConstructor(options)
      this.options = { max: 5 }
    }
    connect = poolConnect
    query = poolQuery
    end = poolEnd
    options: { max: number }
    idleCount = 0
  },
}))

const originalHosted = process.env.FLEET_PI_DEPLOYMENT
const originalChatUrl = process.env.FLEET_PI_CHAT_DATABASE_URL

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  if (originalHosted === undefined) {
    delete process.env.FLEET_PI_DEPLOYMENT
  } else {
    process.env.FLEET_PI_DEPLOYMENT = originalHosted
  }
  if (originalChatUrl === undefined) {
    delete process.env.FLEET_PI_CHAT_DATABASE_URL
  } else {
    process.env.FLEET_PI_CHAT_DATABASE_URL = originalChatUrl
  }
})

describe("pi-session-ownership-db", () => {
  beforeEach(() => {
    process.env.FLEET_PI_CHAT_DATABASE_URL = "postgres://example"
    resetChatRuntimeRoleCheckForTests()
    poolQuery.mockReset()
    poolEnd.mockReset()
    poolEnd.mockResolvedValue(undefined)
    poolConnect.mockClear()
    clientRelease.mockClear()
    existsSync.mockReset()
    existsSync.mockReturnValue(false)
    poolQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("rolbypassrls")) {
        return {
          rows: [
            {
              rolname: "fleet_pi_app",
              rolbypassrls: false,
              rolsuper: false,
            },
          ],
        }
      }
      return { rows: [] }
    })
  })

  it("verifyRunOwnership returns true when mirror row exists under RLS", async () => {
    poolQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("rolbypassrls")) {
        return {
          rows: [
            {
              rolname: "fleet_pi_app",
              rolbypassrls: false,
              rolsuper: false,
            },
          ],
        }
      }
      if (sql.includes("FROM pi_runs")) {
        return { rows: [{ id: "run-1" }] }
      }
      return { rows: [] }
    })

    await expect(verifyRunOwnership("run-1", "user-1")).resolves.toBe(true)
    expect(poolConnect).toHaveBeenCalled()
  })

  it("verifyRunOwnership fails closed on Cloudflare when lookup fails", async () => {
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    poolConnect.mockRejectedValueOnce(new Error("db down"))

    await expect(verifyRunOwnership("run-1", "user-1")).resolves.toBe(false)
  })

  it("verifySessionOwnership denies missing mirror rows without user-scoped JSONL", async () => {
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    poolQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("rolbypassrls")) {
        return {
          rows: [
            {
              rolname: "fleet_pi_app",
              rolbypassrls: false,
              rolsuper: false,
            },
          ],
        }
      }
      return { rows: [{ status: "missing" }] }
    })

    await expect(
      verifySessionOwnership("session-1", "user-1", {
        sessionFile: "/tmp/.fleet/sessions/user-1/session.jsonl",
      })
    ).resolves.toBe(false)
  })

  it("verifySessionOwnership allows missing mirror rows when user-scoped JSONL exists", async () => {
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    existsSync.mockReturnValue(true)
    poolQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("rolbypassrls")) {
        return {
          rows: [
            {
              rolname: "fleet_pi_app",
              rolbypassrls: false,
              rolsuper: false,
            },
          ],
        }
      }
      return { rows: [{ status: "missing" }] }
    })

    await expect(
      verifySessionOwnership("session-1", "user-1", {
        sessionFile: "/tmp/.fleet/sessions/user-1/session.jsonl",
      })
    ).resolves.toBe(true)
  })

  it("verifySessionOwnership denies deleted mirror rows even when JSONL exists", async () => {
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"
    existsSync.mockReturnValue(true)
    poolQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("rolbypassrls")) {
        return {
          rows: [
            {
              rolname: "fleet_pi_app",
              rolbypassrls: false,
              rolsuper: false,
            },
          ],
        }
      }
      return { rows: [{ status: "deleted" }] }
    })

    await expect(
      verifySessionOwnership("session-1", "user-1", {
        sessionFile: "/tmp/.fleet/sessions/user-1/session.jsonl",
      })
    ).resolves.toBe(false)
  })

  it("isUserScopedEphemeralSessionFile rejects paths outside the user session dir", () => {
    expect(
      isUserScopedEphemeralSessionFile(
        "/tmp/.fleet/sessions/other-user/session.jsonl",
        "user-1"
      )
    ).toBe(false)
  })

  it("isUserScopedEphemeralSessionFile rejects the user session directory itself", () => {
    expect(
      isUserScopedEphemeralSessionFile("/tmp/.fleet/sessions/user-1", "user-1")
    ).toBe(false)
  })

  it("isUserScopedEphemeralSessionFile rejects non-jsonl paths", () => {
    existsSync.mockReturnValue(true)
    expect(
      isUserScopedEphemeralSessionFile(
        "/tmp/.fleet/sessions/user-1/notes.txt",
        "user-1"
      )
    ).toBe(false)
  })

  it("getChatPostgresPool reuses the same resident pool instance", () => {
    const poolA = getChatPostgresPool()
    const poolB = getChatPostgresPool()

    expect(poolA).toBeDefined()
    // Resident module-scope pool: no teardown scheduled, same instance reused.
    expect(poolB).toBe(poolA)
  })

  it("ends request-scoped pools via ctx.waitUntil when a Workers request finishes", async () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" })
    const waitUntilPromises: Array<Promise<unknown>> = []
    const ctx = {
      waitUntil: vi.fn((promise: Promise<unknown>) => {
        waitUntilPromises.push(promise)
      }),
    }

    await runInRequestScope(async () => {
      bindWorkerCtx(ctx)
      const p1 = getChatPostgresPool()
      const p2 = getChatPostgresPool()
      expect(p1).toBeDefined()
      expect(p2).toBe(p1)
      expect(poolEnd).not.toHaveBeenCalled()
    })

    expect(ctx.waitUntil).toHaveBeenCalledTimes(1)
    await Promise.all(waitUntilPromises)
    expect(poolEnd).toHaveBeenCalledTimes(1)
  })

  it("does not share an in-flight chatRuntimeRoleCheck promise across concurrent Workers requests", async () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" })
    process.env.FLEET_PI_DEPLOYMENT = "cloudflare"

    const resolvers: Array<() => void> = []
    const makePool = () => ({
      query: vi.fn(
        () =>
          new Promise<{ rows: Array<Record<string, unknown>> }>((resolve) => {
            resolvers.push(() =>
              resolve({
                rows: [
                  {
                    rolname: "fleet_pi_app",
                    rolbypassrls: false,
                    rolsuper: false,
                  },
                ],
              })
            )
          })
      ),
    })

    const poolA = makePool()
    const poolB = makePool()
    const reqA = runInRequestScope(() => assertChatRuntimeRole(poolA as never))
    const reqB = runInRequestScope(() => assertChatRuntimeRole(poolB as never))

    expect(poolA.query).toHaveBeenCalledTimes(1)
    expect(poolB.query).toHaveBeenCalledTimes(1)

    for (const resolve of resolvers) resolve()
    await Promise.all([reqA, reqB])

    // Subsequent requests in the same isolate reuse the verified marker with 0 queries.
    const poolC = makePool()
    await runInRequestScope(() => assertChatRuntimeRole(poolC as never))
    expect(poolC.query).not.toHaveBeenCalled()
  })
})
