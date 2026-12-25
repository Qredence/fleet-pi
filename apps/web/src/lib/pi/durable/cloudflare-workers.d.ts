/**
 * Workers types for the Pi Durable owner only. The TanStack app tsconfig is
 * DOM plus Node, so this does not pull in `@cloudflare/workers-types`.
 */
declare module "cloudflare:workers" {
  export interface DurableObjectId {
    toString: () => string
    readonly name?: string
  }

  export interface DurableObjectState {
    readonly id: DurableObjectId
    readonly storage: {
      readonly sql: {
        exec: (
          query: string,
          ...bindings: Array<ArrayBuffer | string | number | null>
        ) => {
          toArray: () => Array<
            Record<string, ArrayBuffer | string | number | null>
          >
        }
      }
      transaction: <T>(closure: () => Promise<T>) => Promise<T>
      transactionSync: <T>(closure: () => T) => T
      get: <T>(key: string) => Promise<T | undefined>
      put: <T>(key: string, value: T) => Promise<void>
      delete: (key: string) => Promise<boolean>
      getCurrentBookmark: () => Promise<string>
      /** SQLite backend: atomically drops all SQL and KV data. */
      deleteAll: () => Promise<void>
    }
    blockConcurrencyWhile: <T>(callback: () => Promise<T>) => Promise<T>
    waitUntil: (promise: Promise<unknown>) => void
  }

  export class DurableObject<Env = unknown> {
    ctx: DurableObjectState
    env: Env
    constructor(ctx: DurableObjectState, env: Env)
  }

  export const env: {
    USER_PI_DURABLE: {
      getByName: (name: string) => {
        readonly id: { toString: () => string }
        fetch: (request: Request) => Promise<Response>
        seedPi12: () => Promise<void>
        schemaState: () => Promise<unknown>
        hasSleepingPoll: () => Promise<boolean>
        hasAnswered: () => Promise<boolean>
        disableFixtureSettings: () => Promise<void>
        enableFixtureVolume: () => Promise<void>
        copyPending: () => Promise<boolean>
        resumeCopy: () => Promise<void>
        reportSandboxNotReady: () => Promise<void>
        readFixtureVolume: (path: string) => Promise<string | undefined>
      }
    }
  }
}

declare module "cloudflare:test" {
  export const SELF: {
    fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
  }

  export function evictDurableObject(stub: {
    readonly id: unknown
  }): Promise<void>
}
