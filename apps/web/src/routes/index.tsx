import { useQueryClient } from "@tanstack/react-query"
import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { createServerFn } from "@tanstack/react-start"
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react"
import { toast } from "sonner"

import { identifyAnalyticsUser } from "@/lib/analytics/posthog"
import { isNeonManagedAuthClientEnabled } from "@/lib/auth/auth-mode"
import { useOptionalUser, useSession } from "@/lib/auth/use-auth"
import { isCloudflareDeployment } from "@/lib/deployment/environment"
import { chatClient } from "@/lib/pi/chat-client"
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
import { hostedWhenBusy } from "@/lib/pi/hosted-busy-delivery"
import { assistantMessageHasPendingQuestion } from "@/lib/pi/question-pending"
import { buildSlashCommands, isSettingsSlashTab } from "@/lib/pi/slash-commands"
import { useChatShellState } from "@/lib/pi/use-chat-shell-state"
import { clearBrowserChatSessions } from "@/lib/pi/use-chat-storage"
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
import { LoginPageLoading } from "@workspace/hax-design/components/fleet-pi/auth/login-page"
import { ChatWorkspaceLayout } from "@workspace/hax-design/components/fleet-pi/layout/chat-workspace-layout"
import { RightPanelProvider } from "@workspace/hax-design/components/fleet-pi/layout/right-panel-context"
import { RightPanelShell } from "@workspace/hax-design/components/fleet-pi/layout/right-panel-shell"
import { UiErrorBoundary } from "@workspace/hax-design/components/fleet-pi/ui-error-boundary"
import {
  CHAT_MODES,
  queueLabel,
  toModelOption,
} from "@workspace/hax-design/lib/pi/chat-helpers"

import type { SettingsSlashTab } from "@/lib/pi/slash-commands"
import type { QuestionAnswer } from "@workspace/hax-design/components/agent-elements/question/question-prompt"
import type { ChatModelOption } from "@workspace/hax-design/lib/pi/chat-helpers"
import type {
  ChatPermissionMode,
  ChatPiSettingsUpdate,
  ChatSessionInfo,
  ChatSessionMetadata,
  ChatSettingsResponse,
} from "@workspace/pi-protocol/chat-protocol"

const LazyChatCommandPalette = lazy(() =>
  import("@workspace/hax-design/components/fleet-pi/chat-command-palette").then(
    (mod) => ({ default: mod.ChatCommandPalette })
  )
)

const LazySettingsDialog = lazy(() =>
  import("@workspace/hax-design/components/fleet-pi/pi/settings-dialog").then(
    (mod) => ({ default: mod.SettingsDialog })
  )
)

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

function resolveComposerModelState(
  status: "pending" | "error" | "success",
  modelCount: number,
  hasSelection: boolean
) {
  return {
    isLoadingModels: status === "pending",
    isModelReady: isModelPickerReady({ status, modelCount, hasSelection }),
  }
}

function useChatShellActions({
  answerQuestion,
  decideToolApproval,
  deleteArchivedSession,
  deleteSession,
  forkSession,
  openSettings,
  resumeSession,
  sendWhenModelReady,
  setModelPickerOpen,
  setRightPanel,
  startNewSession,
}: {
  answerQuestion: (input: {
    toolCallId?: string
    answer: QuestionAnswer
  }) => Promise<unknown>
  decideToolApproval: (decision: {
    callId: string
    decision: "approve" | "reject"
  }) => Promise<unknown>
  deleteArchivedSession: (id: string) => Promise<unknown>
  deleteSession: (session: ChatSessionInfo) => Promise<unknown>
  forkSession: () => Promise<unknown>
  openSettings: (tab?: SettingsSlashTab) => void
  resumeSession: (metadata: ChatSessionMetadata) => Promise<unknown>
  sendWhenModelReady: (input: { text: string }) => unknown
  setModelPickerOpen: (open: boolean) => void
  setRightPanel: (panel: null) => void
  startNewSession: (options?: { silent?: boolean }) => Promise<unknown>
}) {
  const queryClient = useQueryClient()
  const [insertPrompt, setInsertPrompt] = useState<
    { id: number; text: string } | undefined
  >(undefined)

  const handleQuestionAnswer = useCallback(
    ({
      toolCallId,
      answer,
    }: {
      toolCallId?: string
      answer: QuestionAnswer
    }) => {
      void answerQuestion({ toolCallId, answer }).catch(() => undefined)
    },
    [answerQuestion]
  )

  const handleNewSession = useCallback(() => {
    void startNewSession()
  }, [startNewSession])

  const handleResumeSession = useCallback(
    (metadata: ChatSessionMetadata) => {
      void resumeSession(metadata)
    },
    [resumeSession]
  )

  const handleResumeSessionInfo = useCallback(
    (session: ChatSessionInfo) => {
      void resumeSession({
        sessionFile: session.path,
        sessionId: session.id,
      })
    },
    [resumeSession]
  )

  const handleForkSession = useCallback(() => {
    void forkSession()
  }, [forkSession])

  const handleDeleteSession = useCallback(
    (session: ChatSessionInfo) => {
      void deleteSession(session)
    },
    [deleteSession]
  )

  const handleDeleteArchived = useCallback(
    (id: string) => {
      void deleteArchivedSession(id)
    },
    [deleteArchivedSession]
  )

  const queuePromptInsert = useCallback((text: string) => {
    setInsertPrompt((previous) => ({ id: (previous?.id ?? 0) + 1, text }))
  }, [])

  const handleAskAboutFile = useCallback(
    (path: string) => {
      queuePromptInsert(`Explain \`${path}\`: `)
    },
    [queuePromptInsert]
  )

  const handleInsertCommand = useCallback(
    (command: string) => {
      const trimmed = command.trim()
      if (!trimmed) return
      queuePromptInsert(`${trimmed} `)
    },
    [queuePromptInsert]
  )

  const handleOpenAccount = useCallback(() => {
    openSettings("account")
  }, [openSettings])

  const handleOpenDefaultSettings = useCallback(() => {
    openSettings()
  }, [openSettings])

  const handleOpenProvidersSettings = useCallback(() => {
    openSettings("providers")
  }, [openSettings])

  const handleOpenModelPicker = useCallback(() => {
    setModelPickerOpen(true)
  }, [setModelPickerOpen])

  const handleCloseRightPanel = useCallback(() => {
    setRightPanel(null)
  }, [setRightPanel])

  const handleCommandPaletteOpenSettings = useCallback(
    (tab?: string) => {
      openSettings(tab && isSettingsSlashTab(tab) ? tab : undefined)
    },
    [openSettings]
  )

  const handleEraseAccount = useCallback(async () => {
    const result = await chatClient.eraseAccount()
    if (result.ok) {
      clearBrowserChatSessions()
      void startNewSession({ silent: true })
      void queryClient.invalidateQueries()
    }
    return result
  }, [queryClient, startNewSession])

  const handleSend = useCallback(
    (text: string) => {
      void sendWhenModelReady({ text })
    },
    [sendWhenModelReady]
  )

  const handleToolApproval = useCallback(
    (decision: { callId: string; decision: "approve" | "reject" }) => {
      void decideToolApproval(decision).catch(() => undefined)
    },
    [decideToolApproval]
  )

  return {
    handleAskAboutFile,
    handleCloseRightPanel,
    handleCommandPaletteOpenSettings,
    handleDeleteArchived,
    handleDeleteSession,
    handleEraseAccount,
    handleForkSession,
    handleInsertCommand,
    handleNewSession,
    handleOpenAccount,
    handleOpenDefaultSettings,
    handleOpenModelPicker,
    handleOpenProvidersSettings,
    handleQuestionAnswer,
    handleResumeSession,
    handleResumeSessionInfo,
    handleSend,
    handleToolApproval,
    insertPrompt,
  }
}

function ChatWorkspaceShell() {
  const user = useOptionalUser()
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false)
  const [hasOpenedSettings, setHasOpenedSettings] = useState(false)
  const [settingsInitialTab, setSettingsInitialTab] = useState<
    SettingsSlashTab | undefined
  >(undefined)
  const [modelPickerOpen, setModelPickerOpen] = useState(false)
  const [optimisticPermissionMode, setOptimisticPermissionMode] = useState<
    ChatPermissionMode | undefined
  >(undefined)

  useEffect(() => {
    if (user) identifyAnalyticsUser(user)
  }, [user])
  const { data: providersData, isLoading: isLoadingProviders } =
    useChatProviders({ enabled: settingsDialogOpen })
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
    hasOpenedCommandPalette,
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

  const permissionMode: ChatPermissionMode =
    optimisticPermissionMode ??
    settingsData?.effective.permissionMode ??
    "manual"

  const handlePermissionModeChange = useCallback(
    (nextMode: ChatPermissionMode) => {
      setOptimisticPermissionMode(nextMode)
      void saveSettings({ permissionMode: nextMode })
        .catch((err: unknown) => {
          toast.error(
            err instanceof Error
              ? err.message
              : "Could not save tool permissions."
          )
        })
        .finally(() => {
          setOptimisticPermissionMode((current) =>
            current === nextMode ? undefined : current
          )
        })
    },
    [saveSettings]
  )

  const refreshWorkspace = useCallback(() => {
    void refetchWorkspace()
  }, [refetchWorkspace])

  const {
    activityLabel,
    answerQuestion,
    deleteArchivedSession,
    deleteSession,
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
    permissionMode,
    steeringMode: settingsData?.effective.steeringMode,
  })
  const { isLoadingModels, isModelReady } = resolveComposerModelState(
    modelsStatus,
    models.length,
    modelSelection !== undefined
  )
  const sendWhenModelReady = useSendWhenModelReady(sendMessage, isModelReady)

  useResourceInstallRefresh({
    messages,
    refreshResources,
    refreshWorkspace,
    sessionId: sessionMetadata.sessionId,
    shouldLoadWorkspaceTree,
    workspaceTree,
  })

  const openSettings = useCallback((tab?: SettingsSlashTab) => {
    setHasOpenedSettings(true)
    setSettingsInitialTab(tab)
    setSettingsDialogOpen(true)
  }, [])

  const handleSettingsOpenChange = useCallback((open: boolean) => {
    if (open) setHasOpenedSettings(true)
    setSettingsDialogOpen(open)
    if (!open) setSettingsInitialTab(undefined)
  }, [])

  const {
    handleAskAboutFile,
    handleCloseRightPanel,
    handleCommandPaletteOpenSettings,
    handleDeleteArchived,
    handleDeleteSession,
    handleEraseAccount,
    handleForkSession,
    handleInsertCommand,
    handleNewSession,
    handleOpenAccount,
    handleOpenDefaultSettings,
    handleOpenModelPicker,
    handleOpenProvidersSettings,
    handleQuestionAnswer,
    handleResumeSession,
    handleResumeSessionInfo,
    handleSend,
    handleToolApproval,
    insertPrompt,
  } = useChatShellActions({
    answerQuestion,
    decideToolApproval,
    deleteArchivedSession,
    deleteSession,
    forkSession,
    openSettings,
    resumeSession,
    sendWhenModelReady,
    setModelPickerOpen,
    setRightPanel,
    startNewSession,
  })

  const infoDescription = queueLabel(queue) ?? activityLabel ?? planLabel
  const pendingQuestionBar = usePendingQuestionBar({
    messages,
    answerQuestion: handleQuestionAnswer,
  })
  const activeSessionLabel = useActiveSessionLabel({
    activeSessionId: sessionMetadata.sessionId,
    messages,
    sessions,
  })
  const shouldShowInputSuggestions = useMemo(() => {
    if (sessionMetadata.archived) return false
    if (status === "streaming" || status === "submitted") return false
    if (messages.length === 0) return true

    const lastMessage = messages[messages.length - 1]
    if (lastMessage.role !== "assistant") return false

    return !assistantMessageHasPendingQuestion(lastMessage)
  }, [messages, sessionMetadata.archived, status])
  const inputSuggestionItems = useChatSuggestions({
    enabled: shouldShowInputSuggestions,
    messages,
    mode,
    resources,
    workspaceTree,
  })
  const slashCommands = useMemo(
    () =>
      buildSlashCommands(
        resources,
        settingsData?.effective.enableSkillCommands ?? false,
        commandsData
      ),
    [commandsData, resources, settingsData]
  )

  const { handleLocalSlashSubmit, handleSlashCommandSelect } =
    useLocalSlashActions({
      models,
      openSettings,
      sessionId: sessionMetadata.sessionId,
      sessionFile: sessionMetadata.sessionFile,
      setModelKey,
      setModelPickerOpen,
      startNewSession: handleNewSession,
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
      accountUser: user,
      activityLabel,
      handleThemePreferenceChange,
      isLoadingProviders,
      isUpdatingProvider: isUpdatingProvider || isRemovingProvider,
      loadWorkspaceFile,
      mode,
      modelKey,
      models,
      modelCatalog,
      onAskAboutFile: handleAskAboutFile,
      onDiscoverModels,
      onEraseAccount: user ? handleEraseAccount : undefined,
      onInsertCommand: handleInsertCommand,
      onOpenResourcePath: openWorkspacePath,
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

  const busyDeliveryMode = hostedWhenBusy({
    hostedAgentOnly,
    steeringMode: settingsData?.effective.steeringMode,
  })
  const inputBar = useMemo(
    () => ({
      mode,
      modes: CHAT_MODES,
      permissionMode,
      onPermissionModeChange: handlePermissionModeChange,
      modelKey,
      models,
      isLoadingModels,
      isSendDisabled: !isModelReady,
      infoDescription,
      insertPrompt,
      slashCommands,
      steeringMode: busyDeliveryMode,
      questionBar: pendingQuestionBar,
      onModeChange: handleModeChange,
      onModelChange: setModelKey,
      onOpenProvidersSettings: handleOpenProvidersSettings,
      onSlashCommandSelect: handleSlashCommandSelect,
      onLocalSlashSubmit: handleLocalSlashSubmit,
      modelPickerOpen,
      onModelPickerOpenChange: setModelPickerOpen,
    }),
    [
      busyDeliveryMode,
      handleLocalSlashSubmit,
      handleModeChange,
      handleOpenProvidersSettings,
      handlePermissionModeChange,
      handleSlashCommandSelect,
      infoDescription,
      insertPrompt,
      isLoadingModels,
      isModelReady,
      mode,
      modelKey,
      modelPickerOpen,
      models,
      pendingQuestionBar,
      permissionMode,
      setModelKey,
      slashCommands,
    ]
  )

  const contextWindow = models.find(
    (model) => model.id === modelKey
  )?.contextWindow
  const canForkActiveSession = isDurableSessionId(sessionMetadata.sessionId)
  const header = useChatWorkspaceHeader({
    activeSessionId: sessionMetadata.sessionId,
    activeSessionLabel,
    sessions,
    usage,
    contextWindow,
    forkDisabled: forking || status === "streaming" || status === "submitted",
    onDeleteSession: handleDeleteSession,
    onForkSession: canForkActiveSession ? handleForkSession : undefined,
    onNewSession: handleNewSession,
    onOpenAccount: handleOpenAccount,
    onResumeSession: handleResumeSession,
    onOpenSettings: handleOpenDefaultSettings,
  })

  return (
    <>
      {hasOpenedCommandPalette || commandPaletteOpen ? (
        <Suspense fallback={null}>
          <LazyChatCommandPalette
            open={commandPaletteOpen}
            onOpenChange={setCommandPaletteOpen}
            mode={mode}
            onModeChange={handleModeChange}
            onNewSession={handleNewSession}
            onStop={stop}
            onResumeSession={handleResumeSessionInfo}
            onSetRightPanel={setRightPanel}
            onThemeChange={handleThemePreferenceChange}
            onOpenSettings={handleCommandPaletteOpenSettings}
            onOpenModelPicker={handleOpenModelPicker}
            onForkSession={canForkActiveSession ? handleForkSession : undefined}
            onCloseRightPanel={handleCloseRightPanel}
            hasOpenRightPanel={rightPanel !== null}
            sessions={sessions}
            isStreaming={status === "streaming"}
            themePreference={themePreference}
            agentOnly={hostedAgentOnly}
            enableShortcut={false}
          />
        </Suspense>
      ) : null}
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
            onDeleteArchived={handleDeleteArchived}
            inputBar={inputBar}
            onSend={handleSend}
            onOpenUIAction={handleSend}
            onStop={stop}
            onQuestionAnswer={handleQuestionAnswer}
            onToolApproval={handleToolApproval}
          />
        </ChatWorkspaceLayout>
        {hasOpenedSettings || settingsDialogOpen ? (
          <Suspense fallback={null}>
            <LazySettingsDialog
              open={settingsDialogOpen}
              onOpenChange={handleSettingsOpenChange}
              initialTab={settingsInitialTab}
            />
          </Suspense>
        ) : null}
      </RightPanelProvider>
    </>
  )
}

function HostedChatAuthGate() {
  const navigate = useNavigate()
  const { data: session, isPending } = useSession()

  useEffect(() => {
    if (!isPending && !session?.user) {
      void navigate({ to: "/login", replace: true })
    }
  }, [isPending, navigate, session])

  if (isPending || !session?.user) {
    return <LoginPageLoading />
  }

  return <ChatWorkspaceShell />
}

function Chat() {
  const { hostedAgentOnly } = Route.useLoaderData()
  if (hostedAgentOnly || isNeonManagedAuthClientEnabled()) {
    return <HostedChatAuthGate />
  }
  return <ChatWorkspaceShell />
}
