import { mkdir, mkdtemp, readFile, rm, stat, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import {
  assertSafePath,
  ensureSafeDirectory,
  removeNoFollowFile,
  writeNoFollowFile,
} from "../../../../../../.pi/extensions/lib/safe-path"

const roots: Array<string> = []

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true }))
  )
})

describe("safe filesystem paths", () => {
  it("rejects symlinked parents and permits regular nested writes", async () => {
    const root = await mkdtemp(join(tmpdir(), "fleet-pi-safe-path-"))
    roots.push(root)
    await mkdir(join(root, "agent-workspace", "scratch"), { recursive: true })
    const outside = await mkdtemp(join(tmpdir(), "fleet-pi-safe-outside-"))
    roots.push(outside)
    await symlink(outside, join(root, "agent-workspace", "scratch", "link"))

    await expect(
      assertSafePath(
        join(root, "agent-workspace"),
        join(root, "agent-workspace", "scratch", "link", "escaped.txt"),
        { allowMissingLeaf: true }
      )
    ).rejects.toThrow()

    const safe = join(root, "agent-workspace", "scratch", "safe.txt")
    await assertSafePath(join(root, "agent-workspace"), safe, {
      allowMissingLeaf: true,
    })
    await writeNoFollowFile(join(root, "agent-workspace"), safe, "safe")
    await expect(readFile(safe, "utf8")).resolves.toBe("safe")
  })

  it("refuses symlink targets during delete", async () => {
    const root = await mkdtemp(join(tmpdir(), "fleet-pi-safe-delete-"))
    roots.push(root)
    const outside = await mkdtemp(
      join(tmpdir(), "fleet-pi-safe-delete-outside-")
    )
    roots.push(outside)
    const outsideFile = join(outside, "keep.txt")
    await writeNoFollowFile(outside, outsideFile, "keep")
    const link = join(root, "link.txt")
    await symlink(outsideFile, link)

    await expect(removeNoFollowFile(root, link)).rejects.toThrow()
    await expect(readFile(outsideFile, "utf8")).resolves.toBe("keep")
  })

  it("creates missing nested directories safely in ensureSafeDirectory and rejects symlinks/traversal", async () => {
    const root = await mkdtemp(join(tmpdir(), "fleet-pi-safe-mkdir-"))
    roots.push(root)
    const outside = await mkdtemp(
      join(tmpdir(), "fleet-pi-safe-mkdir-outside-")
    )
    roots.push(outside)

    const nested = join(root, "memory", "research", "2026")
    const created = await ensureSafeDirectory(root, nested)
    expect((await stat(created)).isDirectory()).toBe(true)

    // Calling again on an existing directory succeeds idempotently.
    await expect(ensureSafeDirectory(root, nested)).resolves.toBe(created)

    // Passing the approved root itself succeeds.
    await expect(ensureSafeDirectory(root, root)).resolves.toBeTruthy()

    // Escaping root is rejected.
    await expect(
      ensureSafeDirectory(root, join(root, "..", "escaped"))
    ).rejects.toThrow(/escapes the approved root/)

    // Symlinked intermediate directory pointing outside is rejected.
    await symlink(outside, join(root, "link-out"))
    await expect(
      ensureSafeDirectory(root, join(root, "link-out", "sub"))
    ).rejects.toThrow(/Symlinked paths are not allowed/)

    // Symlinked intermediate directory pointing inside root is also rejected.
    await symlink(join(root, "memory"), join(root, "link-in"))
    await expect(
      ensureSafeDirectory(root, join(root, "link-in", "sub"))
    ).rejects.toThrow(/Symlinked paths are not allowed/)
  })
})
