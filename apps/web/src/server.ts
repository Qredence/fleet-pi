import handler from "@tanstack/react-start/server-entry"

import { enforceNamedEdgeRateLimit } from "@/lib/deployment/edge-rate-limit"
import {
  bindWorkerCtx,
  bindWorkerEnv,
  runInRequestScope,
} from "@/lib/runtime/request-scope"

/**
 * Wraps TanStack Start's handler so database pools are created per request.
 * Named rate limits run before chat or auth handlers.
 */
export default {
  async fetch(request: Request, ...rest: Array<unknown>) {
    const limited = await enforceNamedEdgeRateLimit({
      request,
      env: rest[0] instanceof Object ? rest[0] : undefined,
    })
    if (limited) return limited

    return runInRequestScope(async () => {
      bindWorkerEnv(rest[0])
      bindWorkerCtx(rest[1])
      return await (
        handler.fetch as (
          req: Request,
          ...args: Array<unknown>
        ) => Promise<Response>
      )(request, ...rest)
    })
  },
}
