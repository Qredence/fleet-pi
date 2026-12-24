import { extendZodWithOpenApi } from "@asteasolutions/zod-to-openapi"

import type { z } from "zod"

export function extendZod(zod: typeof z) {
  extendZodWithOpenApi(zod)
}
