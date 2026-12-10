import { describe, expect, it } from "vitest"

import { awaitPendingWorkspaceCopy } from "../workspace-handover"

describe("workspace handover", () => {
  it("holds the next prompt until the volume copy finishes", async () => {
    let releaseCopy: (() => void) | undefined
    const copying = new Promise<void>((resolve) => {
      releaseCopy = resolve
    })
    let continued = false
    const handover = awaitPendingWorkspaceCopy(
      Promise.resolve(),
      () => copying
    ).then(() => {
      continued = true
    })

    await Promise.resolve()
    expect(continued).toBe(false)

    releaseCopy?.()
    await handover
    expect(continued).toBe(true)
  })
})
