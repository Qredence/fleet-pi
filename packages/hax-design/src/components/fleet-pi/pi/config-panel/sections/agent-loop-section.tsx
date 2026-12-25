import { useState } from "react"

import { CHAT_PERMISSION_MODES } from "../../../../../lib/pi/chat-helpers"
import { Button } from "../../../../button"
import { Input } from "../../../../input"
import { Select } from "../../../../select"
import { Switch } from "../../../../switch"
import { Textarea } from "../../../../textarea"
import { ItemRow } from "../../../primitives/item-row"

import type {
  ChatDeliveryMode,
  ChatMcpProtocol,
  ChatPermissionMode,
  ChatPiSettings,
  ChatPiSettingsUpdate,
  ChatThinkingLevel,
} from "@workspace/pi-protocol/chat-protocol"

const PERMISSION_OPTIONS: Array<{
  value: ChatPermissionMode
  label: string
}> = CHAT_PERMISSION_MODES.map((option) => ({
  value: option.id,
  label: option.label,
}))

const THINKING_OPTIONS: Array<{ value: ChatThinkingLevel; label: string }> = [
  { value: "off", label: "Off" },
  { value: "minimal", label: "Minimal" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra high" },
  { value: "max", label: "Max" },
]

const DELIVERY_OPTIONS: Array<{ value: ChatDeliveryMode; label: string }> = [
  { value: "all", label: "All" },
  { value: "one-at-a-time", label: "One at a time" },
]

export function AgentLoopSection({
  onSave,
  saving,
  settings,
}: {
  onSave: (update: ChatPiSettingsUpdate) => Promise<void>
  saving: boolean
  settings: ChatPiSettings | null
}) {
  const disabled = !settings || saving
  const activePermissionMode = settings?.permissionMode ?? "manual"
  const activePermissionDescription =
    CHAT_PERMISSION_MODES.find((option) => option.id === activePermissionMode)
      ?.description ?? "Ask before edits and shell commands"
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h3 className="text-lg font-medium">Agent loop</h3>
        <p className="text-sm text-muted-foreground">
          Tool permissions, compaction, retry, thinking, and queue behavior for
          hosted turns.
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <ItemRow
          title="Tool permissions"
          subtitle={activePermissionDescription}
          trailing={
            <Select
              aria-label="Tool permissions"
              className="w-40"
              disabled={disabled}
              onValueChange={(value) =>
                void onSave({
                  permissionMode: value as ChatPermissionMode,
                })
              }
              options={PERMISSION_OPTIONS}
              value={activePermissionMode}
            />
          }
        />
        <ItemRow
          title="Compaction"
          subtitle="Summarize context before the window fills."
          trailing={
            <Switch
              aria-label="Compaction"
              checked={settings?.compaction.enabled ?? false}
              disabled={disabled}
              onCheckedChange={(checked) =>
                void onSave({
                  compaction: { enabled: checked },
                })
              }
            />
          }
        />
        <NumberRow
          disabled={disabled}
          label="Reserve tokens"
          value={settings?.compaction.reserveTokens}
          onCommit={(reserveTokens) =>
            onSave({ compaction: { reserveTokens } })
          }
        />
        <NumberRow
          disabled={disabled}
          label="Keep recent tokens"
          value={settings?.compaction.keepRecentTokens}
          onCommit={(keepRecentTokens) =>
            onSave({ compaction: { keepRecentTokens } })
          }
        />
        <NumberRow
          disabled={disabled}
          label="Background tokens"
          value={settings?.compaction.backgroundTokens ?? 0}
          onCommit={(backgroundTokens) =>
            onSave({ compaction: { backgroundTokens } })
          }
        />
        <ItemRow
          title="Retry"
          subtitle="Replay a failed generation up to the saved maximum."
          trailing={
            <Switch
              aria-label="Retry"
              checked={settings?.retry.enabled ?? false}
              disabled={disabled}
              onCheckedChange={(checked) =>
                void onSave({ retry: { enabled: checked } })
              }
            />
          }
        />
        <NumberRow
          disabled={disabled}
          label="Max retries"
          value={settings?.retry.maxRetries}
          onCommit={(maxRetries) => onSave({ retry: { maxRetries } })}
        />
        <NumberRow
          disabled={disabled}
          label="Retry delay (ms)"
          value={settings?.retry.baseDelayMs}
          onCommit={(baseDelayMs) => onSave({ retry: { baseDelayMs } })}
        />
        <NumberRow
          disabled={disabled}
          label="Max agent delay (ms)"
          value={settings?.retry.maxAgentDelayMs ?? 0}
          onCommit={(maxAgentDelayMs) => onSave({ retry: { maxAgentDelayMs } })}
        />
        <ItemRow
          title="Thinking"
          subtitle="Used when a new hosted conversation starts."
          trailing={
            <Select
              aria-label="Thinking level"
              className="w-40"
              disabled={disabled}
              onValueChange={(value) =>
                void onSave({
                  defaultThinkingLevel: value as ChatThinkingLevel,
                })
              }
              options={THINKING_OPTIONS}
              value={settings?.defaultThinkingLevel ?? "off"}
            />
          }
        />
        <ItemRow
          title="Steering"
          subtitle="How steered prompts drain while a turn is busy."
          trailing={
            <Select
              aria-label="Steering mode"
              className="w-40"
              disabled={disabled}
              onValueChange={(value) =>
                void onSave({ steeringMode: value as ChatDeliveryMode })
              }
              options={DELIVERY_OPTIONS}
              value={settings?.steeringMode ?? "all"}
            />
          }
        />
        <ItemRow
          title="Follow-up"
          subtitle="How queued follow-ups drain after the turn settles."
          trailing={
            <Select
              aria-label="Follow-up mode"
              className="w-40"
              disabled={disabled}
              onValueChange={(value) =>
                void onSave({ followUpMode: value as ChatDeliveryMode })
              }
              options={DELIVERY_OPTIONS}
              value={settings?.followUpMode ?? "one-at-a-time"}
            />
          }
        />
        <ItemRow
          title="Code mode"
          subtitle="Off until you enable it. Plan mode never offers the tool."
          trailing={
            <Switch
              aria-label="Code mode"
              checked={settings?.codemode?.enabled ?? false}
              disabled={disabled}
              onCheckedChange={(checked) =>
                void onSave({
                  codemode: {
                    enabled: checked,
                    inlineBudget: settings?.codemode?.inlineBudget ?? 0,
                  },
                })
              }
            />
          }
        />
        <NumberRow
          disabled={disabled}
          label="Code mode inline budget"
          value={settings?.codemode?.inlineBudget ?? 0}
          onCommit={(inlineBudget) =>
            onSave({
              codemode: {
                enabled: settings?.codemode?.enabled ?? false,
                inlineBudget,
              },
            })
          }
        />
        <McpServerList
          disabled={disabled}
          servers={settings?.mcpServers ?? []}
          onSave={onSave}
        />
      </div>
    </div>
  )
}

const MCP_PROTOCOL_OPTIONS: Array<{ value: ChatMcpProtocol; label: string }> = [
  { value: "auto", label: "Automatic" },
  { value: "legacy", label: "2025-compatible" },
  { value: "2026-07-28", label: "2026-07-28" },
]

function McpServerList({
  disabled,
  onSave,
  servers,
}: {
  disabled: boolean
  onSave: (update: ChatPiSettingsUpdate) => Promise<void>
  servers: NonNullable<ChatPiSettings["mcpServers"]>
}) {
  const [name, setName] = useState("")
  const [url, setUrl] = useState("")
  const [headers, setHeaders] = useState("")
  const [protocol, setProtocol] = useState<ChatMcpProtocol>("auto")
  const [error, setError] = useState<string | undefined>()
  return (
    <div className="flex flex-col gap-2">
      <ItemRow
        interactive={false}
        title="MCP servers"
        subtitle="HTTPS only. Tools appear after the next hosted turn reloads."
      />
      {servers.map((server) => (
        <ItemRow
          key={`${server.name}:${server.url}`}
          title={server.name}
          subtitle={server.url}
          trailing={
            <div className="flex items-center gap-2">
              <Select
                aria-label={server.name + " protocol"}
                className="w-37.5"
                disabled={disabled}
                options={MCP_PROTOCOL_OPTIONS}
                value={server.protocol ?? "auto"}
                onValueChange={(value) => {
                  if (
                    value !== "auto" &&
                    value !== "legacy" &&
                    value !== "2026-07-28"
                  )
                    return
                  setError(undefined)
                  void onSave({
                    mcpServers: servers.map((item) =>
                      item === server ? { ...item, protocol: value } : item
                    ),
                  }).catch((failure: unknown) =>
                    setError(
                      failure instanceof Error
                        ? failure.message
                        : "Could not save the MCP server."
                    )
                  )
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={() =>
                  void onSave({
                    mcpServers: servers.filter(
                      (item) => item.name !== server.name
                    ),
                  })
                }
              >
                Remove
              </Button>
            </div>
          }
        />
      ))}
      <ItemRow
        title="Server name"
        trailing={
          <Input
            aria-label="MCP server name"
            className="w-45"
            disabled={disabled}
            onChange={(event) => setName(event.target.value)}
            value={name}
          />
        }
      />
      <ItemRow
        title="HTTPS URL"
        trailing={
          <Input
            aria-label="MCP server URL"
            className="w-55"
            disabled={disabled}
            onChange={(event) => setUrl(event.target.value)}
            value={url}
          />
        }
      />
      <ItemRow
        title="Protocol"
        trailing={
          <Select
            aria-label="MCP server protocol"
            className="w-37.5"
            disabled={disabled}
            options={MCP_PROTOCOL_OPTIONS}
            value={protocol}
            onValueChange={(value) => {
              if (
                value === "auto" ||
                value === "legacy" ||
                value === "2026-07-28"
              )
                setProtocol(value)
            }}
          />
        }
      />
      <ItemRow
        title="Headers"
        subtitle="Optional. One Name=value pair per line."
        trailing={
          <Textarea
            aria-label="MCP server headers"
            autoComplete="off"
            className="min-h-12 w-55"
            disabled={disabled}
            rows={2}
            onChange={(event) => setHeaders(event.target.value)}
            value={headers}
          />
        }
      />
      {error ? <p className="px-1 text-xs text-destructive">{error}</p> : null}
      <Button
        type="button"
        variant="outline"
        disabled={disabled}
        onClick={() => {
          let parsed: URL
          try {
            parsed = new URL(url)
          } catch {
            setError("Enter an HTTPS URL.")
            return
          }
          if (parsed.protocol !== "https:" || !name.trim()) {
            setError("MCP servers need a name and an HTTPS URL.")
            return
          }
          const parsedHeaders = parseMcpHeaders(headers)
          if (parsedHeaders === null) {
            setError("Headers use one Name=value pair per line.")
            return
          }
          setError(undefined)
          void onSave({
            mcpServers: [
              ...servers.filter((item) => item.name !== name.trim()),
              {
                name: name.trim(),
                url: parsed.toString(),
                protocol,
                ...(parsedHeaders ? { headers: parsedHeaders } : {}),
              },
            ],
          })
            .then(() => {
              setName("")
              setUrl("")
              setHeaders("")
              setProtocol("auto")
            })
            .catch((failure: unknown) => {
              setError(
                failure instanceof Error
                  ? failure.message
                  : "Could not save the MCP server."
              )
            })
        }}
      >
        Add MCP server
      </Button>
    </div>
  )
}

function parseMcpHeaders(
  value: string
): Record<string, string> | null | undefined {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const headers: Record<string, string> = {}
  for (const line of trimmed.split("\n")) {
    const splitAt = line.indexOf("=")
    const key = splitAt > 0 ? line.slice(0, splitAt).trim() : ""
    const headerValue = splitAt > 0 ? line.slice(splitAt + 1).trim() : ""
    if (!key || !headerValue) return null
    headers[key] = headerValue
  }
  return headers
}

function NumberRow({
  disabled,
  label,
  onCommit,
  value,
}: {
  disabled: boolean
  label: string
  onCommit: (value: number) => Promise<void>
  value: number | undefined
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [pendingValue, setPendingValue] = useState<number | null>(null)
  const shown =
    draft ??
    (pendingValue !== null
      ? String(pendingValue)
      : value === undefined
        ? ""
        : String(value))

  const commitDraft = () => {
    if (draft === null) return
    const trimmed = draft.trim()
    const next = Number(trimmed)
    setDraft(null)
    if (!trimmed || !Number.isInteger(next) || next < 0 || next === value) {
      return
    }
    setPendingValue(next)
    void Promise.resolve(onCommit(next))
      .catch(() => undefined)
      .finally(() => {
        setPendingValue(null)
      })
  }

  return (
    <ItemRow
      title={label}
      trailing={
        <Input
          aria-label={label}
          className="w-35"
          disabled={disabled}
          inputMode="numeric"
          onBlur={commitDraft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              commitDraft()
            } else if (event.key === "Escape") {
              setDraft(null)
            }
          }}
          value={shown}
        />
      }
    />
  )
}
