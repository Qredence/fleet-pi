import { posix } from "node:path"

import { assertPathWithinWorkspaceBound } from "../../daytona/sandbox-operations"
import { createSandboxWorkspaceFS } from "../../workspace/workspace-fs"
import { USER_VOLUME_ROOT } from "../mutation-tier"

import type { WorkspaceFS } from "../../workspace/workspace-fs"
import type { HostedSandboxPort } from "./hosted-sandbox-env"
import type { Sandbox } from "@daytona/sdk/v2"

export function resolveHostedSandboxPath(path: string): string {
  const resolved = posix.resolve(USER_VOLUME_ROOT, path.replace(/\\/g, "/"))
  assertPathWithinWorkspaceBound(resolved, USER_VOLUME_ROOT)
  return resolved
}

/** Daytona v2 sandbox behind the same port the scripted echo uses. */
export function daytonaSandboxPort(sandbox: Sandbox): HostedSandboxPort {
  return {
    async read(path) {
      const resolvedPath = resolveHostedSandboxPath(path)
      return sandbox.fs.readText(resolvedPath)
    },
    async write(path, content) {
      const resolvedPath = resolveHostedSandboxPath(path)
      await sandbox.fs.writeText(resolvedPath, content)
    },
    async list(dir) {
      const resolvedPath = resolveHostedSandboxPath(dir)
      const page = await sandbox.fs.list(resolvedPath)
      return page.items.map((entry) => ({
        name: entry.name,
        isDirectory: entry.isDir,
      }))
    },
    async exec(command) {
      // Bound shell command execution so a runaway process cannot hold a turn open indefinitely.
      const result = await sandbox.process.run(command, {
        cwd: USER_VOLUME_ROOT,
        timeoutSeconds: 120,
      })
      return { exitCode: result.exitCode ?? 1, output: result.output }
    },
  }
}

/** Workspace panel files for a sandbox that is already started. */
export function hostedSandboxWorkspaceFS(sandbox: Sandbox): WorkspaceFS {
  return createSandboxWorkspaceFS({
    executeCommand: async (command, cwd) => {
      const result = await sandbox.process.run(command, {
        cwd,
        timeoutSeconds: 30,
      })
      return { result: result.output, exitCode: result.exitCode ?? 1 }
    },
  })
}
