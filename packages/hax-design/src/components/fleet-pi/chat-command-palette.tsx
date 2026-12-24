"use client"

import {
  Cpu,
  Folder,
  GitFork,
  Hammer,
  History,
  Library,
  Monitor,
  Moon,
  Package,
  PanelRightClose,
  Plus,
  Settings,
  Sparkles,
  Square,
  Sun,
} from "lucide-react"
import { useEffect, useState } from "react"

import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "../command"

import type { RightPanel, ThemePreference } from "../../lib/canvas-utils"
import type {
  ChatMode,
  ChatSessionInfo,
} from "@workspace/pi-protocol/chat-protocol"

export type CommandPaletteProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: ChatMode
  onModeChange: (mode: ChatMode) => void
  onNewSession: () => void
  onStop: () => void
  onResumeSession: (session: ChatSessionInfo) => void
  onSetRightPanel: (panel: RightPanel) => void
  onThemeChange: (theme: ThemePreference) => void
  onOpenSettings?: (tab?: string) => void
  onOpenModelPicker?: () => void
  onForkSession?: () => void
  onCloseRightPanel?: () => void
  hasOpenRightPanel?: boolean
  sessions: Array<ChatSessionInfo>
  isStreaming: boolean
  themePreference: ThemePreference
  agentOnly?: boolean
  enableShortcut?: boolean
}

export function ChatCommandPalette({
  open,
  onOpenChange,
  mode,
  onModeChange,
  onNewSession,
  onStop,
  onResumeSession,
  onSetRightPanel,
  onThemeChange,
  onOpenSettings,
  onOpenModelPicker,
  onForkSession,
  onCloseRightPanel,
  hasOpenRightPanel = false,
  sessions,
  isStreaming,
  themePreference,
  agentOnly = false,
  enableShortcut = true,
}: CommandPaletteProps) {
  const [search, setSearch] = useState("")

  useEffect(() => {
    if (!enableShortcut) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        !event.altKey &&
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault()
        onOpenChange(!open)
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [enableShortcut, open, onOpenChange])

  useEffect(() => {
    if (open) setSearch("")
  }, [open])

  const handleSelect = (callback: () => void) => {
    callback()
    onOpenChange(false)
  }

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput
        placeholder="Type a command or search..."
        value={search}
        onValueChange={setSearch}
      />
      <CommandList>
        <CommandEmpty>No commands found.</CommandEmpty>

        <CommandGroup heading="Actions">
          <CommandItem
            onSelect={() => handleSelect(onNewSession)}
            keywords={["new", "session", "chat"]}
          >
            <Plus className="mr-2 size-4" />
            <span>New session</span>
            <CommandShortcut>/new</CommandShortcut>
          </CommandItem>
          {isStreaming && (
            <CommandItem
              onSelect={() => handleSelect(onStop)}
              keywords={["stop", "abort", "cancel"]}
            >
              <Square className="mr-2 size-4" />
              <span>Stop generation</span>
            </CommandItem>
          )}
          {onOpenModelPicker && (
            <CommandItem
              onSelect={() => handleSelect(onOpenModelPicker)}
              keywords={["model", "switch", "llm", "picker"]}
            >
              <Cpu className="mr-2 size-4" />
              <span>Switch model</span>
              <CommandShortcut>/model</CommandShortcut>
            </CommandItem>
          )}
          {onForkSession && (
            <CommandItem
              onSelect={() => handleSelect(onForkSession)}
              keywords={["fork", "session", "branch", "duplicate"]}
            >
              <GitFork className="mr-2 size-4" />
              <span>Fork session</span>
            </CommandItem>
          )}
          {onOpenSettings && (
            <CommandItem
              onSelect={() => handleSelect(() => onOpenSettings())}
              keywords={[
                "settings",
                "preferences",
                "config",
                "providers",
                "account",
              ]}
            >
              <Settings className="mr-2 size-4" />
              <span>Open Settings</span>
              <CommandShortcut>/settings</CommandShortcut>
            </CommandItem>
          )}
          {mode !== "agent" && (
            <CommandItem
              onSelect={() => handleSelect(() => onModeChange("agent"))}
              keywords={["mode", "agent", "switch"]}
            >
              <Sparkles className="mr-2 size-4" />
              <span>Switch to Agent mode</span>
            </CommandItem>
          )}
          {mode !== "plan" && !agentOnly && (
            <CommandItem
              onSelect={() => handleSelect(() => onModeChange("plan"))}
              keywords={["mode", "plan", "switch"]}
            >
              <Sparkles className="mr-2 size-4" />
              <span>Switch to Plan mode</span>
            </CommandItem>
          )}
          {mode !== "harness" && !agentOnly && (
            <CommandItem
              onSelect={() => handleSelect(() => onModeChange("harness"))}
              keywords={["mode", "harness", "workspace", "architecture"]}
            >
              <Hammer className="mr-2 size-4" />
              <span>Switch to Harness mode</span>
            </CommandItem>
          )}
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading="Panels">
          <CommandItem
            onSelect={() => handleSelect(() => onSetRightPanel("resources"))}
            keywords={["resources", "skills", "panels"]}
          >
            <Library className="mr-2 size-4" />
            <span>Open Pi Resources</span>
          </CommandItem>
          <CommandItem
            onSelect={() => handleSelect(() => onSetRightPanel("workspace"))}
            keywords={["workspace", "files", "panels"]}
          >
            <Folder className="mr-2 size-4" />
            <span>Open Workspace</span>
          </CommandItem>
          <CommandItem
            onSelect={() => handleSelect(() => onSetRightPanel("artifacts"))}
            keywords={["artifacts", "reports", "datasets", "panels"]}
          >
            <Package className="mr-2 size-4" />
            <span>Open Artifacts</span>
          </CommandItem>
          {hasOpenRightPanel && onCloseRightPanel && (
            <CommandItem
              onSelect={() => handleSelect(onCloseRightPanel)}
              keywords={["close", "hide", "panel", "sidebar"]}
            >
              <PanelRightClose className="me-2 size-4" />
              <span>Close right panel</span>
              <CommandShortcut>Esc</CommandShortcut>
            </CommandItem>
          )}
        </CommandGroup>

        {sessions.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Sessions">
              {sessions.map((session) => {
                const label =
                  session.name || session.firstMessage || session.id.slice(0, 8)
                return (
                  <CommandItem
                    key={session.id}
                    onSelect={() =>
                      handleSelect(() => onResumeSession(session))
                    }
                    keywords={["session", label]}
                  >
                    <History className="mr-2 size-4" />
                    <span className="truncate">{label}</span>
                  </CommandItem>
                )
              })}
            </CommandGroup>
          </>
        )}

        <CommandSeparator />

        <CommandGroup heading="Theme">
          {/* CommandItem renders its built-in <Check> icon when data-checked="true". */}
          <CommandItem
            data-checked={themePreference === "light" ? "true" : undefined}
            onSelect={() => handleSelect(() => onThemeChange("light"))}
            keywords={["theme", "light"]}
          >
            <Sun className="mr-2 size-4" />
            <span>Light</span>
          </CommandItem>
          <CommandItem
            data-checked={themePreference === "dark" ? "true" : undefined}
            onSelect={() => handleSelect(() => onThemeChange("dark"))}
            keywords={["theme", "dark"]}
          >
            <Moon className="mr-2 size-4" />
            <span>Dark</span>
          </CommandItem>
          <CommandItem
            data-checked={themePreference === "system" ? "true" : undefined}
            onSelect={() => handleSelect(() => onThemeChange("system"))}
            keywords={["theme", "system"]}
          >
            <Monitor className="mr-2 size-4" />
            <span>System</span>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  )
}
