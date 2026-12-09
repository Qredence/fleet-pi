import { createContext, useContext, useMemo, useState } from "react"

import { AgentChat } from "../../agent-elements/agent-chat"
import { cn } from "../../agent-elements/utils/cn"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "../../alert-dialog"
import { Button } from "../../button"
import { GenerativeTextRenderer } from "../../openui/inline-renderer"
import { PI_TOOL_RENDERERS } from "../pi/tool-renderers"

import {
  FleetPiInputBar,
  withFleetPiSuggestionStyles,
} from "./fleet-pi-input-bar"
import { FleetPiToolRenderer } from "./fleet-pi-tool-renderer"

import type { InputBarProps } from "../../agent-elements/input-bar"
import type { AgentChatProps } from "../../agent-elements/types"
import type { FleetPiInputBarProps } from "./fleet-pi-input-bar"
import type { ChatStatus } from "@workspace/pi-protocol/chat-types"

export type FleetPiAgentChatProps = Omit<
  AgentChatProps,
  "slots" | "toolRenderers" | "style" | "suggestions"
> & {
  toolRenderers?: AgentChatProps["toolRenderers"]
  suggestions?: AgentChatProps["suggestions"]
  className?: string
  archived?: boolean
  onDeleteArchived?: () => void
  inputBar: Omit<
    FleetPiInputBarProps,
    "onSend" | "onStop" | "status" | "suggestions"
  >
}

const InputBarPropsContext = createContext<{
  inputBar: FleetPiAgentChatProps["inputBar"]
  status: ChatStatus
  onStop: () => void
  archived?: boolean
  onDeleteArchived?: () => void
} | null>(null)

function ArchivedChatNotice({ onDelete }: { onDelete?: () => void }) {
  const [confirm, setConfirm] = useState(false)
  return (
    <div className="mx-auto mb-4 flex w-full max-w-an flex-wrap items-center justify-between gap-2 rounded-xl border bg-background px-4 py-3">
      <div role="status">
        <p className="text-sm font-medium">Archived chat</p>
        <p className="text-sm text-muted-foreground">
          Start a new chat to send a message.
        </p>
      </div>
      {onDelete && (
        <AlertDialog open={confirm} onOpenChange={setConfirm}>
          <Button size="sm" variant="ghost" onClick={() => setConfirm(true)}>
            Delete chat
          </Button>
          <AlertDialogContent>
            <AlertDialogTitle>Delete this archived chat?</AlertDialogTitle>
            <AlertDialogDescription>
              The conversation and its messages will be permanently deleted.
            </AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={onDelete}>
                Delete chat
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  )
}

function StableInputBarSlot(props: InputBarProps) {
  const ctx = useContext(InputBarPropsContext)
  if (!ctx) return null
  if (ctx.archived)
    return <ArchivedChatNotice onDelete={ctx.onDeleteArchived} />

  return (
    <FleetPiInputBar
      {...props}
      {...ctx.inputBar}
      status={ctx.status}
      onStop={ctx.onStop}
    />
  )
}

const fleetPiAgentChatSlots = {
  TextRenderer: GenerativeTextRenderer,
  InputBar: StableInputBarSlot,
  ToolRenderer: FleetPiToolRenderer,
}

export function FleetPiAgentChat({
  toolRenderers = PI_TOOL_RENDERERS,
  suggestions,
  status,
  onStop,
  inputBar,
  className,
  archived,
  onDeleteArchived,
  ...agentChatProps
}: FleetPiAgentChatProps) {
  const styledSuggestions = withFleetPiSuggestionStyles(suggestions)

  const contextValue = useMemo(
    () => ({ inputBar, status, onStop, archived, onDeleteArchived }),
    [inputBar, onStop, status, archived, onDeleteArchived]
  )

  return (
    <InputBarPropsContext.Provider value={contextValue}>
      <AgentChat
        {...agentChatProps}
        className={cn("fleet-pi-agent-chat", className)}
        status={status}
        onStop={onStop}
        suggestions={styledSuggestions}
        toolRenderers={toolRenderers}
        slots={fleetPiAgentChatSlots}
      />
    </InputBarPropsContext.Provider>
  )
}
