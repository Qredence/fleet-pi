import { useCallback, useEffect, useRef, useState } from "react"

import { CHAT_MODES } from "../../../lib/pi/chat-helpers"
import { InputBar } from "../../agent-elements/input-bar"
import { ModeSelector } from "../../agent-elements/input/mode-selector"
import { ModelPicker } from "../../agent-elements/input/model-picker"
import { PermissionSelector } from "../../agent-elements/input/permission-selector"
import { SUGGESTION_ITEM_CLASS, SUGGESTION_LIST_CLASS } from "../styles/tokens"

import { ChatStopControl } from "./chat-stop-control"

import type { InputBarProps } from "../../agent-elements/input-bar"
import type { PickerModelOption } from "../../agent-elements/input/model-picker"
import type { SuggestionItem } from "../../agent-elements/input/suggestions"
import type {
  ChatMode,
  ChatPermissionMode,
} from "@workspace/pi-protocol/chat-protocol"
import type { ChatStatus } from "@workspace/pi-protocol/chat-types"

export const FLEET_PI_SUGGESTION_ITEM_CLASSNAME = SUGGESTION_ITEM_CLASS
const FLEET_PI_SUGGESTION_CLASSNAME = SUGGESTION_LIST_CLASS

export function withFleetPiSuggestionStyles(
  suggestions: InputBarProps["suggestions"]
): InputBarProps["suggestions"] {
  if (!suggestions) return suggestions

  if (Array.isArray(suggestions)) {
    return {
      items: suggestions,
      className: FLEET_PI_SUGGESTION_CLASSNAME,
      itemClassName: FLEET_PI_SUGGESTION_ITEM_CLASSNAME,
    }
  }

  return {
    ...suggestions,
    className: suggestions.className ?? FLEET_PI_SUGGESTION_CLASSNAME,
    itemClassName:
      suggestions.itemClassName ?? FLEET_PI_SUGGESTION_ITEM_CLASSNAME,
  }
}

export function resolveComposerPlaceholder(
  status: ChatStatus,
  steeringMode?: string,
  placeholder?: string
): string | undefined {
  if (status === "streaming") {
    return steeringMode === "all" || steeringMode === "steer"
      ? "Steer the current turn…"
      : "Queue a follow-up message…"
  }
  return placeholder
}

export type FleetPiInputBarProps = Omit<
  InputBarProps,
  "leftActions" | "rightActions" | "status"
> & {
  mode: ChatMode
  modes?: ReadonlyArray<(typeof CHAT_MODES)[number]>
  permissionMode?: ChatPermissionMode
  onPermissionModeChange?: (mode: ChatPermissionMode) => void
  modelKey: string | undefined
  models: Array<PickerModelOption>
  isLoadingModels?: boolean
  status: ChatStatus
  infoDescription?: string | null
  steeringMode?: string
  onOpenProvidersSettings?: () => void
  insertPrompt?: { id: number; text: string }
  onModeChange: (mode: ChatMode) => void
  onModelChange: (modelKey: string) => void
  /**
   * When a slash suggestion is selected, return true to consume it
   * (clears the input instead of inserting the command text).
   */
  onSlashCommandSelect?: (item: SuggestionItem) => boolean | void
  /**
   * When the user sends a message that is a local UI slash command,
   * return true to skip prompting the agent.
   */
  onLocalSlashSubmit?: (message: string) => boolean
  /** Imperatively open the model picker (e.g. from `/model`). */
  modelPickerOpen?: boolean
  onModelPickerOpenChange?: (open: boolean) => void
}

export function FleetPiInputBar({
  mode,
  modes = CHAT_MODES,
  permissionMode,
  onPermissionModeChange,
  modelKey,
  models,
  isLoadingModels = false,
  status,
  infoDescription,
  steeringMode,
  onOpenProvidersSettings,
  insertPrompt,
  suggestions,
  placeholder,
  value: controlledValue,
  onChange: controlledOnChange,
  onModeChange,
  onModelChange,
  onStop,
  onSend,
  onSlashCommandSelect,
  onLocalSlashSubmit,
  modelPickerOpen,
  onModelPickerOpenChange,
  ...inputBarProps
}: FleetPiInputBarProps) {
  const displayStatus = status === "streaming" ? "ready" : status
  const [uncontrolledModelPickerOpen, setUncontrolledModelPickerOpen] =
    useState(false)
  const isModelPickerControlled = modelPickerOpen !== undefined
  const resolvedModelPickerOpen = isModelPickerControlled
    ? modelPickerOpen
    : uncontrolledModelPickerOpen

  const isInputControlled = controlledValue !== undefined
  const [localInput, setLocalInput] = useState("")
  const resolvedValue = isInputControlled ? controlledValue : localInput
  const handleInputChange = useCallback(
    (next: string) => {
      if (isInputControlled) {
        controlledOnChange?.(next)
      } else {
        setLocalInput(next)
      }
    },
    [controlledOnChange, isInputControlled]
  )

  const lastInsertedPromptIdRef = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!insertPrompt) return
    if (lastInsertedPromptIdRef.current === insertPrompt.id) return
    lastInsertedPromptIdRef.current = insertPrompt.id
    handleInputChange(insertPrompt.text)
  }, [handleInputChange, insertPrompt])

  const handleModelPickerOpenChange = useCallback(
    (open: boolean) => {
      if (!isModelPickerControlled) setUncontrolledModelPickerOpen(open)
      onModelPickerOpenChange?.(open)
    },
    [isModelPickerControlled, onModelPickerOpenChange]
  )

  const handleSend = useCallback(
    (message: { role: "user"; content: string }) => {
      if (onLocalSlashSubmit?.(message.content) === true) return
      onSend(message)
    },
    [onLocalSlashSubmit, onSend]
  )

  const effectivePlaceholder = resolveComposerPlaceholder(
    status,
    steeringMode,
    placeholder
  )

  return (
    <InputBar
      {...inputBarProps}
      value={resolvedValue}
      onChange={handleInputChange}
      focusSignal={insertPrompt?.id}
      placeholder={effectivePlaceholder}
      status={displayStatus}
      onSend={handleSend}
      onStop={onStop}
      onSlashCommandSelect={onSlashCommandSelect}
      suggestions={suggestions}
      infoBar={
        infoDescription
          ? { description: infoDescription, position: "top" }
          : undefined
      }
      leftActions={
        <>
          <ModeSelector
            modes={[...modes]}
            value={mode}
            onChange={(modeId) => onModeChange(modeId as ChatMode)}
          />
          {mode !== "plan" && onPermissionModeChange && (
            <PermissionSelector
              value={permissionMode ?? "manual"}
              onChange={onPermissionModeChange}
            />
          )}
          <ModelPicker
            models={models}
            value={modelKey}
            isLoading={isLoadingModels}
            onChange={onModelChange}
            onOpenSettings={onOpenProvidersSettings}
            open={resolvedModelPickerOpen}
            onOpenChange={handleModelPickerOpenChange}
            placeholder="Model"
          />
        </>
      }
      rightActions={<ChatStopControl status={status} onStop={onStop} />}
    />
  )
}
