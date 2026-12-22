import { describe, expect, it } from "vitest"

import {
  isSessionAccessAllowed,
  isSessionOwnershipStatus,
  resolveSessionOwnershipStatusFromRow,
} from "../session-ownership"

describe("resolveSessionOwnershipStatusFromRow", () => {
  it.each([
    [undefined, "missing", true],
    [{ user_id: null }, "orphan", false],
    [{ user_id: "user-2" }, "foreign", false],
    [{ user_id: "user-1" }, "owned", true],
  ] as const)("resolves %j as %s", (row, expected, allowed) => {
    const status = resolveSessionOwnershipStatusFromRow(row, "user-1")
    expect(status).toBe(expected)
    expect(isSessionAccessAllowed(status)).toBe(allowed)
  })
})

describe("isSessionAccessAllowed", () => {
  it("allows owned and missing sessions by default", () => {
    expect(isSessionAccessAllowed("owned")).toBe(true)
    expect(isSessionAccessAllowed("missing")).toBe(true)
  })

  it("denies missing sessions when denyMissing is set", () => {
    expect(isSessionAccessAllowed("missing", { denyMissing: true })).toBe(false)
    expect(isSessionAccessAllowed("owned", { denyMissing: true })).toBe(true)
  })

  it("denies foreign and orphan sessions", () => {
    expect(isSessionAccessAllowed("foreign")).toBe(false)
    expect(isSessionAccessAllowed("orphan")).toBe(false)
    expect(isSessionAccessAllowed("deleted")).toBe(false)
  })
})

describe("isSessionOwnershipStatus", () => {
  it("recognizes probe statuses", () => {
    expect(isSessionOwnershipStatus("owned")).toBe(true)
    expect(isSessionOwnershipStatus("foreign")).toBe(true)
    expect(isSessionOwnershipStatus("missing")).toBe(true)
    expect(isSessionOwnershipStatus("orphan")).toBe(true)
    expect(isSessionOwnershipStatus("deleted")).toBe(true)
    expect(isSessionOwnershipStatus("unknown")).toBe(false)
  })
})
