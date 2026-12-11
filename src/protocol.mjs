import { positiveMs, UpstreamError } from "./api.mjs"

export const OVER_LIMIT_CODE = "10030301"
export const AUTH_CODE = "01000002"
export const MODEL_UNAVAILABLE_CODE = "01000001"

export function parseFrame(payload) {
  const framePayload = String(payload ?? "").trim()
  if (!framePayload) return { skip: true }
  if (framePayload === "[DONE]") return { done: true }
  if (!framePayload.startsWith("{")) return { text: framePayload }

  let frameObject
  try {
    frameObject = JSON.parse(framePayload)
  } catch {
    return { skip: true }
  }
  if (frameObject && frameObject.success === false) {
    return {
      error: String(frameObject.message || frameObject.msg || frameObject.code || "上游返回失败"),
      code: String(frameObject.code || ""),
    }
  }

  const frameData = frameObject?.data
  if (!frameData) return { skip: true }
  const flowResult = frameData.flowResult || {}

  const reasoning = typeof flowResult.reasoningContent === "string" ? flowResult.reasoningContent : ""
  let text = typeof flowResult.outContent === "string" ? flowResult.outContent : ""
  if (!text && typeof frameData.content === "string") text = frameData.content
  if (!text && typeof frameData.text === "string") text = frameData.text

  const copy = leadCopyText(frameData.leadCopy)
  const finished =
    flowResult.finishReason === "stop" || frameData.finishReason === "stop" || !!frameData.isTypeWriteEnd

  const card =
    !String(text).trim() &&
    !String(reasoning).trim() &&
    (/^(036|021)$/.test(String(frameData.outputCommand?.command ?? "")) ||
      /推荐以下功能|为您推荐|为你推荐|功能推荐/.test(copy))

  return {
    text,
    reasoning,
    done: finished,
    card,
    copy,
    model: typeof flowResult.modelType === "string" ? flowResult.modelType : "",
    error: meaningfulErrorMessage(flowResult.errorMessage),
    sessionId: frameData.sessionId,
    dialogueId: frameData.dialogueId,
  }
}

function leadCopyText(leadCopyValue) {
  if (!leadCopyValue) return ""
  if (typeof leadCopyValue === "string") return leadCopyValue
  if (typeof leadCopyValue !== "object") return ""
  const copyText = leadCopyValue.promptCopy || leadCopyValue.titleCopy || leadCopyValue.content || ""
  return typeof copyText === "string" ? copyText.trim() : ""
}

function meaningfulErrorMessage(errorText) {
  const trimmedText = typeof errorText === "string" ? errorText.trim() : ""
  if (!trimmedText) return ""
  return /失败|错误|异常|超时|拒绝|无效|不足|用完|耗尽|额度|权益|余额|频繁|限流|超出|限制|人数较多|繁忙|排队|稍后再试|不支持|无法处理|开小差|error|fail|timeout|denied|invalid|quota|limit|rate|busy|queue|overload/i.test(trimmedText) ? trimmedText : ""
}

export function appendDelta(previousText, deltaChunk) {
  const deltaText = typeof deltaChunk === "string" ? deltaChunk : ""
  if (!deltaText) return previousText
  return `${previousText || ""}${deltaText}`
}

export function bodyIdleMs() {
  return positiveMs(process.env.MCLOUD_BODY_IDLE_MS, 60_000)
}

export function frameRenewsIdle(framePayload) {
  const parsedFrame = parseFrame(framePayload)
  if (parsedFrame.skip || parsedFrame.done) return false
  return Boolean(
    String(parsedFrame.text || "").trim() ||
      String(parsedFrame.reasoning || "").trim() ||
      parsedFrame.error ||
      parsedFrame.card ||
      parsedFrame.copy ||
      parsedFrame.model ||
      parsedFrame.sessionId ||
      parsedFrame.dialogueId,
  )
}

export async function readSse(body, onPayload, { idleMs = bodyIdleMs(), isFinishPayload = () => false, renewsIdle = () => true } = {}) {
  if (!body) return { finished: false }
  const reader = body.getReader()
  const textDecoder = new TextDecoder()
  let lineBuffer = ""
  let pendingCarriageReturn = false
  let finished = false
  let pendingDataLines = []
  let idleDeadline = Date.now() + idleMs
  const idleError = () =>
    new UpstreamError(`上游正文空闲超过 ${idleMs} 毫秒：没有新的 data 帧`, { status: 504, code: "upstream_timeout" })
  const flushEvent = () => {
    if (!pendingDataLines.length) return
    const framePayload = pendingDataLines.join("\n")
    pendingDataLines = []
    onPayload(framePayload)
    if (renewsIdle(framePayload)) idleDeadline = Date.now() + idleMs
    if (isFinishPayload(framePayload)) finished = true
  }
  const handleLine = (line) => {
    const trimmedLine = line.trim()
    if (!trimmedLine) {
      flushEvent()
      return
    }
    if (!trimmedLine.startsWith("data:")) return
    pendingDataLines.push(trimmedLine.slice(5).trim())
  }
  for (;;) {
    const remainingTime = idleDeadline - Date.now()
    if (remainingTime <= 0) {
      reader.cancel().catch(() => {})
      throw idleError()
    }
    let idleTimer
    const idlePromise = new Promise((unusedResolve, reject) => {
      idleTimer = setTimeout(() => reject(idleError()), remainingTime)
    })
    let readResult
    try {
      readResult = await Promise.race([reader.read(), idlePromise])
    } catch (caughtError) {
      reader.cancel().catch(() => {})
      throw caughtError
    } finally {
      clearTimeout(idleTimer)
    }
    const { done, value } = readResult
    if (done) break
    lineBuffer += textDecoder.decode(value, { stream: true })
    if (pendingCarriageReturn && lineBuffer.startsWith("\n")) lineBuffer = lineBuffer.slice(1)
    pendingCarriageReturn = lineBuffer.endsWith("\r")
    const lines = lineBuffer.split(/\r\n|\r|\n/)
    lineBuffer = lines.pop() ?? ""
    if (lineBuffer.trimStart().startsWith("data:")) idleDeadline = Date.now() + idleMs
    for (const line of lines) {
      try {
        handleLine(line)
      } catch (handlerError) {
        reader.cancel().catch(() => {})
        throw handlerError
      }
      if (finished) break
    }
    if (finished) break
  }
  if (!finished) {
    try {
      if (lineBuffer.trim()) handleLine(lineBuffer)
      flushEvent()
    } catch (tailError) {
      reader.cancel().catch(() => {})
      throw tailError
    }
  }
  if (finished) reader.cancel().catch(() => {})
  return { finished }
}
