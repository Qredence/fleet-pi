import {
  Check,
  ChevronRight,
  CircleAlert,
  Code2,
  Copy,
  Eye,
  File,
  FileText,
  Folder,
  HardDrive,
  MessageSquare,
  Search,
  X,
} from "lucide-react"
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react"

import {
  CHAT_PANEL_BREAKPOINT_PX,
  WORKSPACE_SPLIT_GAP_RESET,
  WORKSPACE_SPLIT_HIDDEN_BLOCK,
} from "../../../lib/layout-constants"
import { isDaytonaNotConnectedError } from "../../../lib/pi/chat-helpers"
import { isPathWithinScope } from "../../../lib/workspace-path-nav"
import { Markdown } from "../../agent-elements/markdown"
import { Button } from "../../button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../../collapsible"

import { useWorkspaceSplitLayout } from "./hooks/use-workspace-split-layout"
import { ResourceNotice, findWorkspaceNode } from "./shared"
import { WorkspacePreviewSkeleton, WorkspaceSkeleton } from "./skeleton-loaders"

import type {
  WorkspaceFileResponse,
  WorkspaceTreeNode,
  WorkspaceTreeResponse,
} from "@workspace/pi-protocol/chat-protocol"
import type { RefObject } from "react"

const LazyGenerativeTextRenderer = lazy(() =>
  import("../../openui/openui-renderer").then((mod) => ({
    default: mod.GenerativeTextRenderer,
  }))
)

export type WorkspacePreviewKind = "openui" | "svg" | "markdown" | "code"

const CODE_EXTENSION_LANGUAGE: Record<string, string> = {
  bash: "bash",
  cjs: "js",
  conf: "text",
  css: "css",
  csv: "text",
  diff: "diff",
  env: "text",
  go: "go",
  html: "html",
  ini: "text",
  js: "js",
  json: "json",
  jsonl: "json",
  jsx: "jsx",
  log: "text",
  mjs: "js",
  patch: "diff",
  py: "python",
  rs: "rust",
  scss: "css",
  sh: "sh",
  sql: "sql",
  toml: "toml",
  ts: "ts",
  tsx: "tsx",
  txt: "text",
  xml: "xml",
  yaml: "yaml",
  yml: "yml",
  zsh: "sh",
}

const MARKDOWN_EXTENSIONS = new Set(["md", "mdx", "markdown"])

function getFileExtension(path: string): string {
  const filename = path.split("/").pop()?.toLowerCase() ?? ""
  const dotIndex = filename.lastIndexOf(".")
  if (dotIndex <= 0) return ""
  return filename.slice(dotIndex + 1)
}

export function detectWorkspacePreviewKind(
  path: string,
  mediaType?: WorkspaceFileResponse["mediaType"]
): WorkspacePreviewKind {
  const ext = getFileExtension(path)
  if (ext === "openui") return "openui"
  if (ext === "svg") return "svg"
  if (MARKDOWN_EXTENSIONS.has(ext)) return "markdown"
  if (ext && ext in CODE_EXTENSION_LANGUAGE) return "code"
  if (mediaType === "text/plain") return "code"
  if (mediaType === "text/markdown") return "markdown"
  return "code"
}

export function getWorkspaceCodeLanguage(path: string): string {
  const ext = getFileExtension(path)
  if (ext === "svg") return "xml"
  return CODE_EXTENSION_LANGUAGE[ext] ?? "text"
}

export function buildSafeCodeFence(content: string, language: string): string {
  const matches = content.match(/`+/g)
  const maxRun = matches
    ? matches.reduce((max, run) => Math.max(max, run.length), 0)
    : 0
  const fence = "`".repeat(Math.max(3, maxRun + 1))
  const suffix = content.endsWith("\n") ? "" : "\n"
  return `${fence}${language}\n${content}${suffix}${fence}`
}

export function formatWorkspaceFileSize(bytes?: number): string | null {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return null
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const BLOCKED_SVG_TAGS = new Set([
  "script",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "applet",
])

function isUnsafeSvgUri(value: string): boolean {
  let normalized = ""
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 32) normalized += value[i]
  }
  const lower = normalized.toLowerCase()
  return (
    lower.startsWith("javascript:") ||
    lower.startsWith("vbscript:") ||
    lower.startsWith("data:text/html")
  )
}

export function buildSafeSvgDataUrl(content: string): string | null {
  const trimmed = content.trim()
  if (!/<svg[\s>]/i.test(trimmed)) return null

  if (
    typeof DOMParser !== "undefined" &&
    typeof XMLSerializer !== "undefined"
  ) {
    const doc = new DOMParser().parseFromString(trimmed, "image/svg+xml")
    const root = doc.documentElement
    if (
      root.localName.toLowerCase() !== "svg" ||
      doc.getElementsByTagName("parsererror").length > 0
    ) {
      return null
    }

    const elements = [root, ...Array.from(root.getElementsByTagName("*"))]
    for (const el of elements) {
      if (BLOCKED_SVG_TAGS.has(el.localName.toLowerCase())) {
        el.remove()
        continue
      }
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase()
        if (
          name.startsWith("on") ||
          ((name === "href" || name === "xlink:href" || name === "src") &&
            isUnsafeSvgUri(attr.value))
        ) {
          el.removeAttribute(attr.name)
        }
      }
    }

    const serialized = new XMLSerializer().serializeToString(root)
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serialized)}`
  }

  // Non-DOM (SSR/Node) fallback: fail closed instead of regex-rewriting markup.
  const lower = trimmed.toLowerCase()
  for (const tag of BLOCKED_SVG_TAGS) {
    if (lower.includes(`<${tag}`)) return null
  }
  if (
    /\son[a-z]+\s*=/i.test(trimmed) ||
    lower.includes("javascript:") ||
    lower.includes("vbscript:") ||
    lower.includes("data:text/html")
  ) {
    return null
  }

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(trimmed)}`
}

export function isAncestorDirectory(
  directoryPath: string,
  targetPath: string | null
): boolean {
  if (!targetPath) return false
  return targetPath.startsWith(`${directoryPath}/`)
}

export function filterWorkspaceNodes(
  nodes: Array<WorkspaceTreeNode>,
  query: string
): Array<WorkspaceTreeNode> {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return nodes

  const result: Array<WorkspaceTreeNode> = []
  for (const node of nodes) {
    const matchesSelf =
      node.name.toLowerCase().includes(normalized) ||
      node.path.toLowerCase().includes(normalized)

    if (node.type === "file") {
      if (matchesSelf) result.push(node)
      continue
    }

    if (matchesSelf) {
      result.push(node)
      continue
    }

    const filteredChildren = node.children
      ? filterWorkspaceNodes(node.children, normalized)
      : []
    if (filteredChildren.length > 0) {
      result.push({ ...node, children: filteredChildren })
    }
  }

  return result
}

export type WorkspacePanelContentProps = {
  error?: Error | null
  emptyDescription?: string
  emptyTitle?: string
  loadWorkspaceFile: (path: string) => Promise<WorkspaceFileResponse>
  loading: boolean
  onAskAboutFile?: (path: string) => void
  onSelectedPathChange?: (path: string | null) => void
  previewEmptyDescription?: string
  previewEmptyTitle?: string
  scopePath?: string
  scopeLabel?: string
  selectedPath?: string | null
  treeTestId?: string
  workspace: WorkspaceTreeResponse | null
}

export function WorkspacePanelContent({
  error,
  emptyDescription = "agent-workspace has not been loaded yet.",
  emptyTitle = "Workspace unavailable",
  loadWorkspaceFile,
  loading,
  onAskAboutFile,
  onSelectedPathChange,
  previewEmptyDescription = "Choose a workspace file to preview.",
  previewEmptyTitle = "Select a file",
  scopePath,
  scopeLabel,
  selectedPath: selectedPathProp,
  treeTestId = "workspace-tree",
  workspace,
}: WorkspacePanelContentProps) {
  const [internalSelectedPath, setInternalSelectedPath] = useState<
    string | null
  >(null)
  const [treeFilter, setTreeFilter] = useState("")
  const isControlled = onSelectedPathChange !== undefined
  const selectedPath = isControlled
    ? (selectedPathProp ?? null)
    : internalSelectedPath
  const setSelectedPath = (path: string | null) => {
    if (isControlled) {
      onSelectedPathChange(path)
      return
    }
    setInternalSelectedPath(path)
  }
  const [preview, setPreview] = useState<WorkspaceFileResponse | null>(null)
  const [previewError, setPreviewError] = useState<Error | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const previewRef = useRef<HTMLDivElement | null>(null)
  const { handleTreeResizeStart, splitRef, splitStyle } =
    useWorkspaceSplitLayout(workspace)

  const scopedView = useMemo(() => {
    if (!workspace) {
      return {
        headerLabel: scopeLabel ?? "agent-workspace",
        nodes: [] as Array<WorkspaceTreeNode>,
      }
    }

    if (!scopePath) {
      return {
        headerLabel: workspace.root,
        nodes: workspace.nodes,
      }
    }

    const scopedNode = findWorkspaceNode(workspace.nodes, scopePath)
    if (!scopedNode) {
      return {
        headerLabel: scopeLabel ?? scopePath.split("/").pop() ?? scopePath,
        nodes: [] as Array<WorkspaceTreeNode>,
      }
    }

    if (scopedNode.type === "directory") {
      return {
        headerLabel: scopeLabel ?? scopedNode.name,
        nodes: scopedNode.children ?? [],
      }
    }

    return {
      headerLabel: scopeLabel ?? scopedNode.name,
      nodes: [scopedNode],
    }
  }, [scopeLabel, scopePath, workspace])

  const filteredNodes = useMemo(
    () => filterWorkspaceNodes(scopedView.nodes, treeFilter),
    [scopedView.nodes, treeFilter]
  )
  const hasActiveFilter = treeFilter.trim().length > 0

  useEffect(() => {
    if (!workspace || !selectedPath) return

    if (scopePath && !isPathWithinScope(selectedPath, scopePath)) {
      if (onSelectedPathChange) onSelectedPathChange(null)
      else setInternalSelectedPath(null)
      setPreview(null)
      setPreviewError(null)
      return
    }

    if (findWorkspaceNode(workspace.nodes, selectedPath)?.type === "file") {
      return
    }

    if (onSelectedPathChange) onSelectedPathChange(null)
    else setInternalSelectedPath(null)
    setPreview(null)
    setPreviewError(null)
  }, [onSelectedPathChange, scopePath, selectedPath, workspace])

  useEffect(() => {
    if (!selectedPath) {
      setPreview(null)
      setPreviewError(null)
      setPreviewLoading(false)
      return
    }

    let cancelled = false
    async function loadPreview() {
      setPreviewLoading(true)
      setPreviewError(null)
      try {
        const body = await loadWorkspaceFile(selectedPath ?? "")
        if (!cancelled) setPreview(body)
      } catch (err) {
        if (!cancelled) {
          setPreview(null)
          setPreviewError(err instanceof Error ? err : new Error(String(err)))
        }
      } finally {
        if (!cancelled) setPreviewLoading(false)
      }
    }

    void loadPreview()
    return () => {
      cancelled = true
    }
  }, [loadWorkspaceFile, selectedPath, workspace])

  useEffect(() => {
    if (!selectedPath || typeof window === "undefined") return
    if (
      window.matchMedia(`(min-width: ${CHAT_PANEL_BREAKPOINT_PX}px)`).matches
    ) {
      return
    }

    const frame = window.requestAnimationFrame(() => {
      previewRef.current?.scrollIntoView({
        block: "start",
        inline: "nearest",
        behavior: "auto",
      })
    })

    return () => window.cancelAnimationFrame(frame)
  }, [selectedPath])

  if (error) {
    if (isDaytonaNotConnectedError(error)) {
      return (
        <ResourceNotice
          icon={CircleAlert}
          title="Daytona not connected"
          description="Connect a Daytona API key for your account to browse and preview your agent workspace."
        />
      )
    }
    return (
      <ResourceNotice
        icon={CircleAlert}
        title="Unable to load workspace"
        description={error.message}
      />
    )
  }

  if (loading && !workspace) {
    return <WorkspaceSkeleton />
  }

  if (!workspace) {
    return (
      <ResourceNotice
        icon={HardDrive}
        title={emptyTitle}
        description={emptyDescription}
      />
    )
  }

  if (scopePath && scopedView.nodes.length === 0) {
    return (
      <ResourceNotice
        icon={HardDrive}
        title={emptyTitle}
        description={emptyDescription}
      />
    )
  }

  return (
    <div
      ref={splitRef}
      className={`relative grid h-full min-h-0 grid-cols-1 gap-2 overflow-hidden ${WORKSPACE_SPLIT_GAP_RESET}`}
      style={splitStyle}
    >
      <div className="flex min-h-0 min-w-0 flex-col gap-1.5 overflow-hidden">
        <div className="relative flex shrink-0 items-center">
          <Search
            className="pointer-events-none absolute inset-s-2 size-3.5 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            type="search"
            value={treeFilter}
            onChange={(event) => setTreeFilter(event.target.value)}
            placeholder="Filter files…"
            aria-label="Filter workspace files"
            className="h-7 w-full min-w-0 rounded-md border border-border/50 bg-background/70 ps-7 pe-7 text-label text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-foreground/10"
          />
          {hasActiveFilter ? (
            <button
              type="button"
              onClick={() => setTreeFilter("")}
              aria-label="Clear file filter"
              className="absolute inset-e-1.5 inline-flex size-5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-foreground/6 hover:text-foreground"
            >
              <X className="size-3" />
            </button>
          ) : null}
        </div>
        <div
          data-testid={treeTestId}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto"
        >
          <div className="mb-2 flex min-w-0 items-center gap-2 rounded-sm bg-foreground/5 px-2 py-1.5">
            <HardDrive className="size-3.5 shrink-0 text-foreground/45" />
            <span className="min-w-0 flex-1 truncate text-label font-medium text-foreground/70">
              {scopedView.headerLabel}
            </span>
          </div>
          {filteredNodes.length === 0 && hasActiveFilter ? (
            <p className="px-2 py-4 text-center text-label text-pretty text-muted-foreground">
              No files match &ldquo;{treeFilter.trim()}&rdquo;.
            </p>
          ) : (
            <div className="flex flex-col gap-0.5">
              {filteredNodes.map((node) => (
                <WorkspaceNode
                  key={node.path}
                  forceExpand={hasActiveFilter}
                  node={node}
                  onSelect={setSelectedPath}
                  selectedPath={selectedPath}
                />
              ))}
            </div>
          )}
        </div>
      </div>
      <button
        type="button"
        aria-label="Resize workspace tree"
        className={`min-h-0 cursor-col-resize touch-none bg-transparent transition-colors outline-none hover:bg-foreground/10 focus-visible:bg-foreground/10 ${WORKSPACE_SPLIT_HIDDEN_BLOCK}`}
        data-testid="workspace-tree-resize-handle"
        onPointerDown={handleTreeResizeStart}
      />
      <WorkspacePreview
        emptyDescription={previewEmptyDescription}
        emptyTitle={previewEmptyTitle}
        error={previewError}
        loading={previewLoading}
        onAskAboutFile={onAskAboutFile}
        preview={preview}
        previewRef={previewRef}
        selectedPath={selectedPath}
      />
    </div>
  )
}

function WorkspaceNode({
  forceExpand = false,
  node,
  onSelect,
  selectedPath,
}: {
  forceExpand?: boolean
  node: WorkspaceTreeNode
  onSelect: (path: string) => void
  selectedPath: string | null
}) {
  const isAncestor =
    node.type === "directory" && isAncestorDirectory(node.path, selectedPath)
  const [open, setOpen] = useState(isAncestor)

  useEffect(() => {
    if (isAncestor) setOpen(true)
  }, [isAncestor])

  if (node.type === "directory") {
    return (
      <Collapsible open={forceExpand || open} onOpenChange={setOpen}>
        <CollapsibleTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              className="group w-full justify-start gap-1.5 text-left text-label font-normal text-foreground/65 transition-none hover:bg-foreground/5 hover:text-foreground/80"
            />
          }
        >
          <ChevronRight className="size-3 shrink-0 text-foreground/35 transition-transform group-data-panel-open:rotate-90" />
          <Folder className="size-3.5 shrink-0 text-foreground/35" />
          <span className="min-w-0 flex-1 truncate" title={node.path}>
            {node.name}
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent className="ml-4">
          <div className="flex flex-col gap-0.5">
            {node.children?.map((child) => (
              <WorkspaceNode
                key={child.path}
                forceExpand={forceExpand}
                node={child}
                onSelect={onSelect}
                selectedPath={selectedPath}
              />
            ))}
          </div>
        </CollapsibleContent>
      </Collapsible>
    )
  }

  const selected = node.path === selectedPath

  return (
    <Button
      variant="ghost"
      size="sm"
      aria-pressed={selected}
      className={`w-full justify-start gap-1.5 text-label font-normal transition-none ${
        selected
          ? "bg-foreground/8 text-foreground/80"
          : "text-foreground/65 hover:bg-foreground/5 hover:text-foreground/80"
      }`}
      title={node.path}
      onClick={() => onSelect(node.path)}
    >
      <File className="size-3.5 shrink-0 text-foreground/35" />
      <span className="min-w-0 flex-1 truncate text-left">{node.name}</span>
    </Button>
  )
}

function WorkspacePreviewBody({
  preview,
  selectedPath,
  viewMode,
}: {
  preview: WorkspaceFileResponse
  selectedPath: string
  viewMode: "rendered" | "raw"
}) {
  if (viewMode === "raw") {
    return (
      <pre className="overflow-x-auto rounded-md border border-border/50 bg-muted/20 p-3 font-mono text-label leading-relaxed text-foreground/85">
        <code>{preview.content}</code>
      </pre>
    )
  }

  const kind = detectWorkspacePreviewKind(selectedPath, preview.mediaType)

  if (kind === "openui") {
    return (
      <Suspense fallback={<WorkspacePreviewSkeleton />}>
        <LazyGenerativeTextRenderer
          className="text-label leading-relaxed"
          content={preview.content}
          messageId={selectedPath}
        />
      </Suspense>
    )
  }

  if (kind === "svg") {
    const svgDataUrl = buildSafeSvgDataUrl(preview.content)
    if (svgDataUrl) {
      return (
        <div className="flex items-center justify-center rounded-md border border-border/50 bg-muted/20 p-4">
          <img
            src={svgDataUrl}
            alt={preview.name}
            className="max-h-105 max-w-full object-contain"
          />
        </div>
      )
    }
  }

  const markdownContent =
    kind === "markdown"
      ? preview.content
      : buildSafeCodeFence(
          preview.content,
          getWorkspaceCodeLanguage(selectedPath)
        )

  return (
    <Markdown
      className="text-label leading-relaxed"
      content={markdownContent}
    />
  )
}

function WorkspacePreview({
  emptyDescription,
  emptyTitle,
  error,
  loading,
  onAskAboutFile,
  preview,
  previewRef,
  selectedPath,
}: {
  emptyDescription: string
  emptyTitle: string
  error: Error | null
  loading: boolean
  onAskAboutFile?: (path: string) => void
  preview: WorkspaceFileResponse | null
  previewRef: RefObject<HTMLDivElement | null>
  selectedPath: string | null
}) {
  const [viewMode, setViewMode] = useState<"rendered" | "raw">("rendered")
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    setViewMode("rendered")
    setCopied(false)
  }, [selectedPath])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 2000)
    return () => window.clearTimeout(timer)
  }, [copied])

  const hasRenderablePreview = Boolean(
    selectedPath &&
    !loading &&
    !error &&
    preview &&
    (preview.status === undefined || preview.status === "ok")
  )
  const sizeLabel = preview ? formatWorkspaceFileSize(preview.size) : null

  const handleCopy = () => {
    if (!preview?.content || typeof navigator === "undefined") return
    navigator.clipboard
      .writeText(preview.content)
      .then(() => setCopied(true))
      .catch(() => undefined)
  }

  return (
    <div
      className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-md border border-border/60 bg-background"
      data-testid="workspace-preview"
      ref={previewRef}
    >
      <div className="flex min-h-9 min-w-0 shrink-0 items-center gap-1.5 border-b border-border/60 px-2.5 py-1">
        <FileText className="size-3.5 shrink-0 text-foreground/35" />
        <span
          className="min-w-0 flex-1 truncate text-label font-medium text-foreground/70"
          title={selectedPath ?? undefined}
        >
          {preview?.name ?? selectedPath ?? "Preview"}
        </span>
        {sizeLabel ? (
          <span
            data-testid="workspace-preview-size"
            className="shrink-0 rounded-sm bg-foreground/5 px-1.5 py-0.5 text-label text-muted-foreground tabular-nums"
          >
            {sizeLabel}
          </span>
        ) : null}
        {hasRenderablePreview ? (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              aria-pressed={viewMode === "raw"}
              onClick={() =>
                setViewMode((current) =>
                  current === "rendered" ? "raw" : "rendered"
                )
              }
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-sm border border-border/50 bg-background px-1.5 text-label font-medium text-foreground/70 transition-colors hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
              title={
                viewMode === "raw" ? "Show rendered view" : "Show raw text"
              }
            >
              {viewMode === "raw" ? (
                <>
                  <Eye className="size-3" />
                  <span>Rendered</span>
                </>
              ) : (
                <>
                  <Code2 className="size-3" />
                  <span>Raw</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={handleCopy}
              aria-label={copied ? "Copied file content" : "Copy file content"}
              title={copied ? "Copied" : "Copy content"}
              className="inline-flex size-6 cursor-pointer items-center justify-center rounded-sm border border-border/50 bg-background text-foreground/70 transition-colors hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              {copied ? (
                <Check className="size-3 text-success" />
              ) : (
                <Copy className="size-3" />
              )}
            </button>
            {onAskAboutFile && selectedPath ? (
              <button
                type="button"
                onClick={() => onAskAboutFile(selectedPath)}
                aria-label="Ask agent about this file"
                className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-sm border border-border/50 bg-background px-1.5 text-label font-medium text-foreground/75 transition-colors hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                <MessageSquare className="size-3" />
                <span>Ask agent</span>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="flex-1 overflow-y-auto px-3 py-2">
        {!selectedPath && (
          <ResourceNotice
            icon={FileText}
            title={emptyTitle}
            description={emptyDescription}
          />
        )}
        {selectedPath && loading && <WorkspacePreviewSkeleton />}
        {selectedPath && error && (
          <ResourceNotice
            icon={CircleAlert}
            title="Unable to load preview"
            description={error.message}
          />
        )}
        {selectedPath &&
          !loading &&
          !error &&
          preview?.status === "too-large" && (
            <ResourceNotice
              icon={CircleAlert}
              title="Preview too large"
              description={`${preview.name} is too large to preview safely.`}
            />
          )}
        {selectedPath &&
          !loading &&
          !error &&
          preview?.status === "unsupported" && (
            <ResourceNotice
              icon={CircleAlert}
              title="Unsupported preview"
              description={`${preview.name} is not a supported text file.`}
            />
          )}
        {hasRenderablePreview && preview && selectedPath ? (
          <WorkspacePreviewBody
            preview={preview}
            selectedPath={selectedPath}
            viewMode={viewMode}
          />
        ) : null}
      </div>
    </div>
  )
}
