import { useCallback, useMemo } from "react"

import { loadSandboxRuntimeStatus } from "./sandbox-runtime-status"

import type {
  ChatPanelDataContextValue,
  SettingsAccountUser,
  SettingsActionsContextValue,
  WorkspaceTreeContextValue,
} from "@workspace/hax-design/components/fleet-pi/layout/right-panel-context"
import type {
  RightPanel,
  ThemePreference,
} from "@workspace/hax-design/lib/canvas-utils"
import type { ChatModelOption } from "@workspace/hax-design/lib/pi/chat-helpers"
import type {
  ChatMode,
  ChatPiSettingsUpdate,
  ChatProviderInfo,
  ChatProviderRemoveRequest,
  ChatProviderRemoveResponse,
  ChatProviderUpdateRequest,
  ChatProviderUpdateResponse,
  ChatResourcesResponse,
  ChatSettingsResponse,
  QueueState,
  WorkspaceFileResponse,
  WorkspaceTreeResponse,
} from "@workspace/pi-protocol/chat-protocol"
import type { ChatStatus } from "@workspace/pi-protocol/chat-types"

type UseRightPanelContextValueArgs = {
  accountUser?: SettingsAccountUser | null
  activityLabel?: string
  handleThemePreferenceChange: (preference: ThemePreference) => void
  isLoadingProviders?: boolean
  isUpdatingProvider?: boolean
  loadWorkspaceFile: (path: string) => Promise<WorkspaceFileResponse>
  mode: ChatMode
  modelKey?: string
  models: Array<ChatModelOption>
  modelCatalog?: Array<ChatModelOption>
  onAskAboutFile?: (path: string) => void
  onDiscoverModels?: (providerId: string) => Promise<Array<ChatModelOption>>
  onEraseAccount?: () => Promise<{ ok: boolean; message?: string }>
  onInsertCommand?: (command: string) => void
  onOpenResourcePath?: (path: string) => void
  onRemoveProvider?: (
    request: ChatProviderRemoveRequest
  ) => Promise<ChatProviderRemoveResponse>
  onUpdateProvider?: (
    request: ChatProviderUpdateRequest
  ) => Promise<ChatProviderUpdateResponse>
  openWorkspacePath: (rawPath: string) => void
  planLabel?: string
  providers?: Array<ChatProviderInfo>
  queue: QueueState
  refreshResources: () => void
  refreshWorkspace: () => void
  resources: ChatResourcesResponse | null
  resourcesError: Error | null
  resourcesLoading: boolean
  rightPanel: RightPanel
  saveSettings: (
    settings: ChatPiSettingsUpdate
  ) => Promise<ChatSettingsResponse>
  selectedWorkspacePath: string | null
  setRightPanel: (panel: RightPanel) => void
  setSelectedWorkspacePath: (path: string | null) => void
  settings: ChatSettingsResponse | null
  settingsError: Error | null
  settingsLoading: boolean
  status: ChatStatus
  themePreference: ThemePreference
  workspaceError: Error | null
  workspaceLoading: boolean
  workspaceTree: WorkspaceTreeResponse | null
}

type RightPanelContextSlices = {
  chatPanelData: ChatPanelDataContextValue
  settingsActions: SettingsActionsContextValue
  workspaceTreeContext: WorkspaceTreeContextValue
}

export function useRightPanelContextValue({
  accountUser,
  activityLabel,
  handleThemePreferenceChange,
  isLoadingProviders,
  isUpdatingProvider,
  loadWorkspaceFile,
  mode,
  modelKey,
  models,
  modelCatalog,
  onAskAboutFile,
  onDiscoverModels,
  onEraseAccount,
  onInsertCommand,
  onOpenResourcePath,
  onRemoveProvider,
  onUpdateProvider,
  openWorkspacePath,
  planLabel,
  providers,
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
  settings,
  settingsError,
  settingsLoading,
  status,
  themePreference,
  workspaceError,
  workspaceLoading,
  workspaceTree,
}: UseRightPanelContextValueArgs): RightPanelContextSlices {
  const chatPanelData = useMemo<ChatPanelDataContextValue>(
    () => ({
      activityLabel,
      mode,
      models,
      onInsertCommand,
      onOpenResourcePath,
      planLabel,
      queue,
      refreshResources,
      resources,
      resourcesError,
      resourcesLoading,
      rightPanel,
      selectedModelKey: modelKey,
      setRightPanel,
      status,
    }),
    [
      activityLabel,
      mode,
      models,
      onInsertCommand,
      onOpenResourcePath,
      planLabel,
      queue,
      refreshResources,
      resources,
      resourcesError,
      resourcesLoading,
      rightPanel,
      modelKey,
      setRightPanel,
      status,
    ]
  )

  const workspaceTreeContext = useMemo<WorkspaceTreeContextValue>(
    () => ({
      loadWorkspaceFile,
      onAskAboutFile,
      openWorkspacePath,
      refreshWorkspace,
      selectedWorkspacePath,
      setSelectedWorkspacePath,
      workspaceError,
      workspaceLoading,
      workspaceTree,
    }),
    [
      loadWorkspaceFile,
      onAskAboutFile,
      openWorkspacePath,
      refreshWorkspace,
      selectedWorkspacePath,
      setSelectedWorkspacePath,
      workspaceError,
      workspaceLoading,
      workspaceTree,
    ]
  )

  const loadSandboxStatus = useCallback(() => loadSandboxRuntimeStatus(), [])

  const settingsActions = useMemo<SettingsActionsContextValue>(
    () => ({
      accountUser,
      isLoadingProviders,
      isUpdatingProvider,
      loadSandboxStatus,
      modelCatalog,
      onDiscoverModels,
      onEraseAccount,
      onRemoveProvider,
      onThemePreferenceChange: handleThemePreferenceChange,
      onUpdateProvider,
      providers,
      saveSettings,
      settings,
      settingsError,
      settingsLoading,
      themePreference,
    }),
    [
      accountUser,
      handleThemePreferenceChange,
      isLoadingProviders,
      isUpdatingProvider,
      loadSandboxStatus,
      modelCatalog,
      onDiscoverModels,
      onEraseAccount,
      onRemoveProvider,
      onUpdateProvider,
      providers,
      saveSettings,
      settings,
      settingsError,
      settingsLoading,
      themePreference,
    ]
  )

  return { chatPanelData, settingsActions, workspaceTreeContext }
}
