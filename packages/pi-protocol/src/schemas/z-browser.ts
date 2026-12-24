import type { z } from "zod"

function noopOpenApi<T>(this: T): T {
  return this
}

export function extendZod(zod: typeof z) {
  if (!("openapi" in zod.ZodType.prototype)) {
    // Must be enumerable so Zod v4's `$constructor` copies `.openapi` onto
    // concrete schema instances (`z.enum`, `z.object`, `z.discriminatedUnion`).
    Object.defineProperty(zod.ZodType.prototype, "openapi", {
      value: noopOpenApi,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
}
