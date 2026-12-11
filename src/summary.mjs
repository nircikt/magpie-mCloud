import crypto from "node:crypto"

import { postChat, resolveFetch } from "./api.mjs"
import { MAX_BUDGET } from "./prompt.mjs"
import { parseFrame, readSse } from "./protocol.mjs"

const SUMMARY_CACHE_LIMIT = 60
const SUMMARY_FAILURE_TTL_MS = 30_000
const SUMMARY_MAX_CHARS = 1800

const sharedState = (globalThis.__magpieMcloudSummaryState ??= new Map())
const inflightSummaries = (globalThis.__magpieMcloudSummaryInflight ??= new Map())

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

async function requestSummary({ authorization, userId, dialogue, signal, fetchImpl }) {
  let summaryText = ""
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
    await res.text().catch(() => "")
    return ""
  }
  let lastPayload = ""
  let lastFrame = null
  let sawError = false
  const frameOf = (framePayload) => {
    if (framePayload !== lastPayload) {
      lastPayload = framePayload
      lastFrame = parseFrame(framePayload)
    }
    return lastFrame
  }
  await readSse(
    res.body,
    (framePayload) => {
      const frame = frameOf(framePayload)
      if (frame.error) sawError = true
      if (frame.text && !sawError) summaryText += frame.text
    },
    {
      isFinishPayload: (framePayload) => {
        const finishFrame = frameOf(framePayload)
        return finishFrame.done === true || !!finishFrame.error
      },
      renewsIdle: (framePayload) => !frameOf(framePayload).skip,
    },
  )
  return sawError ? "" : summaryText
}

export async function prefixSummary({ authorization, userId, prefixText, signal, fetchImpl = resolveFetch() } = {}) {
  const sourceText = String(prefixText || "")
  if (!sourceText.trim()) return ""
  const cacheKey = cacheKeyOf(authorization, sourceText)
  const cached = recallSummary(cacheKey)
  if (cached !== undefined) return cached
  const pendingSummary = inflightSummaries.get(cacheKey)
  if (pendingSummary) {
    try {
      return await pendingSummary
    } catch (sharedError) {
      if (signal?.aborted) throw sharedError
      return ""
    }
  }

  const instruction =
    "把下面这段对话历史压缩成不超过 1200 字的要点摘要。必须保留：所有数字、编号、日期、金额、人名、地名、文件名、用户偏好与已做出的决定。只输出摘要正文，不要开场白。\n\n"
  const usableLength = MAX_BUDGET - instruction.length
  const coveredText = sourceText.slice(-usableLength)
  const dialogue = instruction + coveredText
  const summaryTask = (async () => {
    let summaryText = ""
    try {
      summaryText = await requestSummary({ authorization, userId, dialogue, signal, fetchImpl })
    } catch (caughtError) {
      if (caughtError?.name === "AbortError" || signal?.aborted) throw caughtError
      storeSummary(cacheKey, "")
      return ""
    }
    let summary = summaryText.trim().slice(0, SUMMARY_MAX_CHARS)
    if (sourceText.length > usableLength) {
      summary += `\n（本摘要仅覆盖被裁前文的后 ${usableLength} 字符，共 ${sourceText.length} 字符，更早内容缺失。）`
    }
    storeSummary(cacheKey, summary)
    return summary
  })()
  inflightSummaries.set(cacheKey, summaryTask)
  try {
    return await summaryTask
  } finally {
    inflightSummaries.delete(cacheKey)
  }
}
