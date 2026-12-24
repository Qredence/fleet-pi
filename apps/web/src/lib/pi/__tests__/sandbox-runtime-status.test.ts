import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mockGetChatAuthBearerToken = vi.hoisted(() =>
  vi.fn<() => Promise<string | null>>()
)

vi.mock("@/lib/auth/use-auth", () => ({
  clearChatAuthBearerTokenCache: vi.fn(),
  getChatAuthBearerToken: mockGetChatAuthBearerToken,
}))

import { loadSandboxRuntimeStatus } from "../sandbox-runtime-status"

beforeEach(() => {
  mockGetChatAuthBearerToken.mockReset()
  mockGetChatAuthBearerToken.mockResolvedValue(null)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("loadSandboxRuntimeStatus", () => {
  it("maps a configured sandbox that is not ready", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          daytonaApiKeyConfigured: true,
          sandboxReady: false,
          volumeName: "fleet-pi-ws-user",
        }),
      })
    )

    await expect(loadSandboxRuntimeStatus()).resolves.toEqual({
      keyPresent: true,
      sandboxReady: false,
      volumeName: "fleet-pi-ws-user",
    })
  })

  it("attaches the Neon Auth bearer token through fetchJson", async () => {
    mockGetChatAuthBearerToken.mockResolvedValue("jwt-token-123")
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        daytonaApiKeyConfigured: true,
        sandboxReady: true,
        volumeName: "fleet-pi-ws-hosted",
      }),
    })
    vi.stubGlobal("fetch", fetchMock)

    await expect(loadSandboxRuntimeStatus()).resolves.toEqual({
      keyPresent: true,
      sandboxReady: true,
      volumeName: "fleet-pi-ws-hosted",
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe("/api/sandbox/settings")
    expect(new Headers(init.headers).get("Authorization")).toBe(
      "Bearer jwt-token-123"
    )
  })

  it("returns null when the response is not ok", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        text: async () => "Unauthorized",
      })
    )

    await expect(loadSandboxRuntimeStatus()).resolves.toBeNull()
  })

  it("returns null when the volume name is missing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          daytonaApiKeyConfigured: true,
          sandboxReady: true,
        }),
      })
    )

    await expect(loadSandboxRuntimeStatus()).resolves.toBeNull()
  })
})
