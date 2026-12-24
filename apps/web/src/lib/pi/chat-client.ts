import {
  ChatCommandsResponseSchema,
  ChatModelsDiscoverRequestSchema,
  ChatModelsDiscoverResponseSchema,
  ChatModelsResponseSchema,
  ChatProviderRemoveRequestSchema,
  ChatProviderUpdateRequestSchema,
  ChatProviderUpdateResponseSchema,
  ChatProvidersResponseSchema,
  ChatQuestionAnswerResponseSchema,
  ChatResourcesResponseSchema,
  ChatSessionResponseSchema,
  ChatSessionsResponseSchema,
  ChatSettingsResponseSchema,
  ChatSettingsUpdateRequestSchema,
  WorkspaceTreeResponseSchema,
} from "@workspace/pi-protocol/chat-protocol.zod"

import {
  fetchChatStream,
  fetchJson,
  fetchValidatedJson,
  metadataUrl,
} from "./chat-fetch"

import type {
  ChatCommandsResponse,
  ChatModelsDiscoverRequest,
  ChatModelsDiscoverResponse,
  ChatModelsResponse,
  ChatProviderInfo,
  ChatProviderRemoveRequest,
  ChatProviderRemoveResponse,
  ChatProviderUpdateRequest,
  ChatProviderUpdateResponse,
  ChatQuestionAnswerRequest,
  ChatQuestionAnswerResponse,
  ChatRequest,
  ChatResourcesResponse,
  ChatSessionInfo,
  ChatSessionMetadata,
  ChatSessionResponse,
  ChatSettingsResponse,
  ChatSettingsUpdateRequest,
  ChatStreamEvent,
  WorkspaceTreeResponse,
} from "@workspace/pi-protocol/chat-protocol"

export type ChatAccountEraseResponse = {
  ok: boolean
  scope?: "pi-mirror" | "pi-mirror+hosted"
  message?: string
  erasedSessions?: number
  erasedProviders?: number
  erasedHostedTranscripts?: boolean
}

export type ChatClient = {
  abortSession: (metadata: ChatSessionMetadata) => Promise<void>
  forkSession: (metadata: ChatSessionMetadata) => Promise<{ sessionId: string }>
  answerQuestion: (
    request: ChatQuestionAnswerRequest
  ) => Promise<ChatQuestionAnswerResponse>
  decideToolApproval: (request: {
    sessionId: string
    callId: string
    decision: "approve" | "reject"
  }) => Promise<{ ok: boolean; message?: string }>
  createSession: (signal?: AbortSignal) => Promise<ChatSessionResponse>
  deleteSession: (metadata: ChatSessionMetadata) => Promise<void>
  eraseAccount: () => Promise<ChatAccountEraseResponse>
  getModels: (options?: {
    scope?: "enabled" | "all"
  }) => Promise<ChatModelsResponse>
  discoverModels: (
    request: ChatModelsDiscoverRequest
  ) => Promise<ChatModelsDiscoverResponse>
  getResources: () => Promise<ChatResourcesResponse>
  getCommands: () => Promise<ChatCommandsResponse>
  getSettings: () => Promise<ChatSettingsResponse>
  getWorkspaceTree: () => Promise<WorkspaceTreeResponse>
  listSessions: () => Promise<Array<ChatSessionInfo>>
  loadSession: (metadata: ChatSessionMetadata) => Promise<ChatSessionResponse>
  resumeSession: (metadata: ChatSessionMetadata) => Promise<ChatSessionResponse>
  updateSettings: (
    request: ChatSettingsUpdateRequest
  ) => Promise<ChatSettingsResponse>
  streamMessage: (
    request: ChatRequest,
    onEvent: (event: ChatStreamEvent) => void,
    signal?: AbortSignal
  ) => Promise<void>
  attachSession: (
    sessionId: string,
    onEvent: (event: ChatStreamEvent) => void,
    signal: AbortSignal
  ) => Promise<void>
  getProviders: () => Promise<{ providers: Array<ChatProviderInfo> }>
  updateProvider: (
    request: ChatProviderUpdateRequest
  ) => Promise<ChatProviderUpdateResponse>
  removeProvider: (
    request: ChatProviderRemoveRequest
  ) => Promise<ChatProviderRemoveResponse>
}

export const chatClient: ChatClient = {
  async abortSession(metadata) {
    await fetchJson("/api/chat/abort", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(metadata),
    })
  },

  async forkSession(metadata) {
    return fetchJson<{ sessionId: string }>("/api/chat/fork", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(metadata),
    })
  },

  async answerQuestion(request) {
    return fetchValidatedJson(
      "/api/chat/question",
      ChatQuestionAnswerResponseSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      }
    )
  },

  async decideToolApproval(request) {
    return fetchJson<{ ok: boolean; message?: string }>(
      "/api/chat/tool-approval",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      }
    )
  },

  async createSession(signal) {
    return fetchValidatedJson("/api/chat/new", ChatSessionResponseSchema, {
      method: "POST",
      signal,
    })
  },

  async deleteSession(metadata) {
    await fetchJson("/api/chat/session?" + metadataUrl(metadata), {
      method: "DELETE",
    })
  },

  async eraseAccount() {
    return fetchJson<ChatAccountEraseResponse>("/api/chat/account", {
      method: "DELETE",
    })
  },

  async getModels(options) {
    const params = options?.scope === "all" ? "?scope=all" : ""
    return fetchValidatedJson(
      `/api/chat/models${params}`,
      ChatModelsResponseSchema
    )
  },

  async discoverModels(request) {
    return fetchValidatedJson(
      "/api/chat/models/discover",
      ChatModelsDiscoverResponseSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(ChatModelsDiscoverRequestSchema.parse(request)),
      }
    )
  },

  async getResources() {
    return fetchValidatedJson(
      "/api/chat/resources",
      ChatResourcesResponseSchema
    )
  },

  async getCommands() {
    return fetchValidatedJson("/api/chat/commands", ChatCommandsResponseSchema)
  },

  async getSettings() {
    return fetchValidatedJson("/api/chat/settings", ChatSettingsResponseSchema)
  },

  async getWorkspaceTree() {
    return fetchValidatedJson(
      "/api/workspace/tree",
      WorkspaceTreeResponseSchema
    )
  },

  async listSessions() {
    const result = await fetchValidatedJson(
      "/api/chat/sessions",
      ChatSessionsResponseSchema
    )
    return result.sessions
  },

  async loadSession(metadata) {
    return fetchValidatedJson(
      `/api/chat/session?${metadataUrl(metadata)}`,
      ChatSessionResponseSchema
    )
  },

  async resumeSession(metadata) {
    const query = metadataUrl(metadata)
    return fetchValidatedJson(
      query ? `/api/chat/resume?${query}` : "/api/chat/resume",
      ChatSessionResponseSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(metadata),
      }
    )
  },

  async updateSettings(request) {
    const body = ChatSettingsUpdateRequestSchema.parse(request)
    return fetchValidatedJson(
      "/api/chat/settings",
      ChatSettingsResponseSchema,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    )
  },

  async streamMessage(request, onEvent, signal) {
    return fetchChatStream(
      "/api/chat",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
        signal,
      },
      onEvent
    )
  },

  async attachSession(sessionId, onEvent, signal) {
    return fetchChatStream(
      "/api/chat/stream?" + metadataUrl({ sessionId }),
      { signal },
      onEvent
    )
  },

  async getProviders() {
    return fetchValidatedJson(
      "/api/chat/providers",
      ChatProvidersResponseSchema
    )
  },

  async updateProvider(request) {
    const body = ChatProviderUpdateRequestSchema.parse(request)
    return fetchValidatedJson(
      "/api/chat/providers",
      ChatProviderUpdateResponseSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    )
  },

  async removeProvider(request) {
    const body = ChatProviderRemoveRequestSchema.parse(request)
    return fetchValidatedJson(
      "/api/chat/providers",
      ChatProviderUpdateResponseSchema,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    )
  },
}
