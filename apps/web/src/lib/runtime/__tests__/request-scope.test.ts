import { afterEach, describe, expect, it, vi } from "vitest"

import {
  bindWorkerCtx,
  bindWorkerEnv,
  isInRequestScope,
  onRequestScopeCleanup,
  readBoundWorkerCtx,
  readBoundWorkerEnv,
  requestScoped,
  runInRequestScope,
} from "../request-scope"

const KEY = Symbol("test-resource")

describe("request scope", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("is a no-op outside Cloudflare Workers (Node keeps singletons)", () => {
    runInRequestScope(() => {
      expect(isInRequestScope()).toBe(false)
      expect(requestScoped(KEY, () => ({}))).toBeUndefined()
    })
  })

  it("hands out one instance per Workers request", async () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" })
    let created = 0
    const create = () => ({ id: ++created })

    const [a1, a2] = await runInRequestScope(async () => {
      const first = requestScoped(KEY, create)
      await Promise.resolve()
      return [first, requestScoped(KEY, create)]
    })
    const b = runInRequestScope(() => requestScoped(KEY, create))

    expect(a1).toBe(a2)
    expect(b).not.toBe(a1)
    expect(created).toBe(2)
    expect(requestScoped(KEY, create)).toBeUndefined()
  })

  it("scopes bound worker env and ctx to the active request", () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" })
    const envA = { TAG: "a" }
    const ctxA = { exports: { UserPiDurable: { getByName: () => ({}) } } }
    const envB = { TAG: "b" }
    const ctxB = { exports: {} }

    runInRequestScope(() => {
      bindWorkerEnv(envA)
      bindWorkerCtx(ctxA)
      expect(readBoundWorkerEnv()).toBe(envA)
      expect(readBoundWorkerCtx()).toBe(ctxA)
    })

    runInRequestScope(() => {
      bindWorkerEnv(envB)
      bindWorkerCtx(ctxB)
      expect(readBoundWorkerEnv()).toBe(envB)
      expect(readBoundWorkerCtx()).toBe(ctxB)
    })

    expect(readBoundWorkerEnv()).toBeUndefined()
    expect(readBoundWorkerCtx()).toBeUndefined()
  })

  it("runs onRequestScopeCleanup hooks on completion and schedules via ctx.waitUntil", async () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" })
    const waitUntilCalls: Array<Promise<unknown>> = []
    const cleanup = vi.fn(async () => {
      await Promise.resolve()
    })
    const ctx = {
      waitUntil: vi.fn((promise: Promise<unknown>) => {
        waitUntilCalls.push(promise)
      }),
    }

    const result = await runInRequestScope(async () => {
      bindWorkerCtx(ctx)
      expect(onRequestScopeCleanup(cleanup)).toBe(true)
      expect(cleanup).not.toHaveBeenCalled()
      await Promise.resolve()
      return "ok"
    })

    expect(result).toBe("ok")
    expect(ctx.waitUntil).toHaveBeenCalledTimes(1)
    await Promise.all(waitUntilCalls)
    expect(cleanup).toHaveBeenCalledTimes(1)
  })
})
