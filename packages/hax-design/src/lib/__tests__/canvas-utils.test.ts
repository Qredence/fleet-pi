import { afterEach, describe, expect, it, vi } from "vitest"

import {
  clampResourceCanvasWidth,
  getResourceCanvasInitialWidth,
  getResourceCanvasMaxWidth,
} from "../canvas-utils"
import {
  RESOURCE_CANVAS_DEFAULT_VIEWPORT_RATIO,
  RESOURCE_CANVAS_MAX_VIEWPORT_RATIO,
  RESOURCE_CANVAS_VIEWPORT_RATIO,
} from "../layout-constants"

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("canvas-utils viewport ratios", () => {
  it("keeps default ratio at 0.5 and raises max clamp ratio to 0.7", () => {
    expect(RESOURCE_CANVAS_DEFAULT_VIEWPORT_RATIO).toBe(0.5)
    expect(RESOURCE_CANVAS_MAX_VIEWPORT_RATIO).toBe(0.7)
    expect(RESOURCE_CANVAS_VIEWPORT_RATIO).toBe(0.5)
  })

  it("opens at 50% viewport width and clamps user resize up to 70%", () => {
    vi.stubGlobal("window", { innerWidth: 1000 })

    expect(getResourceCanvasInitialWidth()).toBe(500)
    expect(getResourceCanvasMaxWidth()).toBe(700)
    expect(clampResourceCanvasWidth(640)).toBe(640)
    expect(clampResourceCanvasWidth(900)).toBe(700)
    expect(clampResourceCanvasWidth(120)).toBe(320)
  })
})
