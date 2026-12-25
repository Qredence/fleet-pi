import {
  readBoundWorkerCtx,
  readBoundWorkerEnv,
} from "../../runtime/request-scope"

export type DurableNamespace = {
  getByName: (name: string) => {
    fetch: (input: Request) => Promise<Response>
  }
}

function isDurableNamespace(value: unknown): value is DurableNamespace {
  if (!value || (typeof value !== "object" && typeof value !== "function")) {
    return false
  }
  return "getByName" in value && typeof value.getByName === "function"
}

/**
 * The `UserPiDurable` namespace: prefers `ctx.exports.UserPiDurable` so
 * `cloudflare.config.ts` Previews stay isolated from production, then falls
 * back to `env.USER_PI_DURABLE` (used by `vitest.workers.config.ts`).
 */
export function readDurableNamespace(): DurableNamespace | undefined {
  const ctx = readBoundWorkerCtx()
  if (
    ctx &&
    "exports" in ctx &&
    ctx.exports &&
    typeof ctx.exports === "object" &&
    "UserPiDurable" in ctx.exports
  ) {
    const exported = ctx.exports.UserPiDurable
    if (isDurableNamespace(exported)) return exported
  }

  const env = readBoundWorkerEnv()
  if (!env || !("USER_PI_DURABLE" in env)) return undefined
  const binding = env.USER_PI_DURABLE
  return isDurableNamespace(binding) ? binding : undefined
}
