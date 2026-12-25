import { describe, expect, it } from "vitest"

import { isSafeMarkdownHref } from "../agent-elements/markdown"
import { sanitizeChartColor } from "../chart"

describe("sanitizeChartColor", () => {
  it("accepts safe CSS color values", () => {
    expect(sanitizeChartColor("#2563eb")).toBe("#2563eb")
    expect(sanitizeChartColor("var(--chart-1)")).toBe("var(--chart-1)")
    expect(sanitizeChartColor("oklch(0.65 0.15 240)")).toBe(
      "oklch(0.65 0.15 240)"
    )
    expect(sanitizeChartColor("hsl(210 40% 50% / 0.8)")).toBe(
      "hsl(210 40% 50% / 0.8)"
    )
    expect(sanitizeChartColor("rebeccapurple")).toBe("rebeccapurple")
  })

  it("rejects CSS injection and style-tag breakout payloads", () => {
    expect(
      sanitizeChartColor("red; } </style><script>alert(1)</script>")
    ).toBeNull()
    expect(sanitizeChartColor("url(https://attacker.example/exfil)")).toBeNull()
    expect(sanitizeChartColor("expression(alert(1))")).toBeNull()
    expect(sanitizeChartColor("red; background: blue")).toBeNull()
  })
})

describe("isSafeMarkdownHref", () => {
  it("allows http, https, mailto, and safe relative links", () => {
    expect(isSafeMarkdownHref("https://pi.qredence.ai/docs")).toBe(true)
    expect(isSafeMarkdownHref("http://example.com")).toBe(true)
    expect(isSafeMarkdownHref("mailto:security@qredence.ai")).toBe(true)
    expect(isSafeMarkdownHref("/settings")).toBe(true)
    expect(isSafeMarkdownHref("./guide.md")).toBe(true)
    expect(isSafeMarkdownHref("#section")).toBe(true)
  })

  it("blocks script, data, and protocol-relative links", () => {
    expect(isSafeMarkdownHref("javascript:alert(1)")).toBe(false)
    expect(isSafeMarkdownHref("  JaVaScRiPt:alert(1)")).toBe(false)
    expect(isSafeMarkdownHref("data:text/html,<script>alert(1)</script>")).toBe(
      false
    )
    expect(isSafeMarkdownHref("vbscript:msgbox(1)")).toBe(false)
    expect(isSafeMarkdownHref("//attacker.example/phish")).toBe(false)
    expect(isSafeMarkdownHref("https://example.com/\nfoo")).toBe(false)
  })
})
