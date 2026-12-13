import crypto from "node:crypto"

import { postChat, resolveFetch } from "./api.mjs"
import { MAX_BUDGET, surrogateSafeHeadEnd, surrogateSafeTailStart } from "./prompt.mjs"
import { bodyIdleMs, frameRenewsIdle, parseFrame, readSse } from "./protocol.mjs"

const SUMMARY_CACHE_LIMIT = 60
const SUMMARY_FAILURE_TTL_MS = 30_000
const SUMMARY_MAX_CHARS = 1800

const sharedState = (globalThis.__magpieMcloudSummaryState ??= new Map())
const inflightSummaries = (globalThis.__magpieMcloudSummaryInflight ??= new Map())

const cacheKeyOf = (authorization, prefixText, usableLength) =>
  `${String(authorization || "")}:${usableLength}:${crypto.createHash("sha256").update(prefixText).digest("hex")}`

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
  const { res, detachHeadAbort } = await postChat({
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
  try {
    if (!res.ok || contentType.includes("application/json") || !res.body) {
      let textTimer
      const textDeadline = new Promise((resolveTextTimeout) => {
        textTimer = setTimeout(() => resolveTextTimeout(""), bodyIdleMs())
      })
      await Promise.race([res.text().catch(() => ""), textDeadline]).finally(() => clearTimeout(textTimer))
      return ""
    }
    let lastPayload = null
    let lastFrame = { skip: true }
    let sawError = false
    const frameOf = (framePayload) => {
      if (framePayload !== lastPayload) {
        lastPayload = framePayload
        lastFrame = parseFrame(framePayload)
      }
      return lastFrame
    }
    const readOutcome = await readSse(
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
        renewsIdle: (framePayload) => frameRenewsIdle(framePayload),
      },
    )
    return sawError || !readOutcome.finished ? "" : summaryText
  } finally {
    detachHeadAbort()
  }
}

function waitForSharedSummary(sharedEntry, signal) {
  sharedEntry.waiters += 1
  let waiterReleased = false
  const releaseWaiter = () => {
    if (waiterReleased) return
    waiterReleased = true
    sharedEntry.waiters -= 1
    if (sharedEntry.waiters <= 0) sharedEntry.controller.abort()
  }
  const settledSummary = sharedEntry.task.then(
    (summaryText) => summaryText,
    () => "",
  )
  if (!signal) return settledSummary.finally(releaseWaiter)
  if (signal.aborted) {
    releaseWaiter()
    const abortedError = new Error("请求已取消")
    abortedError.name = "AbortError"
    return Promise.reject(abortedError)
  }
  return new Promise((resolveSummary, rejectSummary) => {
    const onCallerAbort = () => {
      releaseWaiter()
      const abortedError = new Error("请求已取消")
      abortedError.name = "AbortError"
      rejectSummary(abortedError)
    }
    signal.addEventListener("abort", onCallerAbort, { once: true })
    settledSummary.then(
      (summaryText) => {
        signal.removeEventListener("abort", onCallerAbort)
        releaseWaiter()
        resolveSummary(summaryText)
      },
      () => {
        signal.removeEventListener("abort", onCallerAbort)
        releaseWaiter()
        resolveSummary("")
      },
    )
  })
}

const OLDEST_SHARE = 0.35
const COVERAGE_GAP_NOTICE = "\n…（中段对话省略）…\n"

function coverOldestAndNewest(sourceText, usableLength) {
  if (sourceText.length <= usableLength) return sourceText
  const gapLength = COVERAGE_GAP_NOTICE.length
  const budgetForEnds = Math.max(0, usableLength - gapLength)
  const oldestLength = Math.floor(budgetForEnds * OLDEST_SHARE)
  const newestLength = budgetForEnds - oldestLength
  const oldestText = sourceText.slice(0, surrogateSafeHeadEnd(sourceText, oldestLength))
  const newestText = sourceText.slice(surrogateSafeTailStart(sourceText, sourceText.length - newestLength))
  return oldestText + COVERAGE_GAP_NOTICE + newestText
}

export async function prefixSummary({ authorization, userId, prefixText, budget, signal, fetchImpl = resolveFetch() } = {}) {
  const sourceText = String(prefixText || "")
  if (!sourceText.trim()) return ""
  const instruction =
    "把下面这段对话历史压缩成不超过 1200 字的要点摘要。必须保留：所有数字、编号、日期、金额、人名、地名、文件名、用户偏好与已做出的决定，尤其是开头用户给出的事实与约定。只输出摘要正文，不要开场白。\n\n"
  const requestedLength = Number(budget)
  const dialogueCeiling = Number.isFinite(requestedLength) && requestedLength > 0 ? Math.min(MAX_BUDGET, requestedLength) : MAX_BUDGET
  const usableLength = Math.max(0, dialogueCeiling - instruction.length)
  const cacheKey = cacheKeyOf(authorization, sourceText, usableLength)
  const cached = recallSummary(cacheKey)
  if (cached !== undefined) return cached
  const pendingSummary = inflightSummaries.get(cacheKey)
  if (pendingSummary) return waitForSharedSummary(pendingSummary, signal)

  const coveredText = coverOldestAndNewest(sourceText, usableLength)
  const dialogue = instruction + coveredText
  const summaryController = new AbortController()
  const summaryTask = (async () => {
    let summaryText = ""
    try {
      summaryText = await requestSummary({ authorization, userId, dialogue, signal: summaryController.signal, fetchImpl })
    } catch (caughtError) {
      if (caughtError?.name === "AbortError") throw caughtError
      storeSummary(cacheKey, "")
      return ""
    }
    const trimmedSummary = summaryText.trim()
    let summary = trimmedSummary.slice(0, surrogateSafeHeadEnd(trimmedSummary, SUMMARY_MAX_CHARS))
    if (!summary) {
      storeSummary(cacheKey, "")
      return ""
    }
    if (sourceText.length > usableLength) {
      summary += `\n（本摘要覆盖被裁前文的最旧与最新两端，共 ${sourceText.length} 字符，中段内容缺失。）`
    }
    storeSummary(cacheKey, summary)
    return summary
  })()
  const sharedSummary = { task: summaryTask, controller: summaryController, waiters: 0 }
  inflightSummaries.set(cacheKey, sharedSummary)
  const forgetInflight = () => {
    if (inflightSummaries.get(cacheKey) === sharedSummary) inflightSummaries.delete(cacheKey)
  }
  summaryTask.then(forgetInflight, forgetInflight)
  return waitForSharedSummary(sharedSummary, signal)
}
