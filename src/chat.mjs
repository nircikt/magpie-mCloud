import { UpstreamError, postChat, resolveFetch } from "./api.mjs"
import { DEFAULT_BUDGET, MAX_BUDGET, buildDialogue, buildSystemPrompt } from "./prompt.mjs"
import { OVER_LIMIT_CODE, appendDelta, parseFrame, readSse } from "./protocol.mjs"
import { TOOL_CALL_REMINDER, createMarkerSplitter, extractToolCalls } from "./tools.mjs"

const EMPTY_RETRY_DELAYS_MS = [600, 1500]

function sleepBeforeEmptyRetry(retryIndex, signal) {
  const delayMs = EMPTY_RETRY_DELAYS_MS[retryIndex - 1] || 1500
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const abortedError = new Error("请求已取消")
      abortedError.name = "AbortError"
      reject(abortedError)
      return
    }
    const onAbort = () => {
      clearTimeout(retryTimer)
      const abortedError = new Error("请求已取消")
      abortedError.name = "AbortError"
      reject(abortedError)
    }
    const retryTimer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, delayMs)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

const HELD_OUTPUT_LIMIT = 64
const BROKEN_MARKUP_PATTERN = /<\/?(?:arg_value|DSML|invoke|parameter)\b/i

function isCjkCodeUnit(codeUnit) {
  return (codeUnit >= 0x3400 && codeUnit <= 0x9fff) || (codeUnit >= 0xf900 && codeUnit <= 0xfaff)
}

export function estimateTokens(text) {
  const sourceText = String(text || "")
  let cjkCount = 0
  for (let characterIndex = 0; characterIndex < sourceText.length; characterIndex++) {
    if (isCjkCodeUnit(sourceText.charCodeAt(characterIndex))) cjkCount++
  }
  return Math.round(cjkCount + (sourceText.length - cjkCount) / 4)
}

export async function errorFromResponse(upstreamResponse) {
  const errorBodyText = await upstreamResponse.text().catch(() => "")
  let errorBodyJson = null
  try {
    errorBodyJson = JSON.parse(errorBodyText)
  } catch {}
  const message = String(
    errorBodyJson?.message ||
      errorBodyJson?.msg ||
      errorBodyJson?.error?.message ||
      errorBodyText.slice(0, 300) ||
      `HTTP ${upstreamResponse.status}`,
  )
  return new UpstreamError(message, {
    status: upstreamResponse.status,
    code: String(errorBodyJson?.code || ""),
    body: errorBodyText.slice(0, 2000),
  })
}

export async function runTurn(opts) {
  const {
    authorization,
    userId,
    messages,
    tools = [],
    system = "",
    thinking = false,
    webSearch = false,
    sessionId = "",
    attachment,
    signal,
    fetchImpl = resolveFetch(),
    onDelta = () => {},
    onReasoning = () => {},
  } = opts

  const requestedBudget = Number(opts.budget)
  const fullDialogueLength = buildDialogue(messages, { budget: Number.POSITIVE_INFINITY }).length
  let budget = requestedBudget || Math.min(MAX_BUDGET, Math.max(DEFAULT_BUDGET, fullDialogueLength))
  let reminderUsed = false
  let emptyRetryCount = 0
  const maxRetry = 2

  for (let attempt = 0; ; attempt++) {
    const dialogue = buildDialogue(messages, { budget })
    const promptText = buildSystemPrompt({ system, tools }) + (reminderUsed ? `\n\n${TOOL_CALL_REMINDER}` : "")
    const { res: upstreamResponse } = await postChat({
      authorization,
      userId,
      dialogue,
      prompt: promptText,
      thinking,
      webSearch,
      sessionId,
      attachment,
      signal,
      fetchImpl,
    })

    const contentType = upstreamResponse.headers.get("content-type") || ""
    if (!upstreamResponse.ok || contentType.includes("application/json"))
      throw await errorFromResponse(upstreamResponse)
    if (!upstreamResponse.body) {
      const streamError = new Error("上游没有返回流（body 为空）")
      streamError.status = 502
      throw streamError
    }

    const holdsToolOutput = tools.length > 0
    const splitter = createMarkerSplitter({ enabled: holdsToolOutput })
    let accumulatedText = ""
    let reasoning = ""
    let error = ""
    let code = ""
    let model = ""
    let emitted = false
    let streamedText = ""
    let card = false
    let heldOutput = ""

    const flushHeldOutput = () => {
      if (!heldOutput) return
      streamedText += heldOutput
      onDelta(heldOutput)
      emitted = true
      heldOutput = ""
    }

    await readSse(upstreamResponse.body, (framePayload) => {
      const frame = parseFrame(framePayload)
      if (!frame || frame.skip) return
      if (frame.error) {
        error = frame.error
        code = frame.code || ""
      }
      if (frame.model) model = frame.model
      if (frame.card) card = true
      if (frame.reasoning && !error) {
        reasoning = appendDelta(reasoning, frame.reasoning)
        onReasoning(frame.reasoning)
      }
      if (frame.text) {
        accumulatedText = appendDelta(accumulatedText, frame.text)
        const deltaText = splitter.push(accumulatedText)
        if (deltaText) {
          if (!holdsToolOutput) {
            emitted = true
            streamedText += deltaText
            onDelta(deltaText)
          } else {
            heldOutput += deltaText
            if (heldOutput.length >= HELD_OUTPUT_LIMIT) flushHeldOutput()
          }
        }
      }
    }, { isFinishPayload: (framePayload) => parseFrame(framePayload).done === true })

    if (error && code === OVER_LIMIT_CODE && !emitted && !reasoning.trim() && attempt < maxRetry && budget > 2000) {
      budget = Math.max(2000, Math.floor(budget / 2))
      continue
    }

    const flushedTail = splitter.flush()
    if (flushedTail) heldOutput += flushedTail

    const fullResponseText = splitter.text
    const { calls, text, rejected } = extractToolCalls(fullResponseText, tools)
    const heldLooksBroken = BROKEN_MARKUP_PATTERN.test(heldOutput)
    const needsReminder =
      !error &&
      tools.length > 0 &&
      calls.length === 0 &&
      !reminderUsed &&
      !emitted &&
      !card &&
      !reasoning.trim() &&
      (heldOutput === "" || heldLooksBroken || !text.trim())

    if (needsReminder) {
      reminderUsed = true
      continue
    }

    if (!error && !emitted && !card && !reasoning.trim() && !text.trim() && calls.length === 0 && emptyRetryCount < 2) {
      emptyRetryCount++
      await sleepBeforeEmptyRetry(emptyRetryCount, signal)
      continue
    }

    if (holdsToolOutput) flushHeldOutput()

    return {
      text,
      reasoning,
      toolCalls: error ? [] : calls,
      model,
      error,
      code,
      card: card && !text.trim(),
      rejected,
      budget,
      promptText,
      dialogue,
      streamedText,
    }
  }
}
