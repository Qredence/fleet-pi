import { posix } from "node:path"

import { FileError, LineScanner, err, ok } from "@earendil-works/pi-durable/env"

import { USER_VOLUME_ROOT } from "../mutation-tier"

import { resolveHostedSandboxPath } from "./hosted-sandbox"

import type { Context } from "@earendil-works/chord/context"
import type {
  BinaryReader,
  ExecutionEnv,
  FileInfo,
  LineScan,
  Result,
} from "@earendil-works/pi-durable/env"

export type HostedCommandResult = {
  exitCode: number
  output: string
}

export type HostedStatResult =
  | { kind: "file"; size: number; mtimeMs?: number }
  | { kind: "dir"; mtimeMs?: number }

/** Files and shell calls the hosted environment can make. */
export type HostedSandboxPort = {
  read: (path: string) => Promise<string>
  write: (path: string, content: string) => Promise<void>
  exec: (command: string) => Promise<HostedCommandResult>
  /** Direct children of a workspace-relative directory. */
  list?: (
    dir: string
  ) => Promise<Array<{ name: string; isDirectory: boolean; size?: number }>>
  /** Lightweight metadata lookup that avoids transferring file contents. */
  stat?: (path: string) => Promise<HostedStatResult> | HostedStatResult
}

type ShellOptions = {
  onOutput?: (
    text: string,
    context: Context,
    info: { stream: "stdout" | "stderr" }
  ) => void
}

const unsupportedFileMethods = [
  "openTextLineReader",
  "readTextLines",
  "readBinaryFile",
  "appendFile",
  "truncateFile",
  "flushFile",
  "flushDir",
  "renameFile",
  "listDir",
  "openDirReader",
  "watch",
  "createDir",
  "remove",
  "createTempDir",
  "createTempFile",
] as const

function unsupported(method: string) {
  return () => Promise.resolve(err(new FileError("not_supported", method)))
}

function bounded(path: string): Result<string, FileError> {
  try {
    return ok(resolveHostedSandboxPath(path))
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid path"
    return err(new FileError("invalid", message, path))
  }
}

/** Workspace-relative path the text port stores. */
function portPath(absolute: string) {
  if (absolute === USER_VOLUME_ROOT) return ""
  return absolute.slice(USER_VOLUME_ROOT.length + 1)
}

function toFileError(error: unknown, path: string) {
  const code =
    error && typeof error === "object" && "code" in error
      ? String(Reflect.get(error, "code"))
      : ""
  const message =
    error instanceof Error ? error.message : "Could not read the file."
  const cause = error instanceof Error ? error : undefined
  if (
    code === "ENOENT" ||
    code === "not_found" ||
    /no such (?:file|directory)|enoent/i.test(message)
  ) {
    return new FileError("not_found", message, path, cause)
  }
  if (
    code === "EACCES" ||
    code === "EPERM" ||
    /escapes workspace|outside the workspace|permission/i.test(message)
  ) {
    return new FileError("permission_denied", message, path, cause)
  }
  return new FileError("unknown", message, path, cause)
}

function fileInfoOf(absolute: string, bytes: Uint8Array): FileInfo {
  return {
    name: posix.basename(absolute),
    path: absolute,
    kind: "file",
    size: bytes.byteLength,
    mtimeMs: 0,
  }
}

function fileInfoFromStat(absolute: string, info: HostedStatResult): FileInfo {
  return {
    name: posix.basename(absolute),
    path: absolute,
    kind: info.kind === "dir" ? "directory" : "file",
    size: info.kind === "file" ? info.size : 0,
    mtimeMs: info.mtimeMs ?? 0,
  }
}

function splitPortPath(rel: string): { dir: string; name: string } {
  const slash = rel.lastIndexOf("/")
  return slash === -1
    ? { dir: "", name: rel }
    : { dir: rel.slice(0, slash), name: rel.slice(slash + 1) }
}

function binaryReader(info: FileInfo, bytes: Uint8Array): BinaryReader {
  let closed = false
  const closedError = <T>(): Result<T, FileError> =>
    err(new FileError("invalid", "Binary reader is closed", info.path))
  return {
    info(): Promise<Result<FileInfo, FileError>> {
      if (closed) return Promise.resolve(closedError())
      return Promise.resolve(ok(info))
    },
    read(offset, length): Promise<Result<Uint8Array, FileError>> {
      if (closed) return Promise.resolve(closedError())
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(length) ||
        length < 0
      ) {
        return Promise.resolve(
          err(new FileError("invalid", "Invalid read range", info.path))
        )
      }
      const start = Math.min(offset, bytes.length)
      const end = Math.min(start + length, bytes.length)
      return Promise.resolve(ok(bytes.subarray(start, end)))
    },
    scanLines(options): Promise<Result<LineScan, FileError>> {
      if (closed) return Promise.resolve(closedError())
      try {
        const scanner = new LineScanner(options.startLine, options.endLine)
        scanner.push(bytes)
        return Promise.resolve(ok(scanner.finish()))
      } catch {
        return Promise.resolve(
          err(new FileError("invalid", "Invalid line range", info.path))
        )
      }
    },
    close() {
      closed = true
      return Promise.resolve()
    },
  }
}

/** Exposes the selected workspace's file and shell operations to Pi tools. */
export function createHostedExecutionEnv(
  id: string,
  port: HostedSandboxPort
): ExecutionEnv {
  const readPort = async (
    absolute: string
  ): Promise<Result<string, FileError>> => {
    try {
      return ok(await port.read(portPath(absolute)))
    } catch (error) {
      return err(toFileError(error, absolute))
    }
  }

  const env: Record<string, unknown> = {
    id,
    cwd: USER_VOLUME_ROOT,
    absolutePath: (path: string) => Promise.resolve(bounded(path)),
    joinPath: (parts: string[]) =>
      Promise.resolve(bounded(posix.normalize(posix.join(...parts)))),
    canonicalPath: (path: string) => Promise.resolve(bounded(path)),
    readTextFile: async (path: string) => {
      const located = bounded(path)
      if (!located.ok) return located
      return readPort(located.value)
    },
    writeFile: async (path: string, content: string | Uint8Array) => {
      const located = bounded(path)
      if (!located.ok) return located
      const text =
        typeof content === "string"
          ? content
          : new TextDecoder().decode(content)
      try {
        await port.write(portPath(located.value), text)
        return ok(undefined)
      } catch (error) {
        return err(toFileError(error, located.value))
      }
    },
    exists: async (path: string) => {
      const located = bounded(path)
      if (!located.ok) return located
      const rel = portPath(located.value)
      if (port.stat) {
        try {
          await port.stat(rel)
          return ok(true)
        } catch (error) {
          const fileError = toFileError(error, located.value)
          if (fileError.code === "not_found") return ok(false)
          return err(fileError)
        }
      }
      if (port.list) {
        if (!rel) return ok(true)
        const { dir, name } = splitPortPath(rel)
        try {
          const entries = await port.list(dir)
          return ok(entries.some((entry) => entry.name === name))
        } catch (error) {
          const fileError = toFileError(error, located.value)
          if (fileError.code === "not_found") return ok(false)
          if (fileError.code === "permission_denied") return err(fileError)
          // Fall back to reading when a port's list() throws an unclassified error.
        }
      }
      const text = await readPort(located.value)
      if (text.ok) return ok(true)
      if (text.error.code === "not_found") return ok(false)
      return text
    },
    fileInfo: async (path: string) => {
      const located = bounded(path)
      if (!located.ok) return located
      const rel = portPath(located.value)
      if (port.stat) {
        try {
          const info = await port.stat(rel)
          return ok(fileInfoFromStat(located.value, info))
        } catch (error) {
          return err(toFileError(error, located.value))
        }
      }
      if (port.list) {
        if (!rel) {
          return ok(fileInfoFromStat(located.value, { kind: "dir" }))
        }
        const { dir, name } = splitPortPath(rel)
        try {
          const entries = await port.list(dir)
          const match = entries.find((entry) => entry.name === name)
          if (!match) {
            return err(
              new FileError("not_found", `No such file: ${rel}`, located.value)
            )
          }
          if (match.isDirectory) {
            return ok(fileInfoFromStat(located.value, { kind: "dir" }))
          }
          if (typeof match.size === "number") {
            return ok(
              fileInfoFromStat(located.value, {
                kind: "file",
                size: match.size,
              })
            )
          }
        } catch (error) {
          const fileError = toFileError(error, located.value)
          if (
            fileError.code === "not_found" ||
            fileError.code === "permission_denied"
          ) {
            return err(fileError)
          }
          // Fall back to reading when a port's list() throws an unclassified error.
        }
      }
      const text = await readPort(located.value)
      if (!text.ok) return text
      const bytes = new TextEncoder().encode(text.value)
      return ok(fileInfoOf(located.value, bytes))
    },
    openBinaryReader: async (path: string) => {
      const located = bounded(path)
      if (!located.ok) return located
      const text = await readPort(located.value)
      if (!text.ok) return text
      const bytes = new TextEncoder().encode(text.value)
      return ok(binaryReader(fileInfoOf(located.value, bytes), bytes))
    },
    exec: async (
      command: string | ReadonlyArray<string>,
      options: ShellOptions | undefined,
      context: Context
    ) => {
      const line = typeof command === "string" ? command : command.join(" ")
      const result = await port.exec(line)
      options?.onOutput?.(result.output, context, { stream: "stdout" })
      return ok({ exitCode: result.exitCode })
    },
    cleanup: (_context: Context) => Promise.resolve(),
  }
  for (const method of unsupportedFileMethods) {
    env[method] = unsupported(method)
  }
  return env as unknown as ExecutionEnv
}
