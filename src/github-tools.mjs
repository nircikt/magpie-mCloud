import { spawn } from "node:child_process"

const API_ROOT = "https://api.github.com"
const TOKEN_TIMEOUT_MS = 15_000
const REQUEST_TIMEOUT_MS = 60_000

function fail(error) {
  return { ok: false, error: String(error?.message ?? error) }
}

function okay(value) {
  return { ok: true, ...value }
}

function gitHubToken(signal) {
  return new Promise((resolveToken, rejectToken) => {
    const child = spawn("gh", ["auth", "token"], { windowsHide: true })
    let standardOutput = ""
    let standardError = ""
    let settled = false
    const finish = (callback, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", onAbort)
      callback(value)
    }
    const timer = setTimeout(() => {
      child.kill()
      finish(rejectToken, new Error("gh auth token 超时"))
    }, TOKEN_TIMEOUT_MS)
    const onAbort = () => {
      child.kill()
      finish(rejectToken, new Error("已取消"))
    }
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener?.("abort", onAbort, { once: true })
    child.stdout.on("data", (chunk) => {
      standardOutput += chunk.toString()
    })
    child.stderr.on("data", (chunk) => {
      standardError += chunk.toString()
    })
    child.on("error", (error) => finish(rejectToken, new Error(`找不到 gh CLI：${error.message}`)))
    child.on("close", (code) => {
      const token = standardOutput.trim()
      if (code === 0 && token) finish(resolveToken, token)
      else finish(rejectToken, new Error(`gh auth token 失败（${code}）${standardError.trim().slice(0, 200)}`))
    })
  })
}

async function gitHubApi(token, method, endpoint, body, signal) {
  const response = await fetch(`${API_ROOT}${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "magpie-mcloud",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...(signal ? [signal] : [])]),
  })
  const responseText = await response.text()
  let payload = null
  try {
    payload = JSON.parse(responseText)
  } catch {}
  if (!response.ok) throw new Error(`GitHub ${method} ${endpoint} → ${response.status}：${payload?.message ?? responseText.slice(0, 200)}`)
  return payload
}

function repositoryOf(repository) {
  const cleaned = String(repository ?? "").trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "")
  const parts = cleaned.split("/")
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new Error("repo 必须是 owner/name")
  return cleaned
}

function encodePath(filePath) {
  return String(filePath).split("/").map(encodeURIComponent).join("/")
}

export function createGitHubTools() {
  const repositoryArgument = { type: "string", description: "仓库，owner/name 形式。" }
  const pathArgument = { type: "string", description: "仓库内文件路径。" }
  const branchArgument = { type: "string", description: "可选：分支名。默认默认分支。" }
  return {
    github_read: {
      description: "读取 GitHub 仓库文件。用本机 gh 登录态鉴权。",
      args: {
        type: "object",
        properties: { repo: repositoryArgument, path: pathArgument, branch: branchArgument },
        required: ["repo", "path"],
        additionalProperties: false,
      },
      async execute(args = {}, context = {}) {
        try {
          const repository = repositoryOf(args.repo)
          const filePath = String(args.path ?? "").replace(/^\/+/, "")
          if (!filePath) throw new Error("path 不能为空")
          const token = await gitHubToken(context?.abort)
          const reference = args.branch ? `?ref=${encodeURIComponent(String(args.branch))}` : ""
          const payload = await gitHubApi(token, "GET", `/repos/${repository}/contents/${encodePath(filePath)}${reference}`, undefined, context?.abort)
          if (Array.isArray(payload)) {
            return okay({ repo: repository, path: filePath, type: "directory", entries: payload.map((entry) => ({ name: entry.name, type: entry.type })) })
          }
          const buffer = Buffer.from(String(payload.content ?? ""), "base64")
          const isText = !buffer.includes(0)
          return okay({ repo: repository, path: filePath, sha: payload.sha, size: buffer.length, encoding: isText ? "utf8" : "base64", content: buffer.toString(isText ? "utf8" : "base64") })
        } catch (error) {
          return fail(error)
        }
      },
    },
    github_write: {
      description: "创建或更新 GitHub 仓库里的单个文件并直接提交推送。",
      args: {
        type: "object",
        properties: {
          repo: repositoryArgument,
          path: pathArgument,
          content: { type: "string", description: "新的完整文件内容。" },
          message: { type: "string", description: "提交信息。" },
          branch: branchArgument,
        },
        required: ["repo", "path", "content", "message"],
        additionalProperties: false,
      },
      async execute(args = {}, context = {}) {
        try {
          const repository = repositoryOf(args.repo)
          const filePath = String(args.path ?? "").replace(/^\/+/, "")
          if (!filePath) throw new Error("path 不能为空")
          if (typeof args.content !== "string") throw new Error("content 必须是字符串")
          const message = String(args.message ?? "").trim()
          if (!message) throw new Error("message 不能为空")
          const token = await gitHubToken(context?.abort)
          const branch = args.branch ? String(args.branch) : undefined
          const reference = branch ? `?ref=${encodeURIComponent(branch)}` : ""
          let oldSha = ""
          try {
            const existing = await gitHubApi(token, "GET", `/repos/${repository}/contents/${encodePath(filePath)}${reference}`, undefined, context?.abort)
            if (!Array.isArray(existing)) oldSha = existing.sha
          } catch (error) {
            if (!String(error.message).includes("→ 404")) throw error
          }
          const result = await gitHubApi(token, "PUT", `/repos/${repository}/contents/${encodePath(filePath)}`, {
            message,
            content: Buffer.from(args.content, "utf8").toString("base64"),
            ...(oldSha ? { sha: oldSha } : {}),
            ...(branch ? { branch } : {}),
          }, context?.abort)
          return okay({ repo: repository, path: filePath, commit: result?.commit?.sha ?? null, url: result?.content?.html_url ?? null })
        } catch (error) {
          return fail(error)
        }
      },
    },
  }
}
