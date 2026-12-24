import type { z } from "zod"

function noopOpenApi<T>(this: T): T {
  return this
}

export function extendZod(zod: typeof z) {
  if (!("openapi" in zod.ZodType.prototype)) {
    Object.defineProperty(zod.ZodType.prototype, "openapi", {
      value: noopOpenApi,
      writable: true,
      configurable: true,
    })
  }
}
