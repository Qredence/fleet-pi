import { createSandboxWorkspaceFS } from "@/lib/workspace/workspace-fs"

import { executeCommand as defaultExecuteCommand } from "./client"
import { SANDBOX_WORKSPACE_ROOT } from "./sandbox-prepare"
import {
  getUserSandbox as defaultGetUserSandbox,
  releaseUserSandbox,
} from "./user-sandbox"

import type { UserSandboxHandle } from "./user-sandbox"
import type { WorkspaceFS } from "@/lib/workspace/workspace-fs"
import type { Sandbox } from "@daytona/sdk/v2"

export type SandboxSurface = "chat" | "workspace"

export interface ResolveUserSandboxContextParams {
  userId: string
  userEmail?: string
  apiKey: string
  surface: SandboxSurface
}

export interface UserSandboxContext {
  workspaceRoot: string
  sandbox: Sandbox
  handle: UserSandboxHandle
  workspaceFS: WorkspaceFS
  release: () => Promise<void>
}

export interface UserSandboxContextDeps {
  getUserSandbox?: typeof defaultGetUserSandbox
  executeCommand?: typeof defaultExecuteCommand
}

const sandboxWorkspaceFsCache = new WeakMap<Sandbox, WorkspaceFS>()

export function getSandboxWorkspaceFS(sandbox: Sandbox): WorkspaceFS {
  const cached = sandboxWorkspaceFsCache.get(sandbox)
  if (cached) return cached
  const created = createSandboxWorkspaceFS({
    executeCommand: (cmd, cwd) => defaultExecuteCommand(sandbox, cmd, cwd),
  })
  sandboxWorkspaceFsCache.set(sandbox, created)
  return created
}

export async function resolveUserSandboxContext(
  params: ResolveUserSandboxContextParams,
  deps: UserSandboxContextDeps = {}
): Promise<UserSandboxContext> {
  const getUserSandbox = deps.getUserSandbox ?? defaultGetUserSandbox
  const executeCommand = deps.executeCommand ?? defaultExecuteCommand

  const handle = await getUserSandbox({
    userId: params.userId,
    userEmail: params.userEmail,
    apiKey: params.apiKey,
  })
  const sandbox = handle.sandbox

  await executeCommand(sandbox, `mkdir -p ${SANDBOX_WORKSPACE_ROOT}`)

  const workspaceFS = deps.executeCommand
    ? createSandboxWorkspaceFS({
        executeCommand: (cmd, cwd) => executeCommand(sandbox, cmd, cwd),
      })
    : getSandboxWorkspaceFS(sandbox)

  return {
    workspaceRoot: SANDBOX_WORKSPACE_ROOT,
    sandbox,
    handle,
    workspaceFS,
    release: () => releaseUserSandbox(params.userId),
  }
}
