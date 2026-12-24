import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  CUSTOM_PROVIDER_ID_PREFIX,
  OCC_INSTANCE_ID_PREFIX,
} from "@workspace/pi-protocol/provider-catalog"

import { providersServerHandlers } from "../providers"

const {
  withAuthenticatedChatRequestMock,
  isChatAuthRequiredMock,
  getChatAuthSessionMock,
} = vi.hoisted(() => ({
  withAuthenticatedChatRequestMock: vi.fn(),
  isChatAuthRequiredMock: vi.fn(() => false),
  getChatAuthSessionMock: vi.fn(() => null),
}))

const {
  listLocalProviderInstancesWithApiKeyMock,
  getLocalProviderInstanceMock,
  removeLocalProviderInstanceMock,
  upsertLocalProviderInstanceMock,
  createLocalProviderInstanceMock,
  useLocalProviderStoreMock,
} = vi.hoisted(() => ({
  listLocalProviderInstancesWithApiKeyMock: vi.fn(() => []),
  getLocalProviderInstanceMock: vi.fn(),
  removeLocalProviderInstanceMock: vi.fn(),
  upsertLocalProviderInstanceMock: vi.fn(),
  createLocalProviderInstanceMock: vi.fn(),
  useLocalProviderStoreMock: vi.fn(() => true),
}))

const {
  listOccInstancesWithApiKeyMock,
  getOccInstanceByIdMock,
  removeOccInstanceMock,
  upsertOccInstanceMock,
  allocateOccInstanceIdMock,
  allocateCustomProviderIdMock,
} = vi.hoisted(() => ({
  listOccInstancesWithApiKeyMock: vi.fn(() => []),
  getOccInstanceByIdMock: vi.fn(),
  removeOccInstanceMock: vi.fn(),
  upsertOccInstanceMock: vi.fn(),
  allocateOccInstanceIdMock: vi.fn(
    () => `${OCC_INSTANCE_ID_PREFIX}my-endpoint`
  ),
  allocateCustomProviderIdMock: vi.fn(
    () => `${CUSTOM_PROVIDER_ID_PREFIX}my-endpoint`
  ),
}))

const { storeUserProviderApiKeyMock } = vi.hoisted(() => ({
  storeUserProviderApiKeyMock: vi.fn(),
}))

const {
  getProviderConfigStatusMock,
  hotReloadActiveRuntimesForUserMock,
  hotReloadProviderAuthForActiveRuntimesMock,
} = vi.hoisted(() => ({
  getProviderConfigStatusMock: vi.fn(() => []),
  hotReloadActiveRuntimesForUserMock: vi.fn(),
  hotReloadProviderAuthForActiveRuntimesMock: vi.fn(),
}))

vi.mock("@/lib/auth/chat-api-auth", () => ({
  withAuthenticatedChatRequest: withAuthenticatedChatRequestMock,
  isChatAuthRequired: isChatAuthRequiredMock,
  getChatAuthSession: getChatAuthSessionMock,
}))

const {
  isHostedDeploymentMock,
  withChatPostgresTransactionMock,
  loadPersistedProjectSettingsOverridesMock,
  saveProjectSettingsOverridesMock,
} = vi.hoisted(() => ({
  isHostedDeploymentMock: vi.fn(() => false),
  withChatPostgresTransactionMock: vi.fn(),
  loadPersistedProjectSettingsOverridesMock: vi.fn(() => Promise.resolve({})),
  saveProjectSettingsOverridesMock: vi.fn(() => Promise.resolve()),
}))

vi.mock("@/lib/deployment/environment", () => ({
  isHostedDeployment: isHostedDeploymentMock,
}))

vi.mock("@/lib/db/pi-session-mirror", () => ({
  withChatPostgresTransaction: withChatPostgresTransactionMock,
}))

vi.mock("@/lib/db/chat-postgres-guards", () => ({
  requireChatDatabaseOnHost: vi.fn(),
  requireEncryptionSecret: vi.fn(() => "test-encryption-secret-32-chars!!"),
}))

vi.mock("@/lib/pi/runtime/durable-project-settings", () => ({
  loadPersistedProjectSettingsOverrides:
    loadPersistedProjectSettingsOverridesMock,
}))

vi.mock("@/lib/pi/runtime/settings-bridge", () => ({
  saveProjectSettingsOverrides: saveProjectSettingsOverridesMock,
}))

// The loopback http policy and instance-usable checks branch on the deployed
// surface; pin it to local dev so the tests don't flip if FLEET_PI_DEPLOYMENT=cloudflare.
vi.mock("@/lib/pi/runtime/deployed-chat-runtime", () => ({
  isDeployedChatRuntimeSurface: () => false,
}))

vi.mock("@/lib/db/local-provider-instances", () => ({
  createLocalProviderInstance: createLocalProviderInstanceMock,
  getLocalProviderInstance: getLocalProviderInstanceMock,
  listLocalProviderInstancesWithApiKey:
    listLocalProviderInstancesWithApiKeyMock,
  removeLocalProviderInstance: removeLocalProviderInstanceMock,
  upsertLocalProviderInstance: upsertLocalProviderInstanceMock,
  useLocalProviderStore: useLocalProviderStoreMock,
}))

vi.mock("@/lib/db/occ-instances", () => ({
  allocateCustomProviderId: allocateCustomProviderIdMock,
  allocateOccInstanceId: allocateOccInstanceIdMock,
  getOccInstanceById: getOccInstanceByIdMock,
  listOccInstancesWithApiKey: listOccInstancesWithApiKeyMock,
  removeOccInstance: removeOccInstanceMock,
  upsertOccInstance: upsertOccInstanceMock,
}))

vi.mock("@/lib/db/user-providers", () => ({
  storeUserProviderApiKey: storeUserProviderApiKeyMock,
}))

vi.mock("@/lib/pi/runtime", () => ({
  getProviderConfigStatus: getProviderConfigStatusMock,
  hotReloadActiveRuntimesForUser: hotReloadActiveRuntimesForUserMock,
  hotReloadProviderAuthForActiveRuntimes:
    hotReloadProviderAuthForActiveRuntimesMock,
}))

vi.mock("@/lib/daytona/refresh-sandbox-credentials", () => ({
  refreshSandboxProviderCredentials: vi.fn(),
}))

vi.mock("@/lib/pi/runtime/remove-provider-bundle", () => ({
  removeProviderBundle: vi.fn(),
}))

vi.mock("@/lib/pi/runtime/provider-credential-bundle", () => ({
  isRemovableCredentialProvider: vi.fn(),
  resolveProviderCredentialBundle: vi.fn(() => ({
    providerIds: [],
    envVarNames: [],
  })),
}))

vi.mock("@/lib/pi/server", () => ({
  getErrorMessage: (error: unknown) =>
    error instanceof Error ? error.message : String(error),
}))

vi.mock("@/lib/app-runtime", () => ({
  resolveAppRuntimeContext: () => ({
    projectRoot: "/repo",
    workspaceRoot: "/repo/agent-workspace",
  }),
  getResponseStatus: () => 500,
}))

vi.mock("@/lib/pi/runtime/openai-chat-completions-provider", async () => {
  const url = await import("@/lib/pi/runtime/openai-chat-completions-url")
  return {
    assertSafeOpenAiCompatibleBaseUrl: url.assertSafeOpenAiCompatibleBaseUrl,
  }
})

const handlers = providersServerHandlers

let currentUserId: string | undefined

beforeEach(() => {
  currentUserId = undefined
  vi.clearAllMocks()
  withAuthenticatedChatRequestMock.mockImplementation(
    (
      _request: Request,
      handler: (ctx: { userId?: string }) => Promise<Response>
    ) => handler({ userId: currentUserId })
  )
  useLocalProviderStoreMock.mockReturnValue(true)
  isHostedDeploymentMock.mockReturnValue(false)
  loadPersistedProjectSettingsOverridesMock.mockResolvedValue({})
  saveProjectSettingsOverridesMock.mockResolvedValue(undefined)
  withChatPostgresTransactionMock.mockImplementation(
    async (
      callback: (client: { query: ReturnType<typeof vi.fn> }) => Promise<void>
    ) => {
      await callback({ query: vi.fn().mockResolvedValue({ rows: [] }) })
    }
  )
})

afterEach(() => {
  vi.clearAllMocks()
})

describe("POST /api/chat/providers with createOccInstance", () => {
  const postRequest = (body: Record<string, unknown>) =>
    new Request("http://localhost/api/chat/providers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })

  it("exposes the server handlers for the providers route", () => {
    expect(handlers.POST).toBeTypeOf("function")
    expect(handlers.DELETE).toBeTypeOf("function")
  })

  it("creates a local custom provider instance anonymously (no 400)", async () => {
    const response = await handlers.POST({
      request: postRequest({
        providerId: "custom",
        apiKey: "sk-test",
        baseUrl: "https://api.example.com/v1",
        displayName: "My Endpoint",
        createOccInstance: true,
        api: "openai-completions",
        models: ["gpt-compatible"],
      }),
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ success: true })
    expect(createLocalProviderInstanceMock).toHaveBeenCalledWith(
      undefined,
      {
        displayName: "My Endpoint",
        baseUrl: "https://api.example.com/v1",
        api: "openai-completions",
        modelIds: ["gpt-compatible"],
      },
      expect.any(Function),
      "sk-test"
    )
    expect(upsertLocalProviderInstanceMock).not.toHaveBeenCalled()
    expect(upsertOccInstanceMock).not.toHaveBeenCalled()
  })

  it("accepts a loopback http base URL for OCC-family providers in local dev", async () => {
    const response = await handlers.POST({
      request: postRequest({
        providerId: "custom",
        apiKey: "sk-test",
        baseUrl: "http://localhost:11434/v1",
        displayName: "Local LLM",
        createOccInstance: true,
        api: "openai-completions",
        models: ["llama-3.2"],
      }),
    })

    expect(response.status).toBe(200)
    expect(createLocalProviderInstanceMock).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({
        baseUrl: "http://localhost:11434/v1",
        api: "openai-completions",
      }),
      expect.any(Function),
      "sk-test"
    )
    expect(upsertLocalProviderInstanceMock).not.toHaveBeenCalled()
  })

  it("keeps the https-only rule for a loopback base URL on a non-OCC family", async () => {
    const response = await handlers.POST({
      request: postRequest({
        providerId: "custom",
        apiKey: "sk-test",
        baseUrl: "http://localhost:11434",
        displayName: "Local Claude",
        createOccInstance: true,
        api: "anthropic-messages",
        models: ["claude-compatible"],
      }),
    })

    expect(response.status).toBe(400)
    expect(createLocalProviderInstanceMock).not.toHaveBeenCalled()
    expect(upsertLocalProviderInstanceMock).not.toHaveBeenCalled()
  })

  it("routes to Postgres when the local store is not selected", async () => {
    currentUserId = "user-1"
    useLocalProviderStoreMock.mockReturnValue(false)

    const response = await handlers.POST({
      request: postRequest({
        providerId: "custom",
        apiKey: "sk-test",
        baseUrl: "https://api.example.com/v1",
        displayName: "My Endpoint",
        createOccInstance: true,
        api: "openai-completions",
        models: ["gpt-compatible"],
      }),
    })

    expect(response.status).toBe(200)
    expect(createLocalProviderInstanceMock).not.toHaveBeenCalled()
    expect(upsertLocalProviderInstanceMock).not.toHaveBeenCalled()
    expect(upsertOccInstanceMock).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({
        id: `${CUSTOM_PROVIDER_ID_PREFIX}my-endpoint`,
      }),
      "sk-test"
    )
  })

  it("creates a local custom provider without model ids", async () => {
    const response = await handlers.POST({
      request: postRequest({
        providerId: "custom",
        apiKey: "sk-test",
        baseUrl: "https://api.example.com/v1",
        displayName: "Discover Later",
        createOccInstance: true,
        api: "anthropic-messages",
      }),
    })

    expect(response.status).toBe(200)
    expect(createLocalProviderInstanceMock).toHaveBeenCalledWith(
      undefined,
      {
        displayName: "Discover Later",
        baseUrl: "https://api.example.com/v1",
        api: "anthropic-messages",
        modelIds: [],
      },
      expect.any(Function),
      "sk-test"
    )
  })

  it("still requires a model id for a named OpenAI Chat Completions instance", async () => {
    const response = await handlers.POST({
      request: postRequest({
        providerId: "openai-chat-completions",
        apiKey: "sk-test",
        baseUrl: "https://api.example.com/v1",
        displayName: "Named OCC",
        createOccInstance: true,
        api: "openai-completions",
      }),
    })

    expect(response.status).toBe(400)
    expect(createLocalProviderInstanceMock).not.toHaveBeenCalled()
  })

  it("updates an existing local instance in place (no new id allocation)", async () => {
    const existingId = `${CUSTOM_PROVIDER_ID_PREFIX}my-endpoint`
    const response = await handlers.POST({
      request: postRequest({
        providerId: existingId,
        apiKey: "sk-updated",
        baseUrl: "https://api.example.com/v2",
        displayName: "My Endpoint",
        api: "openai-completions",
        models: ["gpt-compatible", "another-model"],
      }),
    })

    expect(response.status).toBe(200)
    expect(createLocalProviderInstanceMock).not.toHaveBeenCalled()
    expect(upsertLocalProviderInstanceMock).toHaveBeenCalledWith(
      undefined,
      {
        displayName: "My Endpoint",
        baseUrl: "https://api.example.com/v2",
        api: "openai-completions",
        modelIds: ["gpt-compatible", "another-model"],
        id: existingId,
      },
      "sk-updated"
    )
    expect(upsertOccInstanceMock).not.toHaveBeenCalled()
  })
})

describe("DELETE /api/chat/providers for a local custom instance", () => {
  const deleteRequest = (providerId: string) =>
    new Request("http://localhost/api/chat/providers", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ providerId }),
    })

  it("removes an existing local instance", async () => {
    getLocalProviderInstanceMock.mockResolvedValue({
      id: `${CUSTOM_PROVIDER_ID_PREFIX}my-endpoint`,
      displayName: "My Endpoint",
      baseUrl: "https://api.example.com/v1",
      modelId: "gpt-compatible",
    })

    const response = await handlers.DELETE({
      request: deleteRequest(`${CUSTOM_PROVIDER_ID_PREFIX}my-endpoint`),
    })

    expect(response.status).toBe(200)
    expect(removeLocalProviderInstanceMock).toHaveBeenCalledWith(
      undefined,
      `${CUSTOM_PROVIDER_ID_PREFIX}my-endpoint`
    )
    expect(removeOccInstanceMock).not.toHaveBeenCalled()
  })

  it("cleans up defaultProvider, defaultModel, and enabledModels when deleting a custom or named OCC provider", async () => {
    const customId = `${CUSTOM_PROVIDER_ID_PREFIX}my-endpoint`
    getLocalProviderInstanceMock.mockResolvedValue({
      id: customId,
      displayName: "My Endpoint",
      baseUrl: "https://api.example.com/v1",
      modelId: "gpt-compatible",
    })
    loadPersistedProjectSettingsOverridesMock.mockResolvedValue({
      defaultProvider: customId,
      defaultModel: "gpt-compatible",
      enabledModels: [`${customId}/gpt-compatible`, "google/gemini-2.5-flash"],
    })

    const response = await handlers.DELETE({
      request: deleteRequest(customId),
    })

    expect(response.status).toBe(200)
    expect(saveProjectSettingsOverridesMock).toHaveBeenCalledWith(
      { projectRoot: "/repo", workspaceRoot: "/repo/agent-workspace" },
      { enabledModels: ["google/gemini-2.5-flash"] },
      { userId: undefined }
    )
  })

  it("batches hosted default OCC 3-row upsert into a single Postgres transaction", async () => {
    currentUserId = "user-1"
    isHostedDeploymentMock.mockReturnValue(true)
    useLocalProviderStoreMock.mockReturnValue(false)
    const queryMock = vi.fn().mockResolvedValue({ rows: [] })
    withChatPostgresTransactionMock.mockImplementation(
      async (
        callback: (client: { query: typeof queryMock }) => Promise<void>
      ) => {
        await callback({ query: queryMock })
      }
    )

    const response = await handlers.POST({
      request: new Request("http://localhost/api/chat/providers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          providerId: "openai-chat-completions",
          apiKey: "sk-occ",
          baseUrl: "https://api.example.com/v1",
          modelId: "my-model",
        }),
      }),
    })

    expect(response.status).toBe(200)
    expect(storeUserProviderApiKeyMock).not.toHaveBeenCalled()
    expect(withChatPostgresTransactionMock).toHaveBeenCalledTimes(1)
    expect(queryMock).toHaveBeenCalledTimes(1)
    const [sql, params] = queryMock.mock.calls[0] as [string, Array<unknown>]
    expect(sql).toContain("INSERT INTO pi_user_providers")
    expect(params).toContain("openai-chat-completions")
    expect(params).toContain("openai-chat-completions-base-url")
    expect(params).toContain("openai-chat-completions-model")
  })

  it("returns 400 for an unknown local instance", async () => {
    getLocalProviderInstanceMock.mockResolvedValue(null)

    const response = await handlers.DELETE({
      request: deleteRequest(`${CUSTOM_PROVIDER_ID_PREFIX}missing`),
    })

    expect(response.status).toBe(400)
    expect(removeLocalProviderInstanceMock).not.toHaveBeenCalled()
  })
})
