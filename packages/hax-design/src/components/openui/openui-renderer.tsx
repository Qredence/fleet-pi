import { Suspense, lazy, memo, useCallback, useMemo, useState } from "react"

import { Markdown } from "../agent-elements/markdown"

import { segmentOpenUIContent } from "./openui-utils"

type OpenUIStateByBlock = Record<string, Record<string, unknown>>

const LazyOpenUIBlock = lazy(() => import("./openui-block"))

function OpenUILoadingFallback() {
  return (
    <div
      role="status"
      aria-label="Loading interactive view"
      className="h-24 w-full animate-pulse rounded-lg border border-border/60 bg-muted/40 motion-reduce:animate-none"
    />
  )
}

export const GenerativeTextRenderer = memo(
  function GenerativeTextRendererComponent({
    content,
    className,
    isStreaming,
    messageId,
    onOpenUIAction,
  }: {
    content: string
    className?: string
    isStreaming?: boolean
    messageId?: string
    onOpenUIAction?: (message: string) => void
  }) {
    const [stateByBlock, setStateByBlock] = useState<OpenUIStateByBlock>({})
    const segments = useMemo(
      () => segmentOpenUIContent(content, { isStreaming }),
      [content, isStreaming]
    )

    const updateBlockState = useCallback(
      (blockId: string, state: Record<string, unknown>) => {
        setStateByBlock((previous) => ({ ...previous, [blockId]: state }))
      },
      []
    )

    if (segments.length === 1 && segments[0]?.type === "markdown") {
      return <Markdown className={className} content={segments[0].content} />
    }

    return (
      <div className={`flex w-full flex-col gap-3 ${className ?? ""}`}>
        {segments.map((segment, index) => {
          if (segment.type === "markdown") {
            return (
              <Markdown
                key={`${index}-markdown`}
                content={segment.content}
                className="leading-relaxed [&_p]:leading-relaxed"
              />
            )
          }

          const blockId = `${messageId ?? "message"}:${index}`

          return (
            <Suspense key={blockId} fallback={<OpenUILoadingFallback />}>
              <LazyOpenUIBlock
                blockId={blockId}
                content={segment.content}
                initialState={stateByBlock[blockId]}
                isStreaming={isStreaming}
                onAction={onOpenUIAction}
                onStateUpdate={updateBlockState}
              />
            </Suspense>
          )
        })}
      </div>
    )
  }
)
