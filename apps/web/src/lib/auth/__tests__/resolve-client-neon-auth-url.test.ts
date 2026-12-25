import { afterEach, describe, expect, it } from "vitest"

import {
  isLocalAnonymousAuthAllowed,
  resolveClientNeonAuthUrl,
} from "../auth-mode"

describe("resolveClientNeonAuthUrl", () => {
  const previousVite = import.meta.env.VITE_NEON_AUTH_URL
  const previousBetterAuth = process.env.BETTER_AUTH_URL
  const previousAppOrigin = import.meta.env.VITE_APP_ORIGIN

  afterEach(() => {
    import.meta.env.VITE_NEON_AUTH_URL = previousVite
    import.meta.env.VITE_APP_ORIGIN = previousAppOrigin
    restoreEnv("BETTER_AUTH_URL", previousBetterAuth)
  })

  it("returns absolute same-origin proxy URL when app origin is known", () => {
    import.meta.env.VITE_NEON_AUTH_URL =
      "https://ep-example.neonauth.aws.neon.tech/neondb/auth"
    process.env.BETTER_AUTH_URL = "https://fleet-pi-web.example.workers.dev"

    expect(resolveClientNeonAuthUrl()).toBe(
      "https://fleet-pi-web.example.workers.dev/api/auth"
    )
  })

  it("falls back to upstream Neon Auth URL when no app origin is available", () => {
    import.meta.env.VITE_NEON_AUTH_URL =
      "https://ep-example.neonauth.aws.neon.tech/neondb/auth"
    delete process.env.BETTER_AUTH_URL
    import.meta.env.VITE_APP_ORIGIN = ""

    expect(resolveClientNeonAuthUrl()).toBe(
      "https://ep-example.neonauth.aws.neon.tech/neondb/auth"
    )
  })

  it("returns empty when Neon Managed Auth is not enabled for the client", () => {
    import.meta.env.VITE_NEON_AUTH_URL = ""

    expect(resolveClientNeonAuthUrl()).toBe("")
  })

  it("disables local anonymous auth in browser bundles when VITE_NEON_AUTH_URL is set", () => {
    import.meta.env.VITE_NEON_AUTH_URL =
      "https://ep-example.neonauth.aws.neon.tech/neondb/auth"

    expect(isLocalAnonymousAuthAllowed({})).toBe(false)

    import.meta.env.VITE_NEON_AUTH_URL = ""
    expect(isLocalAnonymousAuthAllowed({})).toBe(true)
  })
})

function restoreEnv(name: string, value: string | undefined) {
  if (value === undefined) {
    delete process.env[name]
  } else {
    process.env[name] = value
  }
}
