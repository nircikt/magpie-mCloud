export const TOOL_CALL_REMINDER =
  "上一轮没有给出可执行的工具调用。请只输出 <tool_call>{\"name\":\"工具名\",\"arguments\":{}}</tool_call> 这一种标记。不要使用 DSML 或其他标签。"

export const MARKER_OPEN = "<tool_call>"
export const MARKER_CLOSE = "</tool_call>"
const WRAPPER_RE = /<\/?tool_calls\s*>/gi

export function renderToolManual(tools) {
  if (!Array.isArray(tools) || !tools.length) return ""
  const exampleTool = tools[0]?.function || tools[0] || {}
  const exampleName = exampleTool.name || "工具名"
  const exampleRequiredKeys = exampleTool.parameters?.required || []
  const exampleArguments = `{${exampleRequiredKeys.map((requiredKey) => `"${requiredKey}":"…"`).join(",")}}`
  const lines = tools.map((toolDefinition) => {
    const toolFunction = toolDefinition?.function || toolDefinition || {}
    const parameterSchemaJson = toolFunction.parameters
      ? JSON.stringify(toolFunction.parameters)
      : '{"type":"object","properties":{}}'
    return `- ${toolFunction.name}：${String(toolFunction.description || "（无描述）").replace(/\s+/g, " ")}\n  参数 schema：${parameterSchemaJson}`
  })
  return [
    "## 工具调用",
    "",
    "你可以调用下面这些工具来真正做事。**需要调用时**，直接输出（可连续多行、每行一个）：",
    `${MARKER_OPEN}{"name":"${exampleName}","arguments":${exampleArguments}}${MARKER_CLOSE}`,
    "",
    "可用的工具：",
    ...lines,
    "",
    "规则：",
    "1. `arguments` 必须是合法 JSON 对象，字段名严格按上面的 schema，必填项不能缺；",
    "2. 标记必须原样写出，不要放进代码块、不要转义、不要在标记前后加解释性的话；",
    "3. 一次可以调用多个工具（每行一个标记）；",
    "4. 不需要动手、只需要回答时，**不要**输出标记；",
    "5. 你会拿到形如 `【工具结果 id=… name=…】` 的回灌内容，据此继续；不要假装自己已经执行过。",
    "6. 只使用上面这一种标记。不要使用 DSML、invoke、parameter、arg_value 等标签。",
  ].join("\n")
}

export function createMarkerSplitter({ enabled = true } = {}) {
  let fullText = ""
  let emittedLength = 0
  let markerIndex = -1

  const isMarkerPrefix = (tailText) =>
    MARKER_OPEN.startsWith(tailText) ||
    "<tool_calls>".startsWith(tailText) ||
    "<｜".startsWith(tailText)

  return {
    push(accumulatedText) {
      fullText = String(accumulatedText ?? "")
      if (!enabled) {
        if (fullText.length <= emittedLength) return ""
        const deltaText = fullText.slice(emittedLength)
        emittedLength = fullText.length
        return deltaText
      }
      if (markerIndex < 0) {
        const openMarkerIndex = fullText.indexOf(MARKER_OPEN)
        const wrapperMarkerIndex = fullText.indexOf("<tool_calls>")
        if (openMarkerIndex >= 0 || wrapperMarkerIndex >= 0)
          markerIndex =
            openMarkerIndex >= 0 && (wrapperMarkerIndex < 0 || openMarkerIndex < wrapperMarkerIndex)
              ? openMarkerIndex
              : wrapperMarkerIndex
      }
      let safeEnd = markerIndex >= 0 ? markerIndex : fullText.length
      if (markerIndex < 0) {
        for (let prefixLength = 1; prefixLength <= Math.min(Math.max(MARKER_OPEN.length, "<tool_calls>".length) - 1, safeEnd); prefixLength++) {
          if (isMarkerPrefix(fullText.slice(safeEnd - prefixLength))) {
            safeEnd -= prefixLength
            break
          }
        }
      }
      if (safeEnd <= emittedLength) return ""
      const deltaText = fullText.slice(emittedLength, safeEnd)
      emittedLength = safeEnd
      return deltaText
    },
    flush() {
      const safeEnd = enabled && markerIndex >= 0 ? markerIndex : fullText.length
      if (safeEnd <= emittedLength) return ""
      const deltaText = fullText.slice(emittedLength, safeEnd)
      emittedLength = safeEnd
      return deltaText
    },
    get text() {
      return fullText
    },
  }
}

export function extractToolCalls(text, tools) {
  const sourceText = String(text ?? "")
  const trimmedSource = sourceText.trim()
  const wrapperOnlyMatch = trimmedSource.match(/^<tool_calls\s*>([\s\S]*?)<\/tool_calls\s*>$/)
  if (wrapperOnlyMatch && !trimmedSource.includes(MARKER_OPEN))
    return extractToolCalls(`${MARKER_OPEN}${wrapperOnlyMatch[1]}${MARKER_CLOSE}`, tools)
  const availableToolNames = new Set(
    (tools || []).map((toolDefinition) => (toolDefinition?.function || toolDefinition || {}).name).filter(Boolean),
  )
  if (!availableToolNames.size || !sourceText.includes(MARKER_OPEN.slice(0, -1)))
    return { calls: [], text: sourceText.replace(WRAPPER_RE, ""), rejected: [], afterMarkers: "" }

  const calls = []
  const rejected = []
  const consumedRanges = []
  const strippedText = sourceText.replace(WRAPPER_RE, "")
  const closeMarkerLength = MARKER_CLOSE.length
  const insideConsumedRange = (position) =>
    consumedRanges.some(([rangeStart, rangeEnd]) => position >= rangeStart && position < rangeEnd)

  const openPattern = new RegExp(MARKER_OPEN, "g")
  let openMatch
  while ((openMatch = openPattern.exec(strippedText))) {
    if (insideConsumedRange(openMatch.index)) continue
    const markerStart = openMatch.index + openMatch[0].length
    let searchIndex = markerStart
    let markerBody = ""
    let parsedCall = null
    let consumedEnd = -1
    let firstCloseEnd = -1
    let suppressRejection = false
    for (;;) {
      const markerEnd = strippedText.indexOf(MARKER_CLOSE, searchIndex)
      if (markerEnd < 0) break
      markerBody = strippedText.slice(markerStart, markerEnd).trim()
      try {
        parsedCall = JSON.parse(markerBody)
      } catch {
        const innerJson = markerBody.match(/\{[\s\S]*\}/)
        if (innerJson) {
          try {
            parsedCall = JSON.parse(innerJson[0])
          } catch {}
        }
      }
      if (parsedCall && typeof parsedCall === "object") {
        consumedEnd = markerEnd + closeMarkerLength
        break
      }
      const nextOpenIndex = strippedText.indexOf(MARKER_OPEN, markerStart)
      if (nextOpenIndex >= 0 && nextOpenIndex < markerEnd) {
        if (firstCloseEnd < 0) {
          const pairedCloseIndex = strippedText.indexOf(MARKER_CLOSE, markerStart)
          if (pairedCloseIndex >= 0 && pairedCloseIndex < nextOpenIndex)
            firstCloseEnd = pairedCloseIndex + closeMarkerLength
        }
        suppressRejection = true
        break
      }
      if (firstCloseEnd < 0) firstCloseEnd = markerEnd + closeMarkerLength
      searchIndex = markerEnd + 1
    }
    if (consumedEnd < 0) consumedEnd = firstCloseEnd
    if (consumedEnd >= 0) consumedRanges.push([openMatch.index, consumedEnd])
    if (!parsedCall || typeof parsedCall !== "object") {
      if (!suppressRejection)
        rejected.push(markerBody.slice(0, 120) || strippedText.slice(openMatch.index, openMatch.index + 120))
      continue
    }
    const toolName = String(parsedCall.name || parsedCall.tool || parsedCall.function?.name || "")
    const argumentValue =
      parsedCall.arguments ?? parsedCall.args ?? parsedCall.parameters ?? parsedCall.function?.arguments ?? {}
    if (!availableToolNames.has(toolName)) {
      rejected.push(`${toolName || "(无名)"} 不在客户端声明的工具里`)
      continue
    }
    const argumentsJson = typeof argumentValue === "string" ? argumentValue : JSON.stringify(argumentValue)
    const argumentError = validateArguments(argumentsJson, tools, toolName)
    if (argumentError) {
      rejected.push(`${toolName}：${argumentError}`)
      continue
    }
    calls.push({
      id: `call_${calls.length + 1}_${Math.random().toString(36).slice(2, 8)}`,
      name: toolName,
      arguments: argumentsJson,
    })
  }

  const sortedRanges = consumedRanges.slice().sort((leftRange, rightRange) => leftRange[0] - rightRange[0])
  let remainingText = ""
  let cursor = 0
  for (const [rangeStart, rangeEnd] of sortedRanges) {
    if (rangeStart > cursor) remainingText += strippedText.slice(cursor, rangeStart)
    cursor = Math.max(cursor, rangeEnd)
  }
  const afterMarkers = strippedText.slice(cursor)
  remainingText += afterMarkers
  remainingText = remainingText.replace(/\n{3,}/g, "\n\n").trim()

  return { calls, text: remainingText, rejected, afterMarkers }
}

export function validateArguments(argsJson, tools, name) {
  let argumentObject
  try {
    argumentObject = typeof argsJson === "string" ? JSON.parse(argsJson) : argsJson
  } catch {
    return "参数不是合法 JSON 对象"
  }
  if (!argumentObject || typeof argumentObject !== "object" || Array.isArray(argumentObject))
    return "参数必须是 JSON 对象"

  const toolDefinition = (tools || []).find(
    (toolEntry) => (toolEntry?.function || toolEntry || {}).name === name,
  )
  const parameterSchema = (toolDefinition?.function || toolDefinition || {}).parameters
  if (!parameterSchema || typeof parameterSchema !== "object") return ""

  for (const requiredKey of parameterSchema.required || []) {
    if (argumentObject[requiredKey] === undefined) return `缺少必填参数 ${requiredKey}`
  }
  for (const [propertyKey, propertySchema] of Object.entries(parameterSchema.properties || {})) {
    if (argumentObject[propertyKey] === undefined || !propertySchema) continue
    if (!propertySchema.type) {
      if (Array.isArray(propertySchema.enum) && !propertySchema.enum.includes(argumentObject[propertyKey]))
        return `参数 ${propertyKey} 只能是 ${propertySchema.enum.join(" / ")} 之一`
      continue
    }
    const declaredTypes = Array.isArray(propertySchema.type)
      ? propertySchema.type.map((typeEntry) => String(typeEntry))
      : [String(propertySchema.type)]
    const actualType = Array.isArray(argumentObject[propertyKey])
      ? "array"
      : argumentObject[propertyKey] === null
        ? "null"
        : typeof argumentObject[propertyKey]
    const typeMatches =
      declaredTypes.includes(actualType) ||
      (declaredTypes.includes("number") && actualType === "number") ||
      (declaredTypes.includes("integer") && actualType === "number" && Number.isInteger(argumentObject[propertyKey]))
    if (!typeMatches) return `参数 ${propertyKey} 应为 ${declaredTypes.join(" 或 ")}，实际是 ${actualType}`
    if (Array.isArray(propertySchema.enum) && !propertySchema.enum.includes(argumentObject[propertyKey]))
      return `参数 ${propertyKey} 只能是 ${propertySchema.enum.join(" / ")} 之一`
  }
  return ""
}