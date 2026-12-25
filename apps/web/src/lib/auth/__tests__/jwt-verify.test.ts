import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("jose", () => ({
  createRemoteJWKSet: vi.fn(() => ({})),
  jwtVerify: vi.fn(),
}))

describe("verifyNeonAuthAccessToken", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("fails closed when Managed Auth is on but issuer cannot be resolved", async () => {
    const { jwtVerify } = await import("jose")
    const { verifyNeonAuthAccessToken } = await import("../jwt-verify")

    await expect(
      verifyNeonAuthAccessToken("token", {
        // Truthy Managed Auth signal that cannot yield a URL origin.
        NEON_AUTH_BASE_URL: "not-a-valid-url",
        NEON_AUTH_JWKS_URL: "https://auth.example/.well-known/jwks.json",
      })
    ).resolves.toBeNull()

    expect(jwtVerify).not.toHaveBeenCalled()
  })

  it.each([
    {
      surface: "worker",
      env: {
        FLEET_PI_DEPLOYMENT: "cloudflare",
        NEON_AUTH_BASE_URL: "https://auth.example/neondb/auth",
        NEON_AUTH_JWKS_URL: "https://auth.example/.well-known/jwks.json",
      },
    },
    {
      surface: "function",
      env: {
        NEON_AUTH_URL: "https://auth.example/neondb/auth",
        NEON_AUTH_JWKS_URL: "https://auth.example/.well-known/jwks.json",
      },
    },
  ])(
    "rejects a token on the $surface when NEON_AUTH_ISSUER is unset",
    async ({ env }) => {
      const { jwtVerify } = await import("jose")
      const { verifyNeonAuthAccessToken } = await import("../jwt-verify")

      await expect(verifyNeonAuthAccessToken("token", env)).resolves.toBeNull()
      expect(jwtVerify).not.toHaveBeenCalled()
    }
  )

  it("accepts the Neon Auth origin alongside the base URL when NEON_AUTH_ISSUER matches NEON_AUTH_BASE_URL", async () => {
    const { jwtVerify } = await import("jose")
    vi.mocked(jwtVerify).mockResolvedValueOnce({
      payload: { sub: "user-123", email: "user@example.com" },
    } as never)

    const { verifyNeonAuthAccessToken } = await import("../jwt-verify")
    await expect(
      verifyNeonAuthAccessToken("jwt-token", {
        NEON_AUTH_BASE_URL:
          "https://ep-demo.neonauth.c-6.us-east-2.aws.neon.tech/neondb/auth",
        NEON_AUTH_ISSUER:
          "https://ep-demo.neonauth.c-6.us-east-2.aws.neon.tech/neondb/auth",
        NEON_AUTH_JWKS_URL:
          "https://ep-demo.neonauth.c-6.us-east-2.aws.neon.tech/neondb/auth/.well-known/jwks.json",
      })
    ).resolves.toEqual({ sub: "user-123", email: "user@example.com" })

    expect(jwtVerify).toHaveBeenCalledWith("jwt-token", expect.anything(), {
      issuer: [
        "https://ep-demo.neonauth.c-6.us-east-2.aws.neon.tech/neondb/auth",
        "https://ep-demo.neonauth.c-6.us-east-2.aws.neon.tech",
      ],
      audience: undefined,
    })
  })

  it("keeps NEON_AUTH_ISSUER pinned strictly when it is already an origin or differs from NEON_AUTH_BASE_URL", async () => {
    const { jwtVerify } = await import("jose")
    vi.mocked(jwtVerify).mockResolvedValueOnce({
      payload: { sub: "user-456" },
    } as never)

    const { verifyNeonAuthAccessToken } = await import("../jwt-verify")
    await expect(
      verifyNeonAuthAccessToken("jwt-token", {
        NEON_AUTH_BASE_URL:
          "https://ep-demo.neonauth.c-6.us-east-2.aws.neon.tech/neondb/auth",
        NEON_AUTH_ISSUER:
          "https://ep-demo.neonauth.c-6.us-east-2.aws.neon.tech",
        NEON_AUTH_JWKS_URL:
          "https://ep-demo.neonauth.c-6.us-east-2.aws.neon.tech/neondb/auth/.well-known/jwks.json",
      })
    ).resolves.toEqual({ sub: "user-456", email: undefined })

    expect(jwtVerify).toHaveBeenCalledWith("jwt-token", expect.anything(), {
      issuer: "https://ep-demo.neonauth.c-6.us-east-2.aws.neon.tech",
      audience: undefined,
    })
  })
})
