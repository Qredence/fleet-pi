import { CircleAlert, Search, X } from "lucide-react"
import { useMemo, useState } from "react"

import {
  ResourceChipSection,
  ResourceNotice,
  filterResourceGroups,
  getResourceGroups,
} from "./shared"
import { ResourcesSkeleton } from "./skeleton-loaders"

import type {
  ChatResourcesResponse,
  WorkspaceTreeResponse,
} from "@workspace/pi-protocol/chat-protocol"

export function ResourcesPanelContent({
  error,
  loading,
  onInsertCommand,
  onOpenResourcePath,
  resources,
  workspace,
}: {
  error?: Error | null
  loading: boolean
  onInsertCommand?: (command: string) => void
  onOpenResourcePath?: (path: string) => void
  resources: ChatResourcesResponse | null
  workspace: WorkspaceTreeResponse | null
}) {
  const [query, setQuery] = useState("")
  const groups = useMemo(
    () => getResourceGroups(resources, workspace),
    [resources, workspace]
  )
  const filteredGroups = useMemo(
    () => filterResourceGroups(groups, query),
    [groups, query]
  )
  const hasFilter = query.trim().length > 0

  return (
    <div className="flex min-w-0 flex-col">
      {error && (
        <ResourceNotice
          icon={CircleAlert}
          title="Unable to load resources"
          description={error.message}
        />
      )}
      {!error && loading && !resources && <ResourcesSkeleton />}
      {!error && resources ? (
        <>
          <div className="relative mb-1 flex shrink-0 items-center">
            <Search
              className="pointer-events-none absolute inset-s-2 size-3.5 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter resources…"
              aria-label="Filter Pi resources"
              className="h-7 w-full min-w-0 rounded-md border border-border/50 bg-background/70 ps-7 pe-7 text-label text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-foreground/10"
            />
            {hasFilter ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear resource filter"
                className="absolute inset-e-1.5 inline-flex size-5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-foreground/6 hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            ) : null}
          </div>
          {hasFilter && filteredGroups.length === 0 ? (
            <p className="px-2 py-6 text-center text-label text-pretty text-muted-foreground">
              No resources match &ldquo;{query.trim()}&rdquo;.
            </p>
          ) : (
            filteredGroups.map((group) => (
              <ResourceChipSection
                key={group.id}
                {...group}
                canInsertCommand={
                  group.id === "skills" || group.id === "prompts"
                }
                onInsertCommand={onInsertCommand}
                onOpenResourcePath={onOpenResourcePath}
              />
            ))
          )}
        </>
      ) : null}
    </div>
  )
}
