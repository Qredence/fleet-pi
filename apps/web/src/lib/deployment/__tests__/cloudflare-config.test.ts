import { describe, expect, it } from "vitest"

import config from "../../../../cloudflare.config"

describe("cloudflare.config", () => {
  it("disables workers.dev and previewUrls on production deploys", () => {
    const resolved = config({ isPreview: false, mode: "production" })
    expect(resolved.worker.workersDev).toBe(false)
    expect(resolved.worker.previewUrls).toBe(false)
    expect(resolved.worker.domains).toEqual([
      { hostname: "pi.qredence.ai", production: true, previews: false },
    ])
  })

  it("keeps previewUrls enabled and sets trust zone on preview builds", () => {
    const resolved = config({ isPreview: true, mode: "production" })
    expect(resolved.worker.workersDev).toBe(false)
    expect(resolved.worker.previewUrls).toBe(true)
    expect(resolved.worker.domains).toBeUndefined()
    expect(resolved.worker.env).toHaveProperty("FLEET_PI_DEPLOYMENT_TRUST_ZONE")
  })
})
