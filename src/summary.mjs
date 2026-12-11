import crypto from "node:crypto"

import { postChat, resolveFetch } from "./api.mjs"
import { MAX_BUDGET } from "./prompt.mjs"
import { parseFrame, readSse } from "./protocol.mjs"

const SUMMARY_CACHE_LIMIT = 60
const SUMMARY_FAILURE_TTL_MS = 30_000
const SUMMARY_MAX_CHARS = 1800

const sharedState = (globalThis.__magpieMcloudSummaryState ??= new Map())

const cacheKeyOf = (authorization, prefixText) =>
  `${String(authorization || "")}:${crypto.createHash("sha256").update(prefixText).digest("hex")}`

function recallSummary(cacheKey) {
  const record = sharedState.get(cacheKey)
  if (!record) return undefined
  if (record.summary === "" && Date.now() - record.cachedAt >= SUMMARY_FAILURE_TTL_MS) {
    sharedState.delete(cacheKey)
    return undefined
  }
  return record.summary
}

function storeSummary(cacheKey, summary) {
  if (!sharedState.has(cacheKey) && sharedState.size >= SUMMARY_CACHE_LIMIT) {
    const oldestKey = sharedState.keys().next().value
    if (oldestKey !== undefined) sharedState.delete(oldestKey)
  }
  sharedState.set(cacheKey, { cachedAt: Date.now(), summary })
}

export async function prefixSummary({ authorization, userId, prefixText, signal, fetchImpl = resolveFetch() } = {}) {
  const sourceText = String(prefixText || "")
  if (!sourceText.trim()) return ""
  const cacheKey = cacheKeyOf(authorization, sourceText)
  const cached = recallSummary(cacheKey)
  if (cached !== undefined) return cached

  const instruction =
    "把下面这段对话历史压缩成不超过 1200 字的要点摘要。必须保留：所有数字、编号、日期、金额、人名、地名、文件名、用户偏好与已做出的决定。只输出摘要正文，不要开场白。\n\n"
  const dialogue = instruction + sourceText.slice(0, MAX_BUDGET - instruction.length)
  let summaryText = ""
  try {
    const { res } = await postChat({
      authorization,
      userId,
      dialogue,
      prompt: "",
      thinking: false,
      webSearch: false,
      sessionId: "",
      signal,
      fetchImpl,
    })
    const contentType = res.headers.get("content-type") || ""
    if (!res.ok || contentType.includes("application/json") || !res.body) {
      storeSummary(cacheKey, "")
      return ""
    }
    await readSse(res.body, (framePayload) => {
      const frame = parseFrame(framePayload)
      if (frame.text) summaryText += frame.text
    }, { isFinishPayload: (framePayload) => parseFrame(framePayload).done === true })
  } catch {
    storeSummary(cacheKey, "")
    return ""
  }
  const summary = summaryText.trim().slice(0, SUMMARY_MAX_CHARS)
  storeSummary(cacheKey, summary)
  return summary
}