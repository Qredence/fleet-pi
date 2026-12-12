import { createFileRoute } from "@tanstack/react-router"
import { createServerFn } from "@tanstack/react-start"
import { useCallback, useEffect, useMemo, useState } from "react"

import { identifyAnalyticsUser } from "@/lib/analytics/posthog"
import { useOptionalUser } from "@/lib/auth/use-auth"
import { isCloudflareDeployment } from "@/lib/deployment/environment"
import { ChatPanel } from "@/lib/pi/chat-panel"
import {
  useChatCommands,
  useChatModelCatalog,
  useChatModels,
  useChatProviders,
  useChatResources,
  useChatSettings,
  useDiscoverChatModels,
  useRemoveChatProvider,
  useUpdateChatProvider,
  useUpdateChatSettings,
  useWorkspaceTree,
} from "@/lib/pi/chat-queries"
import { isDurableSessionId } from "@/lib/pi/durable/durable-session"
import { assistantMessageHasPendingQuestion } from "@/lib/pi/question-pending"
import { buildSlashCommands } from "@/lib/pi/slash-commands"
import { useChatShellState } from "@/lib/pi/use-chat-shell-state"
import {
  useActiveSessionLabel,
  useChatSuggestions,
} from "@/lib/pi/use-chat-view"
import { useChatWorkspaceHeader } from "@/lib/pi/use-chat-workspace-header"
import { useLocalSlashActions } from "@/lib/pi/use-local-slash-actions"
import { usePendingQuestionBar } from "@/lib/pi/use-pending-question-bar"
import { usePiChat } from "@/lib/pi/use-pi-chat"
import { useResourceInstallRefresh } from "@/lib/pi/use-resource-install-refresh"
import { useRightPanelContextValue } from "@/lib/pi/use-right-panel-context-value"
import {
  isModelPickerReady,
  useSendWhenModelReady,
} from "@/lib/pi/use-send-when-model-ready"
import { loadWorkspaceFile } from "@/lib/workspace/client"
import { ChatCommandPalette } from "@workspace/hax-design/components/fleet-pi/chat-command-palette"
import { ChatWorkspaceLayout } from "@workspace/hax-design/components/fleet-pi/layout/chat-workspace-layout"
import { RightPanelProvider } from "@workspace/hax-design/components/fleet-pi/layout/right-panel-context"
import { RightPanelShell } from "@workspace/hax-design/components/fleet-pi/layout/right-panel-shell"
import { SettingsDialog } from "@workspace/hax-design/components/fleet-pi/pi/settings-dialog"
import { UiErrorBoundary } from "@workspace/hax-design/components/fleet-pi/ui-error-boundary"
import {
  CHAT_MODES,
  queueLabel,
  toModelOption,
} from "@workspace/hax-design/lib/pi/chat-helpers"

import type { SettingsSlashTab } from "@/lib/pi/slash-commands"
import type { ChatModelOption } from "@workspace/hax-design/lib/pi/chat-helpers"
import type {
  ChatPiSettingsUpdate,
  ChatSettingsResponse,
} from "@workspace/pi-protocol/chat-protocol"

const loadChatDeployment = createServerFn().handler(() => ({
  hostedAgentOnly: isCloudflareDeployment(),
}))

export const Route = createFileRoute("/")({
  loader: () => loadChatDeployment(),
  component: Chat,
})

function resolveSavedModelKey(
  models: Array<ChatModelOption>,
  response: ChatSettingsResponse
): string | undefined {
  const { defaultProvider, defaultModel } = response.effective
  return (
    models.find(
      (model) =>
        model.provider === defaultProvider && model.modelId === defaultModel
    )?.id ??
    (defaultProvider && defaultModel
      ? `${defaultProvider}/${defaultModel}`
      : undefined)
  )
}

function ChatWorkspaceShell() {
  const user = useOptionalUser()
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false)
  const [settingsInitialTab, setSettingsInitialTab] = useState<
    SettingsSlashTab | undefined
  >(undefined)
  const [modelPickerOpen, setModelPickerOpen] = useState(false)

  useEffect(() => {
    if (user) identifyAnalyticsUser(user)
  }, [user])
  const { data: providersData, isLoading: isLoadingProviders } =
    useChatProviders()
  const { mutateAsync: onUpdateProvider, isPending: isUpdatingProvider } =
    useUpdateChatProvider()
  const { mutateAsync: onRemoveProvider, isPending: isRemovingProvider } =
    useRemoveChatProvider()
  const { data: modelsData, status: modelsStatus } = useChatModels()
  const { data: modelCatalogData } = useChatModelCatalog({
    enabled: settingsDialogOpen,
  })
  const discoverModelsMutation = useDiscoverChatModels()
  const {
    commandPaletteOpen,
    handleModeChange,
    handleResourceCanvasResizeStart,
    handleThemePreferenceChange,
    initialSessionMetadata,
    mode,
    modelKey,
    modelSelection,
    models,
    openWorkspacePath,
    persistSession,
    resourceCanvasWidth,
    rightPanel,
    selectedWorkspacePath,
    setCommandPaletteOpen,
    setModelKey,
    setRightPanel,
    setSelectedWorkspacePath,
    themePreference,
  } = useChatShellState(modelsData)
  const { hostedAgentOnly } = Route.useLoaderData()
  const chatModes = CHAT_MODES

  const {
    data: resourcesData,
    isLoading: resourcesLoading,
    error: resourcesError,
    refetch: refetchResources,
  } = useChatResources()
  const { data: commandsData } = useChatCommands()
  const {
    data: settingsData,
    isLoading: settingsLoading,
    error: settingsError,
  } = useChatSettings()
  const updateSettings = useUpdateChatSettings()
  const shouldLoadWorkspaceTree =
    rightPanel === "resources" ||
    rightPanel === "workspace" ||
    rightPanel === "artifacts"
  const {
    data: workspaceData,
    isLoading: workspaceLoading,
    error: workspaceError,
    refetch: refetchWorkspace,
  } = useWorkspaceTree({ enabled: shouldLoadWorkspaceTree })

  const resources = resourcesData ?? null
  const workspaceTree = workspaceData ?? null

  const refreshResources = useCallback(() => {
    void refetchResources()
  }, [refetchResources])

  const saveSettings = useCallback(
    async (settings: ChatPiSettingsUpdate) => {
      const response = await updateSettings.mutateAsync({ settings })
      const nextModelKey = resolveSavedModelKey(models, response)
      if (nextModelKey) setModelKey(nextModelKey)
      return response
    },
    [models, setModelKey, updateSettings]
  )

  const refreshWorkspace = useCallback(() => {
    void refetchWorkspace()
  }, [refetchWorkspace])

  const {
    activityLabel,
    answerQuestion,
    deleteArchivedSession,
    error,
    messages,
    planLabel,
    usage,
    decideToolApproval,
    forkSession,
    forking,
    queue,
    resumeSession,
    sendMessage,
    sessionMetadata,
    sessions,
    startNewSession,
    status,
    stop,
  } = usePiChat(modelSelection, mode, {
    initialSessionMetadata,
    onModeChange: handleModeChange,
    persistSession,
    hostedAgentOnly,
    steeringMode: settingsData?.effective.steeringMode,
  })
  const sendWhenModelReady = useSendWhenModelReady(
    sendMessage,
    isModelPickerReady({
      status: modelsStatus,
      modelCount: models.length,
      hasSelection: modelSelection !== undefined,
    })
  )

  useResourceInstallRefresh({
    messages,
    refreshResources,
    refreshWorkspace,
    sessionId: sessionMetadata.sessionId,
    shouldLoadWorkspaceTree,
    workspaceTree,
  })

  const infoDescription = queueLabel(queue) ?? activityLabel ?? planLabel
  const pendingQuestionBar = usePendingQuestionBar({
    messages,
    answerQuestion: ({ toolCallId, answer }) => {
      void answerQuestion({ toolCallId, answer }).catch(() => undefined)
    },
  })
  const activeSessionLabel = useActiveSessionLabel({
    activeSessionId: sessionMetadata.sessionId,
    messages,
    sessions,
  })
  const suggestions = useChatSuggestions({
    messages,
    mode,
    resources,
    workspaceTree,
  })
  const shouldShowInputSuggestions = useMemo(() => {
    if (messages.length === 0) return false
    if (status === "streaming" || status === "submitted") return false

    const lastMessage = messages[messages.length - 1]
    if (lastMessage.role !== "assistant") return false

    return !assistantMessageHasPendingQuestion(lastMessage)
  }, [messages, status])
  const inputSuggestionItems = useMemo(
    () => (shouldShowInputSuggestions ? suggestions : []),
    [shouldShowInputSuggestions, suggestions]
  )
  const slashCommands = useMemo(
    () =>
      buildSlashCommands(
        resources,
        settingsData?.effective.enableSkillCommands ?? false,
        commandsData
      ),
    [commandsData, resources, settingsData]
  )

  const openSettings = useCallback((tab?: SettingsSlashTab) => {
    setSettingsInitialTab(tab)
    setSettingsDialogOpen(true)
  }, [])

  const { handleLocalSlashSubmit, handleSlashCommandSelect } =
    useLocalSlashActions({
      models,
      openSettings,
      sessionId: sessionMetadata.sessionId,
      sessionFile: sessionMetadata.sessionFile,
      setModelKey,
      setModelPickerOpen,
      startNewSession,
    })

  const modelCatalog = useMemo(
    () => modelCatalogData?.models.map(toModelOption) ?? models,
    [modelCatalogData, models]
  )

  const onDiscoverModels = useCallback(
    async (providerId: string) => {
      const response = await discoverModelsMutation.mutateAsync(providerId)
      return response.models.map(toModelOption)
    },
    [discoverModelsMutation]
  )

  const { chatPanelData, settingsActions, workspaceTreeContext } =
    useRightPanelContextValue({
      activityLabel,
      handleThemePreferenceChange,
      isLoadingProviders,
      isUpdatingProvider: isUpdatingProvider || isRemovingProvider,
      loadWorkspaceFile,
      mode,
      modelKey,
      models,
      modelCatalog,
      onDiscoverModels,
      onRemoveProvider,
      onUpdateProvider,
      openWorkspacePath,
      planLabel,
      providers: providersData?.providers ?? [],
      queue,
      refreshResources,
      refreshWorkspace,
      resources,
      resourcesError,
      resourcesLoading,
      rightPanel,
      saveSettings,
      selectedWorkspacePath,
      setRightPanel,
      setSelectedWorkspacePath,
      settings: settingsData ?? null,
      settingsError,
      settingsLoading: settingsLoading || updateSettings.isPending,
      status,
      themePreference,
      workspaceError,
      workspaceLoading,
      workspaceTree,
    })

  const contextWindow = models.find(
    (model) => model.id === modelKey
  )?.contextWindow
  const header = useChatWorkspaceHeader({
    activeSessionId: sessionMetadata.sessionId,
    activeSessionLabel,
    sessions,
    usage,
    contextWindow,
    forkDisabled: forking || status === "streaming" || status === "submitted",
    onForkSession: isDurableSessionId(sessionMetadata.sessionId)
      ? () => void forkSession()
      : undefined,
    onNewSession: () => void startNewSession(),
    onResumeSession: (metadata) => void resumeSession(metadata),
    onOpenSettings: () => openSettings(),
  })

  return (
    <>
      <ChatCommandPalette
        open={commandPaletteOpen}
        onOpenChange={setCommandPaletteOpen}
        mode={mode}
        onModeChange={handleModeChange}
        onNewSession={() => void startNewSession()}
        onStop={stop}
        onResumeSession={(session) =>
          void resumeSession({
            sessionFile: session.path,
            sessionId: session.id,
          })
        }
        onSetRightPanel={setRightPanel}
        onThemeChange={handleThemePreferenceChange}
        sessions={sessions}
        isStreaming={status === "streaming"}
        themePreference={themePreference}
      />
      <RightPanelProvider
        chatPanelData={chatPanelData}
        settingsActions={settingsActions}
        workspaceTree={workspaceTreeContext}
      >
        <ChatWorkspaceLayout
          headerLeft={header.left}
          headerCenter={header.center}
          headerRight={header.right}
          panel={
            <UiErrorBoundary>
              <RightPanelShell
                handleResourceCanvasResizeStart={
                  handleResourceCanvasResizeStart
                }
                resourceCanvasWidth={resourceCanvasWidth}
              />
            </UiErrorBoundary>
          }
        >
          <ChatPanel
            messages={messages}
            status={status}
            error={error ?? undefined}
            inputSuggestionItems={inputSuggestionItems}
            suppressQuestionTool={!!pendingQuestionBar}
            archivedSessionId={
              sessionMetadata.archived ? sessionMetadata.sessionId : undefined
            }
            onDeleteArchived={(id) => void deleteArchivedSession(id)}
            inputBar={{
              mode,
              modes: chatModes,
              modelKey,
              models,
              infoDescription,
              slashCommands,
              questionBar: pendingQuestionBar,
              onModeChange: handleModeChange,
              onModelChange: setModelKey,
              onSlashCommandSelect: handleSlashCommandSelect,
              onLocalSlashSubmit: handleLocalSlashSubmit,
              modelPickerOpen,
              onModelPickerOpenChange: setModelPickerOpen,
            }}
            onSend={(text) => sendWhenModelReady({ text })}
            onOpenUIAction={(message) => sendWhenModelReady({ text: message })}
            onStop={stop}
            onQuestionAnswer={({ toolCallId, answer }) => {
              void answerQuestion({ toolCallId, answer }).catch(() => undefined)
            }}
            onToolApproval={(decision) => {
              void decideToolApproval(decision).catch(() => undefined)
            }}
          />
        </ChatWorkspaceLayout>
        <SettingsDialog
          open={settingsDialogOpen}
          onOpenChange={(open) => {
            setSettingsDialogOpen(open)
            if (!open) setSettingsInitialTab(undefined)
          }}
          initialTab={settingsInitialTab}
        />
      </RightPanelProvider>
    </>
  )
}

function Chat() {
  return <ChatWorkspaceShell />
}
