import {
  ArrowUpRight,
  BookOpen,
  ClipboardList,
  CornerDownLeft,
  FileText,
  Package,
  Palette,
  Plug,
} from "lucide-react"

import { cn } from "../../../lib/utils"
import { normalizeWorkspaceFilePath } from "../../../lib/workspace-path-nav"
import { RowSurface } from "../primitives/surface"
import { fleetPiRowSurface } from "../styles/tokens"

import type {
  ChatResourceInfo,
  ChatResourcesResponse,
  WorkspaceTreeNode,
  WorkspaceTreeResponse,
} from "@workspace/pi-protocol/chat-protocol"
import type { LucideIcon } from "lucide-react"

export type ResourceGroupId =
  | "skills"
  | "prompts"
  | "extensions"
  | "packages"
  | "themes"
  | "agentsFiles"

export type ResourceGroup = {
  id: ResourceGroupId
  label: string
  icon: LucideIcon
  items: Array<ChatResourceInfo>
}

export function getResourceGroups(
  resources: ChatResourcesResponse | null,
  workspace: WorkspaceTreeResponse | null
): Array<ResourceGroup> {
  return [
    {
      id: "skills",
      label: "Skills",
      icon: BookOpen,
      items: mergeResourceItems(
        resources?.skills.filter((skill) => skill.installedInWorkspace) ?? [],
        getWorkspaceSkillResources(workspace)
      ),
    },
    {
      id: "prompts",
      label: "Prompts",
      icon: FileText,
      items: resources?.prompts ?? [],
    },
    {
      id: "extensions",
      label: "Extensions",
      icon: Plug,
      items: resources?.extensions ?? [],
    },
    {
      id: "packages",
      label: "Packages",
      icon: Package,
      items: resources?.packages ?? [],
    },
    {
      id: "themes",
      label: "Themes",
      icon: Palette,
      items: resources?.themes ?? [],
    },
    {
      id: "agentsFiles",
      label: "Context",
      icon: ClipboardList,
      items: resources?.agentsFiles ?? [],
    },
  ]
}

export function filterResourceGroups(
  groups: Array<ResourceGroup>,
  query: string
): Array<ResourceGroup> {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return groups

  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) =>
        [
          item.name,
          item.description,
          item.source,
          item.activationStatus,
          item.workspacePath,
          item.path,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(normalized)
      ),
    }))
    .filter((group) => group.items.length > 0)
}

export function countWorkspaceFiles(nodes: Array<WorkspaceTreeNode>): number {
  return nodes.reduce((count, node) => {
    if (node.type === "file") return count + 1
    if (!node.children?.length) return count
    return count + countWorkspaceFiles(node.children)
  }, 0)
}

export function findWorkspaceNode(
  nodes: Array<WorkspaceTreeNode>,
  path: string
): WorkspaceTreeNode | null {
  for (const node of nodes) {
    if (node.path === path) return node
    const child = node.children ? findWorkspaceNode(node.children, path) : null
    if (child) return child
  }

  return null
}

export function getWorkspaceSkillResources(
  workspace: WorkspaceTreeResponse | null
): Array<ChatResourceInfo> {
  if (!workspace) return []

  const skillsRoot = findWorkspaceNode(
    workspace.nodes,
    "agent-workspace/pi/skills"
  )
  if (!skillsRoot?.children?.length) return []

  return skillsRoot.children
    .filter((node) => node.type === "directory")
    .flatMap((node) => {
      const skillFile =
        node.children?.find(
          (child) =>
            child.type === "file" && child.name.toLowerCase() === "skill.md"
        ) ?? null

      if (!skillFile) return []

      return [
        {
          name: node.name,
          path: skillFile.path,
          source: "workspace",
        },
      ]
    })
    .sort((left, right) => left.name.localeCompare(right.name))
}

const REPO_ANCHOR_MARKERS = [
  "agent-workspace/",
  "/.pi/",
  "/packages/",
  "/apps/",
] as const

export function displayResourcePath(path: string) {
  const normalized = path.replace(/\\/g, "/")

  for (const marker of REPO_ANCHOR_MARKERS) {
    const index = normalized.indexOf(marker)
    if (index >= 0) {
      return marker.startsWith("/")
        ? normalized.slice(index + 1)
        : normalized.slice(index)
    }
  }

  const homeMatch = normalized.match(/^\/(?:Users|home)\/[^/]+\/(.+)$/)
  if (homeMatch?.[1]) {
    return `~/${homeMatch[1]}`
  }

  return normalized
}

export function resolveResourceWorkspacePath(
  item: ChatResourceInfo
): string | null {
  const candidates = [item.workspacePath, item.path]
  for (const candidate of candidates) {
    if (!candidate) continue
    const normalized = normalizeWorkspaceFilePath(candidate)
    if (normalized) return normalized
  }
  return null
}

export function getResourceChipTitle(item: ChatResourceInfo) {
  return [
    item.name,
    item.source ? `Source: ${item.source}` : null,
    item.activationStatus ? `Status: ${item.activationStatus}` : null,
    item.description ?? null,
    item.workspacePath ? displayResourcePath(item.workspacePath) : null,
    item.path ? displayResourcePath(item.path) : null,
  ]
    .filter(Boolean)
    .join("\n")
}

export function resourceKey(item: ChatResourceInfo) {
  return `${item.source ?? "resource"}:${item.path ?? item.name}`
}

function getActivationBadgeClass(
  status: NonNullable<ChatResourceInfo["activationStatus"]>
) {
  switch (status) {
    case "active":
      return "border-success/30 bg-success/10 text-success-foreground dark:text-success"
    case "staged":
      return "border-warning/30 bg-warning/10 text-warning-foreground dark:text-warning"
    case "reload-required":
      return "border-info/30 bg-info/10 text-info-foreground dark:text-info"
  }
}

export function ResourceNotice({
  description,
  icon: Icon,
  title,
}: {
  description: string
  icon: LucideIcon
  title: string
}) {
  return (
    <div className="my-1.5 rounded-sm bg-foreground/5 px-2.5 py-2">
      <div className="flex items-center gap-2 text-label font-medium text-foreground/65">
        <Icon className="size-3.5" />
        <span>{title}</span>
      </div>
      <p className="mt-1 text-[11px] leading-4 text-foreground/55">
        {description}
      </p>
    </div>
  )
}

export function ResourceChipSection({
  canInsertCommand = false,
  id,
  icon: Icon,
  items,
  label,
  onInsertCommand,
  onOpenResourcePath,
}: {
  canInsertCommand?: boolean
  id: string
  icon: LucideIcon
  items: Array<ChatResourceInfo>
  label: string
  onInsertCommand?: (command: string) => void
  onOpenResourcePath?: (path: string) => void
}) {
  return (
    <section
      id={`resource-section-${id}`}
      className="flex min-w-0 flex-col gap-2 py-2.5"
      aria-label={`${label} resources`}
    >
      <div className="flex min-w-0 items-center text-body leading-5 text-foreground/55">
        <span className="truncate font-medium">{label}</span>
        <span className="ml-1.5 shrink-0 text-[11px] leading-4 text-muted-foreground tabular-nums">
          {items.length}
        </span>
      </div>
      <div
        className="flex min-w-0 flex-col items-stretch gap-1.5"
        role="list"
        data-testid={`resource-chip-section-${label.toLowerCase()}`}
      >
        {items.length === 0 ? (
          <RowSurface tone="dashed" padding="md" className="items-center">
            <span className="text-label text-muted-foreground">Empty</span>
          </RowSurface>
        ) : (
          items.map((item) => (
            <ResourceChip
              key={resourceKey(item)}
              canInsertCommand={canInsertCommand}
              icon={Icon}
              item={item}
              onInsertCommand={onInsertCommand}
              onOpenResourcePath={onOpenResourcePath}
            />
          ))
        )}
      </div>
    </section>
  )
}

function ResourceChip({
  canInsertCommand = false,
  icon,
  item,
  onInsertCommand,
  onOpenResourcePath,
}: {
  canInsertCommand?: boolean
  icon: LucideIcon
  item: ChatResourceInfo
  onInsertCommand?: (command: string) => void
  onOpenResourcePath?: (path: string) => void
}) {
  const title = getResourceChipTitle(item)
  const workspacePath = resolveResourceWorkspacePath(item)
  const isClickable = Boolean(workspacePath && onOpenResourcePath)
  const rawPath = workspacePath ?? item.workspacePath ?? item.path
  const displayPath = rawPath ? displayResourcePath(rawPath) : null
  const showInsertButton = Boolean(canInsertCommand && onInsertCommand)

  const content = (
    <>
      <ResourceChipIcon icon={icon} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate text-label font-medium text-foreground">
            {item.name}
          </span>
          {isClickable ? (
            <ArrowUpRight
              className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/resource:opacity-100 group-focus-visible/resource:opacity-100"
              aria-hidden="true"
            />
          ) : null}
        </div>
        {item.description ? (
          <p className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-pretty text-muted-foreground">
            {item.description}
          </p>
        ) : displayPath ? (
          <p className="mt-0.5 truncate font-mono text-[11px] leading-4 text-pretty text-muted-foreground">
            {displayPath}
          </p>
        ) : null}
        {item.source || item.activationStatus ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {item.source ? (
              <span className="max-w-24 truncate rounded-[5px] bg-foreground/5 px-1.5 py-0.5 text-[10px] leading-3 text-muted-foreground">
                {item.source}
              </span>
            ) : null}
            {item.activationStatus ? (
              <span
                className={cn(
                  "max-w-28 truncate rounded-[5px] border px-1.5 py-0.5 text-[10px] leading-3 font-medium",
                  getActivationBadgeClass(item.activationStatus)
                )}
              >
                {item.activationStatus}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  )

  return (
    <div
      role="listitem"
      className={cn(
        fleetPiRowSurface({
          tone: "default",
          padding: "md",
          interactive: isClickable,
        }),
        "w-full items-start gap-2.5"
      )}
      aria-label={title}
      data-testid="resource-chip"
      title={title}
    >
      {isClickable && workspacePath ? (
        <button
          type="button"
          onClick={() => onOpenResourcePath?.(workspacePath)}
          className="group/resource flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 rounded-sm text-start outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          title={`Open ${displayResourcePath(workspacePath)}`}
        >
          {content}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-start gap-2.5">{content}</div>
      )}
      {showInsertButton ? (
        <button
          type="button"
          onClick={() => onInsertCommand?.(`/${item.name}`)}
          aria-label={`Insert /${item.name}`}
          title={`Insert /${item.name} into composer`}
          className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-sm border border-border/50 bg-background/80 px-1.5 font-mono text-label text-foreground/70 transition-colors hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <CornerDownLeft className="size-3 shrink-0" />
          <span>/{item.name}</span>
        </button>
      ) : null}
    </div>
  )
}

function ResourceChipIcon({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-border/40 bg-background/60 text-foreground/65">
      <Icon className="size-3.5" />
    </span>
  )
}

function mergeResourceItems(
  primary: Array<ChatResourceInfo>,
  secondary: Array<ChatResourceInfo>
) {
  const seen = new Set<string>()
  return [...primary, ...secondary].filter((item) => {
    const key = `${item.path ?? item.workspacePath ?? ""}:${item.name}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
