import { beforeEach, describe, expect, it, vi } from "vitest"

import { RESOURCE_CACHE_PREFIX } from "../../daytona/resource-cache-path"
import {
  applyModelSelection,
  loadChatModels,
  loadChatResources,
  resolveModelSelection,
} from "../runtime"

const mocks = vi.hoisted(() => ({
  applyWorkspaceResourceMetadata: vi.fn(
    (_projectRoot: string, _settings: unknown, resource: unknown) => resource
  ),
  collectDiagnostics: vi.fn(() => ["runtime diagnostic"]),
  collectResourceExpectationDiagnostics: vi.fn(() => [
    "resource expectation diagnostic",
  ]),
  createSessionServices: vi.fn(),
  listLocalProviderInstances: vi.fn(
    async (): Promise<Array<{ id: string; modelIds?: Array<string> }>> => []
  ),
  listOccInstances: vi.fn(
    async (): Promise<
      Array<{
        id: string
        displayName: string
        baseUrl: string
        api?: string
        modelIds?: Array<string>
        modelId?: string
      }>
    > => []
  ),
  loadWorkspaceResourceOverlay: vi.fn(() => ({
    packages: [{ name: "pi-web-access", path: "agent-workspace/pi/packages" }],
    extensions: [],
  })),
  mergeResourceInfo: vi.fn(
    (
      _projectRoot: string,
      runtimeResources: Array<unknown>,
      workspaceResources: Array<unknown> = []
    ) => [...runtimeResources, ...workspaceResources]
  ),
  readWorkspacePiSettings: vi.fn(() => ({ packages: ["npm:pi-web-access"] })),
  resolveDefaultModelSelection: vi.fn(() => ({
    defaultProvider: "google",
    defaultModel: "gemini-3.5-flash",
  })),
  useLocalProviderStore: vi.fn(() => false),
}))

vi.mock("../resource-expectations", () => ({
  collectResourceExpectationDiagnostics:
    mocks.collectResourceExpectationDiagnostics,
}))

vi.mock("../runtime/session-factory", () => ({
  createSessionServices: mocks.createSessionServices,
  applyRuntimeAuth: vi.fn(),
}))

vi.mock("../runtime/diagnostics", () => ({
  collectDiagnostics: mocks.collectDiagnostics,
  resolveDefaultModelSelection: mocks.resolveDefaultModelSelection,
}))

vi.mock("@/lib/db/occ-instances", () => ({
  listOccInstances: mocks.listOccInstances,
}))

vi.mock("@/lib/db/local-provider-instances", () => ({
  listLocalProviderInstances: mocks.listLocalProviderInstances,
  useLocalProviderStore: mocks.useLocalProviderStore,
}))

vi.mock("../workspace-resource-catalog", () => ({
  applyWorkspaceResourceMetadata: mocks.applyWorkspaceResourceMetadata,
  loadWorkspaceResourceOverlay: mocks.loadWorkspaceResourceOverlay,
  mergeResourceInfo: mocks.mergeResourceInfo,
  readWorkspacePiSettings: mocks.readWorkspacePiSettings,
}))

function createModel(provider: string, id: string, extra = {}) {
  return {
    provider,
    id,
    name: `${provider} ${id}`,
    input: ["text"],
    reasoning: false,
    ...extra,
  }
}

type FakeModel = ReturnType<typeof createModel>

function createServices({
  all,
  available = all,
  defaultThinkingLevel = "medium",
  enabledModels,
}: {
  all?: Array<FakeModel>
  available?: Array<FakeModel>
  defaultThinkingLevel?: string
  enabledModels?: Array<string>
} = {}) {
  const models = all ?? [createModel("google", "gemini-3.5-flash")]
  const availableModels = available ?? models

  return {
    modelRuntime: {
      find: vi.fn((provider: string, id: string) =>
        models.find((model) => model.provider === provider && model.id === id)
      ),
      getModel: vi.fn((provider: string, id: string) =>
        models.find((model) => model.provider === provider && model.id === id)
      ),
      getModels: vi.fn((provider?: string) =>
        provider
          ? models.filter((model) => model.provider === provider)
          : models
      ),
      getAvailable: vi.fn(async () => availableModels),
      getAvailableSnapshot: vi.fn(() => availableModels),
    },
    resourceLoader: {
      getAgentsFiles: vi.fn(() => ({
        agentsFiles: [{ path: "/repo/AGENTS.md" }],
      })),
      getExtensions: vi.fn(() => ({
        extensions: [
          {
            path: "/repo/.pi/extensions/project-inventory.ts",
            resolvedPath: "/repo/.pi/extensions/project-inventory.ts",
            sourceInfo: { source: "project" },
          },
          {
            path: "/repo/.pi/extensions/vendor/subagents/index.ts",
            resolvedPath: "/repo/.pi/extensions/vendor/subagents/index.ts",
          },
        ],
      })),
      getPrompts: vi.fn(() => ({
        prompts: [
          {
            name: "starter-prompt",
            description: "Prompt",
            filePath: "/repo/.pi/prompts/starter.md",
            argumentHint: "topic",
            sourceInfo: { source: "project" },
          },
        ],
      })),
      getSkills: vi.fn(() => ({
        skills: [
          {
            name: "starter-skill",
            description: "Skill",
            filePath: "/repo/.pi/skills/starter/SKILL.md",
            sourceInfo: { source: "project" },
          },
        ],
      })),
      getThemes: vi.fn(() => ({
        themes: [
          {
            id: "night",
            path: "/repo/.pi/themes/night.json",
          },
        ],
      })),
    },
    settingsManager: {
      getDefaultProvider: vi.fn(() => "google"),
      getDefaultModel: vi.fn(() => "gemini-3.5-flash"),
      getDefaultThinkingLevel: vi.fn(() => defaultThinkingLevel),
      getEnabledModels: vi.fn(() => enabledModels),
      getEnableSkillCommands: vi.fn(() => true),
    },
    diagnostics: [],
  }
}

describe("server catalog", () => {
  it("returns portable workspace paths for sandbox resources", async () => {
    const services = createServices({ all: [], available: [] })
    services.resourceLoader.getSkills.mockReturnValue({
      skills: [
        {
          name: "private-skill",
          description: "Private",
          filePath: `${RESOURCE_CACHE_PREFIX}ABC123/pi/skills/private/SKILL.md`,
          sourceInfo: { source: "local" },
        },
      ],
    })
    mocks.createSessionServices.mockResolvedValue(services)
    const response = await loadChatResources(
      { projectRoot: "/repo" } as never,
      { userId: "a" }
    )
    expect(response.skills[0]).toMatchObject({
      path: "agent-workspace/pi/skills/private/SKILL.md",
      workspacePath: "agent-workspace/pi/skills/private/SKILL.md",
      source: "workspace",
      installedInWorkspace: true,
    })
  })
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.resolveDefaultModelSelection.mockReturnValue({
      defaultProvider: "google",
      defaultModel: "gemini-3.5-flash",
    })
    mocks.listOccInstances.mockResolvedValue([])
    mocks.listLocalProviderInstances.mockResolvedValue([])
    mocks.useLocalProviderStore.mockReturnValue(false)
  })

  it("lists only app-added models and applies default thinking metadata", async () => {
    const services = createServices({
      all: [
        createModel("openai-chat-completions", "deepseek-v4-flash-free", {
          contextWindow: 1000,
          maxTokens: 200,
        }),
        createModel("openai", "gpt-5"),
      ],
      available: [
        createModel("openai-chat-completions", "deepseek-v4-flash-free", {
          contextWindow: 1000,
          maxTokens: 200,
        }),
      ],
    })
    mocks.resolveDefaultModelSelection.mockReturnValue({
      defaultProvider: "openai-chat-completions",
      defaultModel: "deepseek-v4-flash-free",
    })
    mocks.createSessionServices.mockResolvedValue(services)

    const response = await loadChatModels({ projectRoot: "/repo" } as never)

    expect(response.selectedModelKey).toBe(
      "openai-chat-completions/deepseek-v4-flash-free"
    )
    expect(response.models).toEqual([
      expect.objectContaining({
        key: "openai-chat-completions/deepseek-v4-flash-free",
        available: true,
        contextWindow: 1000,
        maxTokens: 200,
        defaultThinkingLevel: "medium",
      }),
    ])
    expect(response.diagnostics).toEqual(["runtime diagnostic"])
  })

  it("selects OpenAI Chat Completions when configured default provider is stale openai", async () => {
    mocks.resolveDefaultModelSelection.mockReturnValue({
      defaultProvider: "openai",
      defaultModel: "deepseek-v4-flash-free",
    })
    mocks.createSessionServices.mockResolvedValue(
      createServices({
        all: [
          createModel("openai", "deepseek-v4-flash-free"),
          createModel("openai-chat-completions", "deepseek-v4-flash-free"),
        ],
        available: [
          createModel("openai-chat-completions", "deepseek-v4-flash-free"),
        ],
        enabledModels: ["openai-chat-completions/deepseek-v4-flash-free"],
      })
    )

    const response = await loadChatModels({ projectRoot: "/repo" } as never)

    expect(response.selectedModelKey).toBe(
      "openai-chat-completions/deepseek-v4-flash-free"
    )
    expect(response.models).toHaveLength(1)
    expect(response.models[0]).toMatchObject({
      provider: "openai-chat-completions",
      available: true,
    })
  })

  it("resolves structured selections to an available provider with the same model id", () => {
    const occModel = createModel(
      "openai-chat-completions",
      "deepseek-v4-flash-free"
    )
    const services = createServices({
      all: [createModel("openai", "deepseek-v4-flash-free"), occModel],
      available: [occModel],
    })

    expect(
      resolveModelSelection(services as never, {
        provider: "openai",
        id: "deepseek-v4-flash-free",
      }).model
    ).toBe(occModel)
  })

  it("does not remap google selections to openai-chat-completions with the same model id", () => {
    const googleModel = createModel("google", "gemini-3.5-flash")
    const occModel = createModel("openai-chat-completions", "gemini-3.5-flash")
    const services = createServices({
      all: [googleModel, occModel],
      available: [occModel],
    })

    expect(
      resolveModelSelection(services as never, {
        provider: "google",
        id: "gemini-3.5-flash",
      }).model
    ).toBe(googleModel)
  })

  it("prepends the configured default when the enabled scope has no added models", async () => {
    mocks.resolveDefaultModelSelection.mockReturnValue({
      defaultProvider: "google",
      defaultModel: "gemini-missing",
    })
    mocks.createSessionServices.mockResolvedValue(
      createServices({
        all: [createModel("openai", "gpt-5")],
        available: [],
        defaultThinkingLevel: "invalid",
      })
    )

    const response = await loadChatModels({ projectRoot: "/repo" } as never)

    expect(response.selectedModelKey).toBe("google/gemini-missing")
    expect(response.models).toEqual([
      expect.objectContaining({
        key: "google/gemini-missing",
        provider: "google",
        id: "gemini-missing",
        available: false,
        defaultThinkingLevel: undefined,
      }),
    ])
  })

  it("resolves legacy and structured Bedrock selections through regional aliases", () => {
    const bedrockModel = createModel(
      "amazon-bedrock",
      "us.anthropic.claude-sonnet-4-5"
    )
    const services = createServices({
      all: [bedrockModel],
      available: [bedrockModel],
    })

    expect(
      resolveModelSelection(
        services as never,
        "us.anthropic.claude-sonnet-4-5[thinking]"
      ).model
    ).toBe(bedrockModel)
    expect(
      resolveModelSelection(services as never, {
        provider: "amazon-bedrock",
        id: "anthropic.claude-sonnet-4-5",
        thinkingLevel: "high",
      }).thinkingLevel
    ).toBe("high")
  })

  it("rejects disabled remapped and reused models before prompting", async () => {
    const model = createModel("openai-chat-completions", "demo")
    const services = createServices({
      all: [model],
      available: [model],
      enabledModels: ["openai/demo"],
    })
    const session = { model, setModel: vi.fn() }
    expect(() =>
      resolveModelSelection(services as never, {
        provider: "openai",
        id: "demo",
      })
    ).toThrow(/enabled model/)
    await expect(
      applyModelSelection({ services, session } as never)
    ).rejects.toThrow(/enabled model/)
    expect(session.setModel).not.toHaveBeenCalled()
  })

  it("applies selected models and thinking levels to an active runtime", async () => {
    const originalModel = createModel("google", "gemini-3.5-flash")
    const nextModel = createModel("openai", "gpt-5")
    const services = createServices({
      all: [originalModel, nextModel],
      available: [originalModel, nextModel],
    })
    const runtime = {
      services,
      session: {
        model: originalModel,
        setModel: vi.fn(),
        setThinkingLevel: vi.fn(),
      },
    }

    await applyModelSelection(runtime as never, {
      provider: "openai",
      id: "gpt-5",
      thinkingLevel: "low",
    })

    expect(runtime.session.setModel).toHaveBeenCalledWith(nextModel)
    expect(runtime.session.setThinkingLevel).toHaveBeenCalledWith("low")
  })

  it("filters added models using enabledModels glob patterns", async () => {
    mocks.resolveDefaultModelSelection.mockReturnValue({
      defaultProvider: "openai-chat-completions",
      defaultModel: "deepseek-v4-flash-free",
    })
    const services = createServices({
      all: [
        createModel("openai-chat-completions", "deepseek-v4-flash-free"),
        createModel("openai-chat-completions", "gpt-oss-120b"),
        createModel("google", "gemini-3.5-flash"),
      ],
      available: [
        createModel("openai-chat-completions", "deepseek-v4-flash-free"),
        createModel("openai-chat-completions", "gpt-oss-120b"),
        createModel("google", "gemini-3.5-flash"),
      ],
      enabledModels: ["openai-chat-completions/deepseek-v4-flash-free"],
    })
    mocks.createSessionServices.mockResolvedValue(services)

    const response = await loadChatModels({ projectRoot: "/repo" } as never)

    expect(response.models).toHaveLength(1)
    expect(response.models[0]).toMatchObject({
      key: "openai-chat-completions/deepseek-v4-flash-free",
    })
  })

  it("lists only OCC and custom instance models in the enabled scope", async () => {
    mocks.listOccInstances.mockResolvedValue([
      {
        id: "custom+go",
        displayName: "Go",
        baseUrl: "https://opencode.ai/zen/v1",
        api: "openai-completions",
        modelIds: ["deepseek-v4-flash"],
      },
    ])
    mocks.resolveDefaultModelSelection.mockReturnValue({
      defaultProvider: "openai-chat-completions",
      defaultModel: "deepseek-v4-flash-free",
    })
    const services = createServices({
      all: [
        createModel("openai-chat-completions", "deepseek-v4-flash-free"),
        createModel("custom+go", "deepseek-v4-flash"),
        createModel("google", "gemini-3.5-flash"),
        createModel("openai", "gpt-5"),
      ],
    })
    mocks.createSessionServices.mockResolvedValue(services)

    const response = await loadChatModels({ projectRoot: "/repo" } as never)

    expect(response.models.map((model) => model.key)).toEqual([
      "openai-chat-completions/deepseek-v4-flash-free",
      "custom+go/deepseek-v4-flash",
    ])
  })

  it("includes explicitly enabled built-in provider models when available", async () => {
    mocks.resolveDefaultModelSelection.mockReturnValue({
      defaultProvider: "google",
      defaultModel: "gemini-2.5-flash",
    })
    const services = createServices({
      all: [
        createModel("google", "gemini-2.5-flash"),
        createModel("google", "gemini-2.5-pro"),
      ],
      available: [
        createModel("google", "gemini-2.5-flash"),
        createModel("google", "gemini-2.5-pro"),
      ],
      enabledModels: ["google/gemini-2.5-flash"],
    })
    mocks.createSessionServices.mockResolvedValue(services)

    const response = await loadChatModels({ projectRoot: "/repo" } as never)

    expect(response.models.map((model) => model.key)).toEqual([
      "google/gemini-2.5-flash",
    ])
  })

  it("lists gateway model ids when the OCC slot is gateway-backed", async () => {
    mocks.resolveDefaultModelSelection.mockReturnValue({
      defaultProvider: "openai-chat-completions",
      defaultModel: "qwen35-122b-a10b",
    })
    const services = createServices({
      all: [
        createModel("openai-chat-completions", "qwen35-122b-a10b"),
        createModel("openai-chat-completions", "gpt-oss-120b"),
        createModel("google", "gemini-3.5-flash"),
      ],
    })
    mocks.createSessionServices.mockResolvedValue(services)

    const response = await loadChatModels({ projectRoot: "/repo" } as never)

    expect(response.models.map((model) => model.key)).toEqual([
      "openai-chat-completions/qwen35-122b-a10b",
      "openai-chat-completions/gpt-oss-120b",
    ])
  })

  it("does not route google defaults to openai-chat-completions with the same model id", async () => {
    mocks.resolveDefaultModelSelection.mockReturnValue({
      defaultProvider: "google",
      defaultModel: "gemini-3.5-flash",
    })
    mocks.createSessionServices.mockResolvedValue(
      createServices({
        all: [
          createModel("google", "gemini-3.5-flash"),
          createModel("openai-chat-completions", "gemini-3.5-flash"),
          createModel("openai-chat-completions", "deepseek-v4-flash-free"),
        ],
        available: [
          createModel("openai-chat-completions", "gemini-3.5-flash"),
          createModel("openai-chat-completions", "deepseek-v4-flash-free"),
        ],
        enabledModels: [
          "google/*",
          "openai-chat-completions/deepseek-v4-flash-free",
        ],
      })
    )

    const response = await loadChatModels({ projectRoot: "/repo" } as never)

    expect(response.selectedModelKey).toBe("google/gemini-3.5-flash")
    expect(response.models).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "google/gemini-3.5-flash",
          available: false,
        }),
        expect.objectContaining({
          key: "openai-chat-completions/deepseek-v4-flash-free",
          available: true,
        }),
      ])
    )
    expect(
      response.models.some(
        (model) => model.key === "openai-chat-completions/gemini-3.5-flash"
      )
    ).toBe(false)
  })

  it("merges runtime resources with workspace overlay and expectation diagnostics", async () => {
    mocks.createSessionServices.mockResolvedValue(createServices())

    const response = await loadChatResources({ projectRoot: "/repo" } as never)

    expect(response.packages).toEqual([
      { name: "pi-web-access", path: "agent-workspace/pi/packages" },
    ])
    expect(response.skills).toEqual([
      expect.objectContaining({ name: "starter-skill" }),
    ])
    expect(response.extensions).toEqual([
      expect.objectContaining({ name: "project-inventory", source: "project" }),
      expect.objectContaining({ name: "subagents" }),
    ])
    expect(response.themes).toEqual([
      { name: "night", path: "/repo/.pi/themes/night.json" },
    ])
    expect(response.agentsFiles).toEqual([
      { name: "AGENTS.md", path: "/repo/AGENTS.md" },
    ])
    expect(response.diagnostics).toEqual([
      "runtime diagnostic",
      "resource expectation diagnostic",
    ])
  })

  it("passes authenticated userId into session services for catalog loads", async () => {
    mocks.createSessionServices.mockResolvedValue(createServices())

    await loadChatModels({ projectRoot: "/repo" } as never, {
      userId: "user-123",
    })
    await loadChatResources({ projectRoot: "/repo" } as never, {
      userId: "user-123",
    })

    expect(mocks.createSessionServices.mock.calls).toEqual([
      [{ projectRoot: "/repo" }, undefined, { userId: "user-123" }],
      [{ projectRoot: "/repo" }, undefined, { userId: "user-123" }],
    ])
  })
})
