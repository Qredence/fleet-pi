import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { chatClient } from "./chat-client"

import type { QueryClient } from "@tanstack/react-query"
import type {
  ChatPiSettingsUpdate,
  ChatProviderRemoveRequest,
  ChatProviderRemoveResponse,
  ChatProviderUpdateRequest,
  ChatProviderUpdateResponse,
  ChatSettingsUpdateRequest,
} from "@workspace/pi-protocol/chat-protocol"

const keys = {
  models: ["chat", "models"] as const,
  modelCatalog: ["chat", "models", "catalog"] as const,
  providers: ["chat", "providers"] as const,
  resources: ["chat", "resources"] as const,
  commands: ["chat", "commands"] as const,
  settings: ["chat", "settings"] as const,
  workspace: ["workspace", "tree"] as const,
} as const

const MODEL_SETTING_KEYS: ReadonlyArray<keyof ChatPiSettingsUpdate> = [
  "defaultModel",
  "defaultProvider",
  "defaultThinkingLevel",
  "enabledModels",
]

const RESOURCE_SETTING_KEYS: ReadonlyArray<keyof ChatPiSettingsUpdate> = [
  "packages",
  "extensions",
  "skills",
  "prompts",
  "themes",
  "mcpServers",
]

const COMMAND_SETTING_KEYS: ReadonlyArray<keyof ChatPiSettingsUpdate> = [
  "enableSkillCommands",
  "packages",
  "extensions",
  "skills",
  "prompts",
]

function hasAnySettingKey(
  settings: ChatPiSettingsUpdate,
  targetKeys: ReadonlyArray<keyof ChatPiSettingsUpdate>
) {
  return targetKeys.some((key) => settings[key] !== undefined)
}

export function getSettingsInvalidationKeys(
  settings: ChatPiSettingsUpdate
): Array<readonly string[]> {
  const invalidations: Array<readonly string[]> = []
  if (hasAnySettingKey(settings, MODEL_SETTING_KEYS)) {
    invalidations.push(keys.models, keys.modelCatalog)
  }
  if (hasAnySettingKey(settings, RESOURCE_SETTING_KEYS)) {
    invalidations.push(keys.resources)
  }
  if (hasAnySettingKey(settings, COMMAND_SETTING_KEYS)) {
    invalidations.push(keys.commands)
  }
  return invalidations
}

export function useChatModels() {
  return useQuery({
    queryKey: keys.models,
    queryFn: () => chatClient.getModels(),
  })
}

export function useChatModelCatalog(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: keys.modelCatalog,
    queryFn: () => chatClient.getModels({ scope: "all" }),
    enabled: options?.enabled,
  })
}

export function useDiscoverChatModels() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (providerId: string) =>
      chatClient.discoverModels({ providerId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.modelCatalog })
      void queryClient.invalidateQueries({ queryKey: keys.models })
    },
  })
}

export function useChatResources() {
  return useQuery({
    queryKey: keys.resources,
    queryFn: () => chatClient.getResources(),
  })
}

export function useChatCommands() {
  return useQuery({
    queryKey: keys.commands,
    queryFn: () => chatClient.getCommands(),
  })
}

export function useChatSettings() {
  return useQuery({
    queryKey: keys.settings,
    queryFn: () => chatClient.getSettings(),
  })
}

export function useUpdateChatSettings() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (request: ChatSettingsUpdateRequest) =>
      chatClient.updateSettings(request),
    onSuccess: (settings, request) => {
      queryClient.setQueryData(keys.settings, settings)
      for (const queryKey of getSettingsInvalidationKeys(request.settings)) {
        void queryClient.invalidateQueries({ queryKey })
      }
    },
  })
}

export function useWorkspaceTree(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: keys.workspace,
    queryFn: () => chatClient.getWorkspaceTree(),
    enabled: options?.enabled,
  })
}

function applyProviderMutation(
  queryClient: QueryClient,
  data: ChatProviderUpdateResponse
) {
  queryClient.setQueryData(keys.providers, { providers: data.providers })
  void queryClient.invalidateQueries({ queryKey: keys.models })
  void queryClient.invalidateQueries({ queryKey: keys.modelCatalog })
  void queryClient.invalidateQueries({ queryKey: keys.settings })
}

export function useChatProviders(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: keys.providers,
    queryFn: () => chatClient.getProviders(),
    enabled: options?.enabled,
  })
}

export function useUpdateChatProvider() {
  const queryClient = useQueryClient()

  return useMutation<
    ChatProviderUpdateResponse,
    Error,
    ChatProviderUpdateRequest
  >({
    mutationFn: (request) => chatClient.updateProvider(request),
    onSuccess: (data) => {
      applyProviderMutation(queryClient, data)
    },
  })
}

export function useRemoveChatProvider() {
  const queryClient = useQueryClient()

  return useMutation<
    ChatProviderRemoveResponse,
    Error,
    ChatProviderRemoveRequest
  >({
    mutationFn: (request) => chatClient.removeProvider(request),
    onSuccess: (data) => {
      applyProviderMutation(queryClient, data)
    },
  })
}
