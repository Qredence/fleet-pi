import { describe, expect, it } from "vitest"

import { decryptString, encryptString } from "../crypto"

const secret = "fixture-secret-for-ciphertext-compatibility"
const fixture =
  "c9ca3f3e4e9760828dfee1efcca66c96:6da4f8c0436a3b8abec358b54dd7c7d8:dd8362918045c6577a628d0b0b8e5de6:07d1502a1788ad2acdf60c51f7a49e69e4bdda"

describe("provider credential encryption in Workers", () => {
  it("decrypts an existing record without changing its storage format", () => {
    expect(decryptString(fixture, secret)).toBe("fleet-fixture-token")
    expect(decryptString(fixture, secret)).toBe("fleet-fixture-token")
    expect(decryptString(fixture, "different-fixture-secret")).toBeNull()
  })

  it("round-trips new credentials with separate salts", () => {
    const first = encryptString("synthetic-token", secret)
    const second = encryptString("synthetic-token", secret)
    expect(first.split(":")[0]).not.toBe(second.split(":")[0])
    expect(decryptString(first, secret)).toBe("synthetic-token")
    expect(decryptString(second, secret)).toBe("synthetic-token")
  })
})
