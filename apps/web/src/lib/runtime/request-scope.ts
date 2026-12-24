import { AsyncLocalStorage } from "node:async_hooks"

/**
 * Per-request resource scope for Cloudflare Workers.
 *
 * Workers forbid sharing I/O objects (sockets, WebSockets, streams) between
 * requests: a module-scope Neon `Pool` created while serving request A hangs
 * or throws when request B reuses it. The Worker entry (src/server.ts) wraps
 * every request in `runInRequestScope`, and `requestScoped` hands out one
 * instance per request there. Outside a scope (Node, Cloudflare, tests) the
 * caller keeps its module-level singleton.
 */
const requestScope = new AsyncLocalStorage<Map<symbol, unknown>>()
const workerEnvKey = Symbol.for("fleet-pi.worker-env")
const workerCtxKey = Symbol.for("fleet-pi.worker-ctx")
const cleanupFnsKey = Symbol.for("fleet-pi.request-scope-cleanups")

type RequestScopeCleanup = () => void | Promise<void>

/** True inside the Cloudflare Workers runtime (workerd). */
export function isCloudflareWorkersRuntime(): boolean {
  return (
    typeof navigator !== "undefined" &&
    navigator.userAgent === "Cloudflare-Workers"
  )
}

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    "then" in value &&
    typeof (value as { then?: unknown }).then === "function"
  )
}

function flushRequestScopeCleanups(store: Map<symbol, unknown>): void {
  const cleanups = store.get(cleanupFnsKey) as
    | Array<RequestScopeCleanup>
    | undefined
  const ctx = store.get(workerCtxKey) as
    | { waitUntil?: (promise: Promise<unknown>) => void }
    | undefined
  // Clear scoped resources so late async tasks in the same ALS context cannot
  // observe a closed pool or stale per-request cache.
  store.clear()
  if (!cleanups || cleanups.length === 0) return

  const runAll = Promise.allSettled(
    cleanups.map((cleanup) => Promise.resolve().then(() => cleanup()))
  ).then(() => undefined)

  if (typeof ctx?.waitUntil === "function") {
    ctx.waitUntil(runAll)
  } else {
    void runAll
  }
}

/**
 * Registers a cleanup hook to run when the current request scope completes.
 * On Workers, async cleanups (e.g. closing Neon WebSocket pools) are scheduled
 * via `ctx.waitUntil(...)` when the execution context is bound.
 */
export function onRequestScopeCleanup(cleanup: RequestScopeCleanup): boolean {
  const store = requestScope.getStore()
  if (!store) return false
  let cleanups = store.get(cleanupFnsKey) as
    | Array<RequestScopeCleanup>
    | undefined
  if (!cleanups) {
    cleanups = []
    store.set(cleanupFnsKey, cleanups)
  }
  cleanups.push(cleanup)
  return true
}

/** Scope only on Workers; Node keeps its resident module-level pools. */
export function runInRequestScope<T>(fn: () => T): T {
  if (!isCloudflareWorkersRuntime()) return fn()
  const store = new Map<symbol, unknown>()
  return requestScope.run(store, () => {
    let result: T
    try {
      result = fn()
    } catch (error) {
      flushRequestScopeCleanups(store)
      throw error
    }
    if (isPromiseLike(result)) {
      return Promise.resolve(result).finally(() => {
        flushRequestScopeCleanups(store)
      }) as T
    }
    flushRequestScopeCleanups(store)
    return result
  })
}

export function isInRequestScope(): boolean {
  return requestScope.getStore() !== undefined
}

export function bindWorkerEnv(env: unknown): void {
  if (!env || typeof env !== "object") return
  requestScope.getStore()?.set(workerEnvKey, env)
}

export function readBoundWorkerEnv():
  | (object & Record<string, unknown>)
  | undefined {
  const value = requestScope.getStore()?.get(workerEnvKey)
  if (value && typeof value === "object") {
    return value as object & Record<string, unknown>
  }
  return undefined
}

export function bindWorkerCtx(ctx: unknown): void {
  if (!ctx || typeof ctx !== "object") return
  requestScope.getStore()?.set(workerCtxKey, ctx)
}

export function readBoundWorkerCtx():
  | (object & Record<string, unknown>)
  | undefined {
  const value = requestScope.getStore()?.get(workerCtxKey)
  if (value && typeof value === "object") {
    return value as object & Record<string, unknown>
  }
  return undefined
}

/** One `create()` result per request when in a request scope, else undefined. */
export function requestScoped<T>(key: symbol, create: () => T): T | undefined {
  const store = requestScope.getStore()
  if (!store) return undefined
  if (!store.has(key)) store.set(key, create())
  return store.get(key) as T
}
