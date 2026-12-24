import { describe, expect, it } from "vitest"

import {
  applyContentResizeScroll,
  canContainerScroll,
  isContainerAtBottom,
} from "../use-chat-auto-scroll"

describe("useChatAutoScroll resize helpers", () => {
  it("keeps pinned streaming scrolled to the bottom when content grows", () => {
    const container = {
      clientHeight: 600,
      scrollHeight: 1500,
      scrollTop: 800,
    }

    const result = applyContentResizeScroll(container, true)

    expect(container.scrollTop).toBe(1500)
    expect(result.nextScrollTop).toBe(1500)
    expect(result.showScrollToBottom).toBe(false)
  })

  it("never pushes scrolled-up readers downward when new content arrives below", () => {
    const container = {
      clientHeight: 600,
      scrollHeight: 1800,
      scrollTop: 250,
    }

    const result = applyContentResizeScroll(container, false)

    expect(container.scrollTop).toBe(250)
    expect(result.nextScrollTop).toBe(250)
    expect(result.showScrollToBottom).toBe(true)
  })

  it("hides Jump to bottom when content does not overflow or reader is near bottom", () => {
    const shortContainer = {
      clientHeight: 600,
      scrollHeight: 620,
      scrollTop: 0,
    }
    expect(canContainerScroll(shortContainer)).toBe(false)
    expect(applyContentResizeScroll(shortContainer, false)).toEqual({
      nextScrollTop: 0,
      showScrollToBottom: false,
    })

    const nearBottom = {
      clientHeight: 600,
      scrollHeight: 1800,
      scrollTop: 1150,
    }
    expect(isContainerAtBottom(nearBottom)).toBe(true)
    expect(applyContentResizeScroll(nearBottom, false)).toEqual({
      nextScrollTop: 1150,
      showScrollToBottom: false,
    })
  })
})
