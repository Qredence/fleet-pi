import { HoverCard, HoverCardContent, HoverCardTrigger } from "../../hover-card"
import { Progress, ProgressLabel, ProgressValue } from "../../progress"

import type { ChatUsageSnapshot } from "@workspace/pi-protocol/chat-protocol"

function formatCount(value: number) {
  return new Intl.NumberFormat("en", { maximumFractionDigits: 0 }).format(value)
}

export function UsageHoverCard({
  usage,
  contextWindow,
}: {
  usage: ChatUsageSnapshot
  contextWindow?: number
}) {
  const percent =
    contextWindow && contextWindow > 0
      ? Math.min(100, (usage.totalTokens / contextWindow) * 100)
      : undefined
  return (
    <HoverCard>
      <HoverCardTrigger
        render={
          <button
            type="button"
            className="rounded-full bg-sidebar px-3 py-1 text-sm text-muted-foreground"
          />
        }
      >
        {formatCount(usage.totalTokens)} tokens
      </HoverCardTrigger>
      <HoverCardContent className="flex w-64 flex-col gap-2">
        <p className="text-sm text-foreground">
          {formatCount(usage.input)} in · {formatCount(usage.output)} out
        </p>
        {usage.cost !== undefined ? (
          <p className="text-sm text-muted-foreground">
            ${usage.cost.toFixed(4)}
          </p>
        ) : null}
        {percent !== undefined ? (
          <Progress value={percent}>
            <ProgressLabel>Context</ProgressLabel>
            <ProgressValue />
          </Progress>
        ) : null}
      </HoverCardContent>
    </HoverCard>
  )
}
