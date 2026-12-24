import { describe, expect, it } from "vitest"

import { decryptString, encryptString } from "../crypto"

const secret = "fixture-secret-for-ciphertext-compatibility"
const fixture =
  "c9ca3f3e4e9760828dfee1efcca66c96:6da4f8c0436a3b8abec358b54dd7c7d8:dd8362918045c6577a628d0b0b8e5de6:07d1502a1788ad2acdf60c51f7a49e69e4bdda"

describe("provider credential encryption in Workers", () => {
  it("decrypts an existing v1 scrypt record without breaking backward compatibility", () => {
    expect(decryptString(fixture, secret)).toBe("fleet-fixture-token")
    expect(decryptString(fixture, secret)).toBe("fleet-fixture-token")
    expect(decryptString(fixture, "different-fixture-secret")).toBeNull()
  })

  it("round-trips new v2 credentials with separate random salts and IVs", () => {
    const first = encryptString("synthetic-token", secret)
    const second = encryptString("synthetic-token", secret)
    const firstParts = first.split(":")
    const secondParts = second.split(":")

    expect(firstParts).toHaveLength(5)
    expect(secondParts).toHaveLength(5)
    expect(firstParts[0]).toBe("v2")
    expect(secondParts[0]).toBe("v2")
    expect(firstParts[1]).not.toBe(secondParts[1])
    expect(firstParts[2]).not.toBe(secondParts[2])
    expect(decryptString(first, secret)).toBe("synthetic-token")
    expect(decryptString(second, secret)).toBe("synthetic-token")
  })

  it("rejects wrong secrets, tampered v2 tags/ciphertext, and malformed payloads", () => {
    const encrypted = encryptString("top-secret-unicode-🔑", secret)
    expect(decryptString(encrypted, secret)).toBe("top-secret-unicode-🔑")
    expect(decryptString(encrypted, "wrong-secret")).toBeNull()

    const parts = encrypted.split(":")
    const tamperedData = `${parts[0]}:${parts[1]}:${parts[2]}:${parts[3]}:${parts[4].slice(0, -2)}00`
    expect(decryptString(tamperedData, secret)).toBeNull()

    const tamperedTag = `${parts[0]}:${parts[1]}:${parts[2]}:${"00".repeat(16)}:${parts[4]}`
    expect(decryptString(tamperedTag, secret)).toBeNull()

    expect(decryptString("v2:short:iv:tag:aa", secret)).toBeNull()
    expect(decryptString("v2:not-hex", secret)).toBeNull()
    expect(encryptString("", secret)).toBe("")
    expect(decryptString("", secret)).toBeNull()
  })

  it("encrypts and decrypts many distinct v2 records without scrypt stalls", () => {
    const records = Array.from({ length: 50 }, (_, index) =>
      encryptString(`provider-key-${index}`, secret)
    )
    for (const [index, record] of records.entries()) {
      expect(record.startsWith("v2:")).toBe(true)
      expect(decryptString(record, secret)).toBe(`provider-key-${index}`)
    }
  })
})
