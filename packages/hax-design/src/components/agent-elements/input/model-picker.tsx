"use client"

import {
  IconCheck,
  IconChevronDown,
  IconSearch,
  IconX,
} from "@tabler/icons-react"
import { memo, useCallback, useMemo, useState } from "react"

import { cn } from "../utils/cn"

import { Popover } from "./popover"

import type { ModelOption } from "../types"

export type PickerModelOption = ModelOption & {
  provider?: string
  modelId?: string
}

export type ModelPickerProps = {
  models: Array<PickerModelOption>
  value?: string
  defaultValue?: string
  onChange?: (modelId: string) => void
  onOpenSettings?: () => void
  placeholder?: string
  className?: string
  isLoading?: boolean
  /** Controlled open state for the model popover. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

const MODEL_SEARCH_THRESHOLD = 6

const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  anthropic: "Anthropic",
  "github-copilot": "GitHub Copilot",
  google: "Google",
  "google-vertex": "Google Vertex",
  groq: "Groq",
  mistral: "Mistral",
  openai: "OpenAI",
  "openai-chat-completions": "OpenAI Compatible",
  "openai-codex": "OpenAI Codex",
  openrouter: "OpenRouter",
  xai: "xAI",
}

export function resolveModelProvider(model: PickerModelOption): string {
  if (model.provider?.trim()) return model.provider.trim()
  const slashIndex = model.id.indexOf("/")
  return slashIndex > 0 ? model.id.slice(0, slashIndex) : ""
}

export function formatPickerProviderLabel(provider: string): string {
  if (!provider) return "Other"
  const lower = provider.toLowerCase()
  if (lower in PROVIDER_DISPLAY_NAMES) return PROVIDER_DISPLAY_NAMES[lower]
  if (lower.startsWith("custom+")) {
    return provider.slice("custom+".length).replace(/[-_]+/g, " ")
  }
  if (lower.startsWith("openai-chat-completions+")) {
    return provider
      .slice("openai-chat-completions+".length)
      .replace(/[-_]+/g, " ")
  }
  return provider
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ")
}

export function filterPickerModels(
  models: Array<PickerModelOption>,
  query: string
): Array<PickerModelOption> {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return models
  return models.filter((model) =>
    [
      model.name,
      model.id,
      model.version,
      model.modelId,
      resolveModelProvider(model),
      formatPickerProviderLabel(resolveModelProvider(model)),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(normalized)
  )
}

export function groupModelsByProvider(models: Array<PickerModelOption>): Array<{
  provider: string
  label: string
  models: Array<PickerModelOption>
}> {
  const groups = new Map<string, Array<PickerModelOption>>()
  for (const model of models) {
    const provider = resolveModelProvider(model)
    const bucket = groups.get(provider)
    if (bucket) bucket.push(model)
    else groups.set(provider, [model])
  }
  return [...groups.entries()].map(([provider, groupModels]) => ({
    provider,
    label: formatPickerProviderLabel(provider),
    models: groupModels,
  }))
}

export const ModelPicker = memo(function ModelPickerComponent({
  models,
  value,
  defaultValue,
  onChange,
  onOpenSettings,
  placeholder = "Auto",
  className,
  isLoading = false,
  open: controlledOpen,
  onOpenChange,
}: ModelPickerProps) {
  const isControlled = value !== undefined
  const [internalValue, setInternalValue] = useState(defaultValue)
  const [search, setSearch] = useState("")
  const activeId = isControlled ? value : internalValue
  const activeModel = models.find((m) => m.id === activeId) ?? models[0]
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const isOpenControlled = controlledOpen !== undefined
  const open = isOpenControlled ? controlledOpen : uncontrolledOpen

  const showSearch = models.length > MODEL_SEARCH_THRESHOLD
  const filteredModels = useMemo(
    () => (showSearch ? filterPickerModels(models, search) : models),
    [models, search, showSearch]
  )
  const groups = useMemo(
    () => groupModelsByProvider(filteredModels),
    [filteredModels]
  )
  const showProviderHeaders =
    groups.length > 1 ||
    (groups.length === 1 && groups[0].provider !== "" && showSearch)

  const scrollActiveModelIntoView = useCallback(() => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const node = document.querySelector<HTMLElement>(
          '[data-agent-model-picker-active="true"]'
        )
        const popup = node?.closest<HTMLElement>('[role="dialog"]')
        if (!node || !popup) return

        popup.scrollTop = Math.max(
          0,
          node.offsetTop - popup.clientHeight / 2 + node.clientHeight / 2
        )
      })
    })
  }, [])

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!isOpenControlled) setUncontrolledOpen(nextOpen)
      if (!nextOpen) setSearch("")
      onOpenChange?.(nextOpen)
      if (nextOpen) scrollActiveModelIntoView()
    },
    [isOpenControlled, onOpenChange, scrollActiveModelIntoView]
  )

  const handleSelect = useCallback(
    (id: string) => {
      if (!isControlled) setInternalValue(id)
      onChange?.(id)
      handleOpenChange(false)
    },
    [handleOpenChange, isControlled, onChange]
  )

  const renderModelRow = (model: PickerModelOption) => {
    const isActive = model.id === activeModel?.id
    return (
      <button
        key={model.id}
        type="button"
        aria-current={isActive ? "true" : undefined}
        data-agent-model-picker-active={isActive ? "true" : undefined}
        onClick={() => handleSelect(model.id)}
        className={cn(
          "flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-[6px] px-2 py-2 text-left text-[12px] leading-4 text-an-foreground transition-[background-color,transform] duration-150 hover:bg-foreground/6 active:scale-[0.96]",
          isActive && "bg-foreground/6"
        )}
      >
        <span className="min-w-0 flex-1 truncate">
          {model.name}
          {model.version && (
            <span className="ml-1 text-foreground/60">{model.version}</span>
          )}
        </span>
        {isActive && (
          <IconCheck className="size-3.5 shrink-0 text-foreground/70" />
        )}
      </button>
    )
  }

  return (
    <Popover
      open={open}
      onOpenChange={handleOpenChange}
      side="top"
      align="start"
      className="w-70"
      trigger={
        <button
          type="button"
          className={cn(
            "relative inline-flex h-7 max-w-full cursor-pointer items-center gap-1 rounded-full px-2 text-[12px] leading-4 text-foreground/60 transition-[background-color,color,transform] duration-150 after:absolute after:inset-x-0 after:-top-1.5 after:-bottom-1.5 hover:bg-foreground/6 hover:text-foreground/80 active:scale-[0.96]",
            className
          )}
          aria-label="Select model"
        >
          <span className="min-w-0 truncate font-medium">
            {activeModel?.name ?? (isLoading ? "Loading models…" : placeholder)}
          </span>
          {activeModel?.version && (
            <span className="shrink-0 font-normal text-foreground/50">
              {activeModel.version}
            </span>
          )}
          <IconChevronDown className="size-3 shrink-0 text-foreground/60" />
        </button>
      }
    >
      {models.length === 0 ? (
        isLoading ? (
          <div className="px-2 py-3 text-center">
            <p className="text-xs leading-4 text-pretty text-foreground/60">
              Loading models…
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 px-2 py-3 text-center">
            <p className="text-xs leading-4 text-pretty text-foreground/60">
              No models configured yet.
            </p>
            {onOpenSettings ? (
              <button
                type="button"
                onClick={() => {
                  handleOpenChange(false)
                  onOpenSettings()
                }}
                className="inline-flex h-7 cursor-pointer items-center rounded-md border border-border/70 bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                Configure providers in Settings
              </button>
            ) : (
              <p className="text-xs leading-4 text-pretty text-foreground/50">
                Configure providers in Settings to add models.
              </p>
            )}
          </div>
        )
      ) : (
        <>
          {showSearch ? (
            <div className="sticky top-0 z-10 mb-1 bg-an-background p-1">
              <div className="relative flex items-center">
                <IconSearch
                  className="pointer-events-none absolute inset-s-2 size-3.5 text-foreground/50"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Filter models…"
                  aria-label="Filter models"
                  className="h-7 w-full min-w-0 rounded-sm border border-an-border-color bg-an-background ps-7 pe-7 text-xs text-an-foreground outline-none placeholder:text-foreground/50 focus-visible:ring-2 focus-visible:ring-ring/50"
                />
                {search ? (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    aria-label="Clear model filter"
                    className="absolute inset-e-1.5 inline-flex size-5 cursor-pointer items-center justify-center rounded-sm text-foreground/50 transition-colors hover:bg-foreground/6 hover:text-foreground"
                  >
                    <IconX className="size-3" />
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          {filteredModels.length === 0 ? (
            <p className="px-2 py-3 text-center text-xs text-pretty text-foreground/60">
              No models match your search.
            </p>
          ) : showProviderHeaders ? (
            <div className="flex flex-col gap-1">
              {groups.map((group) => (
                <div key={group.provider || "other"} className="flex flex-col">
                  <div className="px-2 pt-1.5 pb-0.5 text-xs font-medium tracking-wide text-foreground/55 uppercase">
                    {group.label}
                  </div>
                  {group.models.map(renderModelRow)}
                </div>
              ))}
            </div>
          ) : (
            filteredModels.map(renderModelRow)
          )}
        </>
      )}
    </Popover>
  )
})
