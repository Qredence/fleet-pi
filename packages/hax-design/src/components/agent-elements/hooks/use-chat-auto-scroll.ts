import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"

const SCROLL_THRESHOLD = 80

export type UseChatAutoScrollOptions = {
  /**
   * Read only by the mount-time layout effect (stale closure by design, same
   * as the pre-extraction component): changing it after mount has no effect.
   */
  initialScrollBehavior: "bottom" | "top"
  /** Initial value for the last-message ref, from the raw messages array. */
  initialLastMessageId: string | null
  lastUserMessageId: string | null
  showPlanning: boolean
  lastMessageId: string | null
  lastMessageRole: string | null
}

type ScrollMetrics = {
  clientHeight: number
  scrollHeight: number
  scrollTop: number
}

export function isContainerAtBottom(container: ScrollMetrics): boolean {
  return (
    container.scrollHeight - container.scrollTop - container.clientHeight <
    SCROLL_THRESHOLD
  )
}

export function canContainerScroll(container: ScrollMetrics): boolean {
  return container.scrollHeight - container.clientHeight > SCROLL_THRESHOLD
}

/**
 * Applies scroll adjustment when transcript content grows or shrinks.
 * - When pinned (`shouldAutoScroll === true`), keeps `scrollTop` pinned to bottom.
 * - When scrolled up (`shouldAutoScroll === false`), never pushes the user's
 *   viewport downward and reports whether the "Jump to bottom" pill should show.
 */
export function applyContentResizeScroll(
  container: ScrollMetrics,
  shouldAutoScroll: boolean
): { nextScrollTop: number; showScrollToBottom: boolean } {
  if (shouldAutoScroll) {
    container.scrollTop = container.scrollHeight
    return {
      nextScrollTop: container.scrollTop,
      showScrollToBottom: false,
    }
  }

  return {
    nextScrollTop: container.scrollTop,
    showScrollToBottom:
      !isContainerAtBottom(container) && canContainerScroll(container),
  }
}

/**
 * Owns the chat transcript's scroll behavior: container/content refs, the two
 * ResizeObservers (container height CSS var + pinned content growth follow),
 * the auto-scroll pin/release logic, the rAF settle chain, the "Jump to bottom"
 * pill visibility/action, and the "new user message forces scroll to bottom" /
 * planning-scroll effects.
 */
export function useChatAutoScroll({
  initialScrollBehavior,
  initialLastMessageId,
  lastUserMessageId,
  showPlanning,
  lastMessageId,
  lastMessageRole,
}: UseChatAutoScrollOptions) {
  const chatContainerRef = useRef<HTMLDivElement>(null)
  const contentWrapperRef = useRef<HTMLDivElement>(null)
  const shouldAutoScrollRef = useRef(initialScrollBehavior !== "top")
  const isProgrammaticScrollRef = useRef(false)
  const prevScrollTopRef = useRef(0)
  const lastMessageIdRef = useRef<string | null>(initialLastMessageId)
  const assistantSpaceActiveRef = useRef(false)
  const lastUserMessageIdRef = useRef(lastUserMessageId)
  const pendingPlanningScrollUserIdRef = useRef<string | null>(null)
  const lastContentHeightRef = useRef(0)
  const [showScrollToBottom, setShowScrollToBottom] = useState(false)

  const containerRefCallback = useCallback((el: HTMLDivElement | null) => {
    chatContainerRef.current = el
  }, [])

  useEffect(() => {
    const container = chatContainerRef.current
    if (!container) return
    container.style.setProperty(
      "--chat-container-height",
      `${container.clientHeight}px`
    )
    const observer = new ResizeObserver((entries) => {
      const height = entries[0]?.contentRect.height ?? 0
      container.style.setProperty("--chat-container-height", `${height}px`)
      const { nextScrollTop, showScrollToBottom: shouldShow } =
        applyContentResizeScroll(container, shouldAutoScrollRef.current)
      prevScrollTopRef.current = nextScrollTop
      setShowScrollToBottom(shouldShow)
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  const scrollToBottomInstant = useCallback(() => {
    const container = chatContainerRef.current
    if (!container) return
    isProgrammaticScrollRef.current = false
    container.scrollTop = container.scrollHeight
    prevScrollTopRef.current = container.scrollTop
    setShowScrollToBottom(false)
  }, [])

  const scrollToBottom = useCallback(() => {
    const container = chatContainerRef.current
    if (!container) return
    shouldAutoScrollRef.current = true
    setShowScrollToBottom(false)

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches

    if (prefersReducedMotion || typeof container.scrollTo !== "function") {
      scrollToBottomInstant()
      return
    }

    isProgrammaticScrollRef.current = true
    prevScrollTopRef.current = container.scrollTop
    container.scrollTo({
      top: container.scrollHeight,
      behavior: "smooth",
    })
  }, [scrollToBottomInstant])

  const scrollToBottomSettled = useCallback(() => {
    // Refs, not `let`: React Compiler's immutability rule flags a render-scope
    // binding reassigned inside a rAF callback.
    const rafOne = { current: 0 }
    const rafTwo = { current: 0 }
    scrollToBottomInstant()
    rafOne.current = requestAnimationFrame(() => {
      scrollToBottomInstant()
      rafTwo.current = requestAnimationFrame(() => {
        scrollToBottomInstant()
      })
    })
    return () => {
      cancelAnimationFrame(rafOne.current)
      cancelAnimationFrame(rafTwo.current)
    }
  }, [scrollToBottomInstant])

  const handleScroll = useCallback(() => {
    const container = chatContainerRef.current
    if (!container) return

    const currentScrollTop = container.scrollTop
    const prevScrollTop = prevScrollTopRef.current
    prevScrollTopRef.current = currentScrollTop

    const atBottom = isContainerAtBottom(container)

    if (currentScrollTop < prevScrollTop) {
      isProgrammaticScrollRef.current = false
      shouldAutoScrollRef.current = false
      setShowScrollToBottom(!atBottom && canContainerScroll(container))
      return
    }

    if (isProgrammaticScrollRef.current) {
      if (atBottom) {
        isProgrammaticScrollRef.current = false
        shouldAutoScrollRef.current = true
        setShowScrollToBottom(false)
      }
      return
    }

    shouldAutoScrollRef.current = atBottom
    setShowScrollToBottom(!atBottom && canContainerScroll(container))
  }, [])

  useLayoutEffect(() => {
    const container = chatContainerRef.current
    const contentWrapper = contentWrapperRef.current
    if (!container || !contentWrapper) return

    if (initialScrollBehavior === "top") {
      container.scrollTop = 0
      shouldAutoScrollRef.current = false
    } else {
      container.scrollTop = container.scrollHeight
      shouldAutoScrollRef.current = true
    }
    prevScrollTopRef.current = container.scrollTop
    lastContentHeightRef.current = contentWrapper.getBoundingClientRect().height

    const resizeObserver = new ResizeObserver(() => {
      const newContentHeight = contentWrapper.getBoundingClientRect().height
      if (newContentHeight === lastContentHeightRef.current) return
      lastContentHeightRef.current = newContentHeight

      const { nextScrollTop, showScrollToBottom: shouldShow } =
        applyContentResizeScroll(container, shouldAutoScrollRef.current)
      prevScrollTopRef.current = nextScrollTop
      setShowScrollToBottom(shouldShow)
    })

    resizeObserver.observe(contentWrapper)
    return () => resizeObserver.disconnect()
  }, [initialScrollBehavior])

  useLayoutEffect(() => {
    if (
      lastUserMessageId &&
      lastUserMessageId !== lastUserMessageIdRef.current
    ) {
      shouldAutoScrollRef.current = true
      pendingPlanningScrollUserIdRef.current = lastUserMessageId
      const cancel = scrollToBottomSettled()
      lastUserMessageIdRef.current = lastUserMessageId
      return cancel
    }
  }, [lastUserMessageId, scrollToBottomSettled])

  useEffect(() => {
    if (lastMessageRole === "assistant") {
      if (lastMessageId && lastMessageId !== lastMessageIdRef.current) {
        assistantSpaceActiveRef.current = true
      }
    }
    if (lastMessageRole === "user") {
      assistantSpaceActiveRef.current = false
    }
    lastMessageIdRef.current = lastMessageId
  }, [lastMessageId, lastMessageRole])

  useLayoutEffect(() => {
    if (!showPlanning || !lastUserMessageId) return
    if (pendingPlanningScrollUserIdRef.current !== lastUserMessageId) return
    const cancel = scrollToBottomSettled()
    pendingPlanningScrollUserIdRef.current = null
    return cancel
  }, [lastUserMessageId, showPlanning, scrollToBottomSettled])

  return {
    containerRefCallback,
    contentWrapperRef,
    handleScroll,
    assistantSpaceActiveRef,
    lastMessageIdRef,
    showScrollToBottom,
    scrollToBottom,
  }
}
