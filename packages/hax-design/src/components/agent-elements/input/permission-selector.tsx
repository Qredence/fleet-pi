"use client"

import { IconCheck, IconChevronDown } from "@tabler/icons-react"
import { memo, useCallback, useState } from "react"

import { CHAT_PERMISSION_MODES } from "../../../lib/pi/chat-helpers"
import { cn } from "../utils/cn"

import { Popover } from "./popover"

import type { ChatPermissionModeOption } from "../../../lib/pi/chat-helpers"
import type { ChatPermissionMode } from "@workspace/pi-protocol/chat-protocol"

export type PermissionSelectorProps = {
  options?: ReadonlyArray<ChatPermissionModeOption>
  value?: ChatPermissionMode
  onChange?: (mode: ChatPermissionMode) => void
  className?: string
}

export const PermissionSelector = memo(function PermissionSelectorComponent({
  options = CHAT_PERMISSION_MODES,
  value = "manual",
  onChange,
  className,
}: PermissionSelectorProps) {
  const activeOption =
    options.find((option) => option.id === value) ?? options[0]
  const [open, setOpen] = useState(false)

  const handleSelect = useCallback(
    (nextMode: ChatPermissionMode) => {
      onChange?.(nextMode)
      setOpen(false)
    },
    [onChange]
  )

  if (options.length === 0 || !activeOption) return null
  const ActiveIcon = activeOption.icon
  const isFull = activeOption.id === "full"

  const trigger = (
    <button
      type="button"
      className={cn(
        "relative inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2 text-xs leading-4 text-foreground/60 transition-[background-color,color,scale] duration-150 after:absolute after:inset-x-0 after:-top-1.5 after:-bottom-1.5 hover:bg-foreground/6 hover:text-foreground/80 active:scale-[0.96]",
        isFull && "text-warning-foreground hover:text-warning-foreground",
        className
      )}
      aria-label="Select tool permissions"
      title={`Tool permissions: ${activeOption.label} — ${activeOption.description}`}
    >
      <ActiveIcon className="size-3.5 shrink-0" />
      <span className="font-medium">{activeOption.label}</span>
      <IconChevronDown
        className={cn(
          "size-3",
          isFull ? "text-warning-foreground/80" : "text-foreground/60"
        )}
      />
    </button>
  )

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="top"
      align="start"
      trigger={trigger}
    >
      {options.map((option) => {
        const isActive = option.id === activeOption.id
        const Icon = option.icon
        const optionIsFull = option.id === "full"
        return (
          <button
            key={option.id}
            type="button"
            onClick={() => handleSelect(option.id)}
            className={cn(
              "flex w-full cursor-pointer items-start gap-2 rounded-md px-2 py-2 text-start text-xs leading-4 text-foreground transition-[background-color,scale] duration-150 hover:bg-foreground/6 active:scale-[0.96]",
              isActive && "bg-foreground/6"
            )}
          >
            <Icon
              className={cn(
                "mt-0.5 size-3.5 shrink-0",
                optionIsFull && "text-warning-foreground"
              )}
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{option.label}</span>
              <span className="block text-foreground/60">
                {option.description}
              </span>
            </span>
            {isActive && (
              <IconCheck className="mt-0.5 size-3.5 shrink-0 text-foreground/60" />
            )}
          </button>
        )
      })}
    </Popover>
  )
})
