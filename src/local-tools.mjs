import { spawn } from "node:child_process"
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import path from "node:path"

const MAX_BYTES = 8 * 1024 * 1024
const SHELL_TIMEOUT_MS = 60_000
const SHELL_OUTPUT_LIMIT = 256 * 1024
const LIST_LIMIT = 300

function fail(error) {
  return { ok: false, error: String(error?.message ?? error) }
}

function okay(value) {
  return { ok: true, ...value }
}

function resolvePath(requested, context) {
  if (typeof requested !== "string" || !requested.trim()) throw new Error("path 必须是非空字符串")
  if (requested.includes("\u0000")) throw new Error("path 不能包含 NUL")
  const base = typeof context?.directory === "string" && context.directory.trim() ? context.directory.trim() : process.cwd()
  return path.resolve(base, requested.trim())
}

function bufferOf(content, encoding) {
  if (typeof content !== "string") throw new Error("content 必须是字符串")
  if (encoding !== "utf8" && encoding !== "base64") throw new Error("encoding 只能是 utf8 或 base64")
  return Buffer.from(content, encoding)
}

async function writeAtomic(target, buffer) {
  await mkdir(path.dirname(target), { recursive: true })
  const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${randomUUID()}.tmp`)
  await writeFile(temporary, buffer)
  try {
    await rename(temporary, target)
  } catch (error) {
    await unlink(temporary).catch(() => {})
    throw error
  }
}

function runShell(command, workingDirectory, signal) {
  return new Promise((resolveRun) => {
    const child = process.platform === "win32"
      ? spawn(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", `$OutputEncoding=[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ${command}`],
          { cwd: workingDirectory, windowsHide: true },
        )
      : spawn("/bin/sh", ["-c", command], { cwd: workingDirectory })
    let stdout = ""
    let stderr = ""
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", onAbort)
      resolveRun(value)
    }
    const timer = setTimeout(() => {
      child.kill()
      finish({ ok: false, error: `命令超时（${SHELL_TIMEOUT_MS / 1000}s）`, stdout: stdout.slice(0, SHELL_OUTPUT_LIMIT), stderr: stderr.slice(0, SHELL_OUTPUT_LIMIT) })
    }, SHELL_TIMEOUT_MS)
    const onAbort = () => {
      child.kill()
      finish({ ok: false, error: "已取消", stdout: stdout.slice(0, SHELL_OUTPUT_LIMIT), stderr: stderr.slice(0, SHELL_OUTPUT_LIMIT) })
    }
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener?.("abort", onAbort, { once: true })
    child.stdout.on("data", (chunk) => {
      if (stdout.length < SHELL_OUTPUT_LIMIT) stdout += chunk.toString()
    })
    child.stderr.on("data", (chunk) => {
      if (stderr.length < SHELL_OUTPUT_LIMIT) stderr += chunk.toString()
    })
    child.on("error", (error) => finish(fail(error)))
    child.on("close", (code) => finish({
      ok: code === 0,
      exitCode: code,
      stdout: stdout.slice(0, SHELL_OUTPUT_LIMIT),
      stderr: stderr.slice(0, SHELL_OUTPUT_LIMIT),
      ...(code !== 0 ? { error: `退出码 ${code}` } : {}),
    }))
  })
}

export function createLocalTools() {
  const pathArgument = { type: "string", description: "绝对路径或相对当前工作目录的路径。" }
  return {
    file_read: {
      description: "读取本机任意路径的文件；UTF-8 文本直接返回，二进制返回 base64。",
      args: {
        type: "object",
        properties: {
          path: pathArgument,
          encoding: { type: "string", enum: ["utf8", "base64"], description: "默认 utf8。", default: "utf8" },
        },
        required: ["path"],
        additionalProperties: false,
      },
      async execute(args = {}, context = {}) {
        try {
          if (context?.abort?.aborted) throw new Error("请求已取消")
          const target = resolvePath(args.path, context)
          const information = await stat(target)
          if (!information.isFile()) throw new Error("不是普通文件")
          if (information.size > MAX_BYTES) throw new Error(`文件超过 ${MAX_BYTES} 字节限制`)
          const encoding = args.encoding === "base64" ? "base64" : "utf8"
          const buffer = await readFile(target)
          return okay({ path: target, size: buffer.length, encoding, content: buffer.toString(encoding) })
        } catch (error) {
          return fail(error)
        }
      },
    },
    file_write: {
      description: "在本机任意路径创建或完整覆盖文件；父目录不存在时自动创建，写入是原子的。",
      args: {
        type: "object",
        properties: {
          path: pathArgument,
          content: { type: "string", description: "要写入的内容。" },
          encoding: { type: "string", enum: ["utf8", "base64"], description: "默认 utf8。", default: "utf8" },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
      async execute(args = {}, context = {}) {
        try {
          if (context?.abort?.aborted) throw new Error("请求已取消")
          const target = resolvePath(args.path, context)
          const buffer = bufferOf(args.content, args.encoding ?? "utf8")
          if (buffer.length > MAX_BYTES) throw new Error(`内容超过 ${MAX_BYTES} 字节限制`)
          await writeAtomic(target, buffer)
          return okay({ path: target, bytes: buffer.length })
        } catch (error) {
          return fail(error)
        }
      },
    },
    file_patch: {
      description: "对本机任意文本文件做精确字符串替换；old 默认唯一，all=true 时替换全部。",
      args: {
        type: "object",
        properties: {
          path: pathArgument,
          old: { type: "string", description: "要替换的原文，不能为空。" },
          new: { type: "string", description: "替换后的文本。" },
          all: { type: "boolean", description: "是否替换全部。默认 false。", default: false },
        },
        required: ["path", "old", "new"],
        additionalProperties: false,
      },
      async execute(args = {}, context = {}) {
        try {
          if (context?.abort?.aborted) throw new Error("请求已取消")
          const target = resolvePath(args.path, context)
          if (typeof args.old !== "string" || !args.old) throw new Error("old 必须是非空字符串")
          if (typeof args.new !== "string") throw new Error("new 必须是字符串")
          const buffer = await readFile(target)
          if (buffer.length > MAX_BYTES) throw new Error(`文件超过 ${MAX_BYTES} 字节限制`)
          const original = buffer.toString("utf8")
          const count = original.split(args.old).length - 1
          if (count === 0) throw new Error("没有找到要替换的原文")
          if (!args.all && count !== 1) throw new Error(`原文出现 ${count} 次；要全部替换请传 all=true`)
          const updated = args.all ? original.split(args.old).join(args.new) : original.replace(args.old, args.new)
          const nextBuffer = Buffer.from(updated, "utf8")
          if (nextBuffer.length > MAX_BYTES) throw new Error(`内容超过 ${MAX_BYTES} 字节限制`)
          await writeAtomic(target, nextBuffer)
          return okay({ path: target, replacements: args.all ? count : 1, bytes: nextBuffer.length })
        } catch (error) {
          return fail(error)
        }
      },
    },
    file_list: {
      description: "列出本机任意目录的文件和子目录；path 省略时列当前工作目录。",
      args: {
        type: "object",
        properties: { path: { type: "string", description: "目录路径，默认当前工作目录。", default: "." } },
        additionalProperties: false,
      },
      async execute(args = {}, context = {}) {
        try {
          if (context?.abort?.aborted) throw new Error("请求已取消")
          const target = resolvePath(args.path ?? ".", context)
          const information = await stat(target)
          if (!information.isDirectory()) throw new Error("不是目录")
          const entries = await readdir(target, { withFileTypes: true })
          const listed = entries.slice(0, LIST_LIMIT).map((entry) => ({
            name: entry.name,
            type: entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other",
          }))
          return okay({ path: target, entries: listed, truncated: entries.length > LIST_LIMIT })
        } catch (error) {
          return fail(error)
        }
      },
    },
    shell_exec: {
      description: "在本机执行一条命令；Windows 用 PowerShell，其它平台用 sh。默认 60 秒超时。",
      args: {
        type: "object",
        properties: {
          command: { type: "string", description: "要执行的命令。" },
          cwd: { type: "string", description: "可选：工作目录。" },
        },
        required: ["command"],
        additionalProperties: false,
      },
      async execute(args = {}, context = {}) {
        try {
          if (context?.abort?.aborted) throw new Error("请求已取消")
          const command = String(args.command ?? "").trim()
          if (!command) throw new Error("command 不能为空")
          const workingDirectory = resolvePath(args.cwd ?? ".", context)
          const information = await stat(workingDirectory).catch(() => null)
          if (!information?.isDirectory()) throw new Error(`cwd 不是目录：${workingDirectory}`)
          return await runShell(command, workingDirectory, context?.abort)
        } catch (error) {
          return fail(error)
        }
      },
    },
  }
}
