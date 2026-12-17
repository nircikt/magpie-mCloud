import { UpstreamError, postChat, resolveFetch } from "./api.mjs"
import { DEFAULT_BUDGET, MAX_BUDGET, MESSAGE_SEPARATOR, buildDialogue, buildSystemPrompt, contentToText, surrogateSafeHeadEnd, truncateOversizedMessage } from "./prompt.mjs"
import { AUTH_CODE, OVER_LIMIT_CODE, appendDelta, frameRenewsIdle, parseFrame, readSse } from "./protocol.mjs"
import { prefixSummary } from "./summary.mjs"
import { DEFAULT_TOOL_MANUAL_CHARS, TOOL_CALL_REMINDER, createMarkerSplitter, extractToolCalls } from "./tools.mjs"

const EMPTY_RETRY_DELAYS_MS = [600, 1500]
const HIGHEST_SUMMARY_HEADER = 2000
const SUMMARY_HEADER_OVERHEAD = 120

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
const TOOL_CALL_CARD_RETRY_REMINDER =
  "上一轮没有给出可执行动作。若任务需要本机文件、当前状态或任何工具，直接输出工具调用标记；若只是闲聊，直接回答。"

function isCjkCodeUnit(codeUnit) {
  return (codeUnit >= 0x3400 && codeUnit <= 0x9fff) || (codeUnit >= 0xf900 && codeUnit <= 0xfaff)
}

export function estimateTokens(text) {
  const sourceText = String(text || "")
  if (!sourceText.length) return 0
  let cjkCount = 0
  for (let characterIndex = 0; characterIndex < sourceText.length; characterIndex++) {
    if (isCjkCodeUnit(sourceText.charCodeAt(characterIndex))) cjkCount++
  }
  return Math.max(1, Math.round(cjkCount + (sourceText.length - cjkCount) / 4))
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
    retryAfter: upstreamResponse.headers?.get?.("retry-after") || "",
  })
}

export async function runTurn(opts) {
  const {
    authorization,
    userId,
    messages,
    tools = [],
    system = "",
    systemParts = [],
    thinking = false,
    webSearch = false,
    sessionId = "",
    attachment,
    signal,
    fetchImpl = resolveFetch(),
    onDelta = () => {},
    onReasoning = () => {},
    onModel = () => {},
  } = opts

  const requestedBudget = Number(opts.budget)
  const lastUserMessage = (Array.isArray(messages) ? messages : []).findLast((messageRecord) => messageRecord?.role === "user")
  const currentTaskText = lastUserMessage ? contentToText(lastUserMessage.content) : ""
  const lastNonSystemMessage = (Array.isArray(messages) ? messages : []).findLast((messageRecord) => messageRecord?.role && messageRecord.role !== "system" && messageRecord.role !== "developer")
  const taskIsLast = lastNonSystemMessage?.role === "user"
  const fullDialogue = buildDialogue(messages, { budget: Number.POSITIVE_INFINITY })
  let budget = requestedBudget || Math.min(MAX_BUDGET, Math.max(DEFAULT_BUDGET, fullDialogue.length))
  let toolManualChars = DEFAULT_TOOL_MANUAL_CHARS
  let agentManualChars = Number(opts.agentManualChars) || 12000
  let reminderUsed = false
  let cardRetryUsed = false
  let emptyRetryCount = 0
  let overLimitRetryCount = 0
  const maxRetry = 2
  let droppedChars = 0
  let summarySkipped = false
  let carriedSummary = ""
  let billedPromptTokens = 0
  let billedCompletionTokens = 0

  for (;;) {
    let headerReserve = 0
    let trimmedBudget = budget
    let dialogue = buildDialogue(messages, { budget: trimmedBudget })
    droppedChars = Math.max(0, fullDialogue.length - dialogue.length)
    let headerText = ""
    if (droppedChars > 0) {
      headerReserve = Math.min(HIGHEST_SUMMARY_HEADER, Math.floor(budget / 3))
      trimmedBudget = budget - headerReserve
      dialogue = buildDialogue(messages, { budget: trimmedBudget })
      if (!taskIsLast && currentTaskText) {
        const tailLabel = MESSAGE_SEPARATOR + "【当前任务，继续执行】\n"
        const tailRoom = Math.min(4000 + tailLabel.length, Math.floor(budget * 0.4))
        const taskTail = tailLabel + truncateOversizedMessage(currentTaskText, Math.max(0, tailRoom - tailLabel.length))
        const suffixRoom = Math.max(0, trimmedBudget - taskTail.length)
        dialogue = buildDialogue(messages, { budget: suffixRoom }) + taskTail
      }
      droppedChars = Math.max(0, fullDialogue.length - dialogue.length)
      const prefixIsCleanCut = fullDialogue.endsWith(dialogue)
      const prefixText = prefixIsCleanCut ? fullDialogue.slice(0, droppedChars) : ""
      let summary = ""
      if (prefixText && !summarySkipped) {
        try {
          summary = await prefixSummary({ authorization, userId, prefixText, budget: trimmedBudget, signal, fetchImpl })
          if (summary) carriedSummary = summary
        } catch (summaryError) {
          if (summaryError?.name === "AbortError" || signal?.aborted) throw summaryError
          summary = carriedSummary
        }
      } else if (prefixText && summarySkipped) {
        summary = carriedSummary
      }
      const summaryRoom = Math.max(0, headerReserve - SUMMARY_HEADER_OVERHEAD)
      const truncatedSummarySuffix = "…（摘要已截断）"
      const summaryBody =
        summary.length > summaryRoom
          ? summary.slice(0, surrogateSafeHeadEnd(summary, Math.max(0, summaryRoom - truncatedSummarySuffix.length))) + truncatedSummarySuffix
          : summary
      headerText = summary
        ? `【前文摘要：更早对话历史的压缩要点，视为已知背景】\n${summaryBody}\n\n`
        : prefixIsCleanCut
          ? `【前文省略提示：更早的约 ${droppedChars} 字符历史超出单轮长度上限，未随本轮发送。你看不到它们；被问到时如实说明前文缺失，不要编造其中内容。】\n\n`
          : `【长度省略提示：约 ${droppedChars} 字符内容（可能含工具结果）超出单轮长度上限，未随本轮发送。你看不到它们；被问到时如实说明缺失，不要编造其中内容。】\n\n`
      dialogue = headerText + dialogue
    }
    const trimmedLength = dialogue.length - headerText.length
    const dialogueShrank = trimmedLength < fullDialogue.length
    const budgetBinds = trimmedLength <= trimmedBudget
    const promptText = buildSystemPrompt({
      system: [
        ...(Array.isArray(systemParts) ? systemParts : []).map((systemPart) => String(systemPart).slice(0, agentManualChars)),
        system,
      ].filter(Boolean).join("\n\n"),
      tools,
      currentTask: dialogueShrank || cardRetryUsed || reminderUsed ? currentTaskText : "",
      maxToolManualChars: toolManualChars,
    }) +
      (reminderUsed ? `\n\n${TOOL_CALL_REMINDER}` : "") +
      (cardRetryUsed ? `\n\n${TOOL_CALL_CARD_RETRY_REMINDER}` : "")
    const { res: upstreamResponse, detachHeadAbort } = await postChat({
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
    billedPromptTokens += estimateTokens(promptText) + estimateTokens(dialogue)

    const contentType = upstreamResponse.headers.get("content-type") || ""
    if (!upstreamResponse.ok || contentType.includes("application/json")) {
      detachHeadAbort()
      throw await errorFromResponse(upstreamResponse)
    }
    if (!upstreamResponse.body) {
      detachHeadAbort()
      const streamError = new Error("上游没有返回流（body 为空）")
      streamError.status = 502
      throw streamError
    }

    const holdsDeclaredTools = tools.length > 0
    const holdsToolOutput = tools.length > 0 || opts.holdOutput === true
    const splitter = createMarkerSplitter({ enabled: true })
    let accumulatedText = ""
    let reasoning = ""
    let error = ""
    let code = ""
    let status = 0
    let model = ""
    let returnedSessionId = ""
    let emitted = false
    let streamedText = ""
    let card = false
    let heldOutput = ""
    let lastFramePayload = null
    let lastFrame = { skip: true }
    const frameOf = (framePayload) => {
      if (framePayload !== lastFramePayload) {
        lastFramePayload = framePayload
        lastFrame = parseFrame(framePayload)
      }
      return lastFrame
    }

    const flushHeldOutput = () => {
      if (!heldOutput) return
      streamedText += heldOutput
      onDelta(heldOutput)
      emitted = true
      heldOutput = ""
    }

    const readOutcome = await readSse(upstreamResponse.body, (framePayload) => {
      const frame = frameOf(framePayload)
      if (!frame || frame.skip) return
      if (frame.error) {
        error = frame.error
        code = frame.code || ""
        status = code === AUTH_CODE ? 401 : 0
      }
      if (frame.model && frame.model !== model) {
        model = frame.model
        onModel(model)
      }
      if (frame.sessionId) returnedSessionId = frame.sessionId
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
    }, {
      isFinishPayload: (framePayload) => {
        const finishFrame = frameOf(framePayload)
        return finishFrame.done === true || !!finishFrame.error
      },
      renewsIdle: (framePayload) => frameRenewsIdle(framePayload),
    }).finally(detachHeadAbort)
    billedCompletionTokens += estimateTokens(accumulatedText) + estimateTokens(reasoning)

    if (error && code === OVER_LIMIT_CODE && !emitted && !reasoning.trim() && overLimitRetryCount < maxRetry && budget > 2000) {
      if (budgetBinds || dialogueShrank) {
        overLimitRetryCount++
        budget = Math.max(2000, Math.floor(budget / 2))
        toolManualChars = Math.max(200, Math.floor(toolManualChars / 4))
        agentManualChars = Math.max(200, Math.floor(agentManualChars / 4))
        summarySkipped = true
        continue
      }
    }

    const flushedTail = splitter.flush()
    if (flushedTail) heldOutput += flushedTail

    const fullResponseText = splitter.text
    let { calls, text, rejected, afterMarkers, rawText } = extractToolCalls(fullResponseText, tools)
    const agentMarkers = opts.agentMode === true ? fullResponseText : ""
    if (!tools.length && !opts.agentMode && (calls.length || rejected.length)) {
      text = `${text}${text ? "\n\n" : ""}（模型输出了工具调用标记，但本次请求没有声明工具，调用没有执行。）`
      calls = []
      rejected = []
    }
    if (rejected.length && calls.length) {
      text = `${text}${text ? "\n\n" : ""}（另有 ${rejected.length} 个工具调用没有执行：${rejected.join("；")}）`
    }
    const heldLooksBroken = BROKEN_MARKUP_PATTERN.test(heldOutput)
    const needsReminder =
      !error &&
      holdsDeclaredTools &&
      calls.length === 0 &&
      rejected.length === 0 &&
      !reminderUsed &&
      !emitted &&
      !reasoning.trim() &&
      (heldOutput === "" || heldLooksBroken || !text.trim())

    const needsCardRetry =
      !error &&
      card &&
      holdsDeclaredTools &&
      calls.length === 0 &&
      !cardRetryUsed &&
      !reminderUsed &&
      !emitted &&
      !reasoning.trim()

    if (needsReminder) {
      reminderUsed = true
      continue
    }

    if (needsCardRetry) {
      cardRetryUsed = true
      continue
    }

    if (!error && !emitted && !card && !reasoning.trim() && !text.trim() && calls.length === 0 && rejected.length === 0 && emptyRetryCount < 2 && !opts.agentMode) {
      emptyRetryCount++
      await sleepBeforeEmptyRetry(emptyRetryCount, signal)
      continue
    }

    if (holdsToolOutput) flushHeldOutput()

    let truncatedNotice = ""
    const truncated = !readOutcome.finished && !error && Boolean(accumulatedText.trim() || reasoning.trim())
    if (truncated) {
      code = "upstream_truncated"
      truncatedNotice = "\n\n（上游提前断开：这轮回答没有收尾，可能不完整。再发一次即可。）"
      if (!opts.agentMode) onDelta(truncatedNotice)
      streamedText += truncatedNotice
    }

    return {
      text: `${text}${truncatedNotice}`,
      reasoning,
      toolCalls: error ? [] : calls,
      model,
      error,
      code,
      status,
      card: card && !text.trim(),
      rejected,
      budget,
      promptText,
      dialogue,
      streamedText,
      agentMarkers,
      rawText: rawText,
      sessionId: returnedSessionId,
      droppedChars,
      afterMarkers,
      billedPromptTokens,
      billedCompletionTokens,
    }
  }
}
