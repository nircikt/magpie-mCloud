export const TOOL_CALL_REMINDER =
  "上一轮没有给出可执行的工具调用。请只输出 <tool_call>{\"name\":\"工具名\",\"arguments\":{}}</tool_call> 这一种标记。不要使用 DSML 或其他标签。"

export const MARKER_OPEN = "<tool_call>"
export const MARKER_CLOSE = "</tool_call>"
function exampleValueForSchema(propertySchema) {
  if (Array.isArray(propertySchema?.enum) && propertySchema.enum.length) return propertySchema.enum[0]
  const declaredType = propertySchema?.type
  if (declaredType === "integer" || declaredType === "number") return 0
  if (declaredType === "boolean") return false
  if (declaredType === "array") return []
  if (declaredType === "object") return {}
  if (declaredType === "null") return null
  if (Array.isArray(declaredType)) {
    const firstConcrete = declaredType.find((entry) => entry !== "null")
    if (firstConcrete) return exampleValueForSchema({ type: firstConcrete })
  }
  return "…"
}

export const DEFAULT_TOOL_MANUAL_CHARS = 6000
const HIGHEST_TOOL_DESCRIPTION_CHARS = 120
const COMPACT_SCHEMA_DEPTH = 2
const MAX_TOOL_NAMES = 60
const PRIORITY_TOOL_NAMES = ["generate_image", "generate_video", "generation_result", "analyze_image"]
const CORE_TOOL_NAMES = ["read", "write", "edit", "glob", "grep", "pwsh", "powershell", "list"]
const ARGUMENT_ALIAS_GROUPS = [
  ["path", "file_path", "filePath", "target_file", "filename", "abs_path", "file"],
  ["url", "href"],
  ["command", "cmd", "script"],
  ["old_text", "oldText", "old", "find", "search"],
  ["new_text", "newText", "new", "replace", "replacement"],
  ["content", "text", "value"],
  ["query", "q", "search_query"],
]

function toolFunctionOf(toolDefinition) {
  return toolDefinition?.function || toolDefinition || {}
}

function matchesToolName(toolName, targetName) {
  return toolName === targetName || toolName.endsWith("__" + targetName) || toolName.endsWith("." + targetName)
}

function schemaPropertiesOf(toolDefinition) {
  const schema = toolFunctionOf(toolDefinition).parameters
  return schema && typeof schema === "object" && schema.properties && typeof schema.properties === "object" ? schema.properties : null
}

export function normalizeClientTools(tools, { maxTools = MAX_TOOL_NAMES, descriptionCap = HIGHEST_TOOL_DESCRIPTION_CHARS } = {}) {
  const seenNames = new Set()
  const normalizedTools = []
  for (const toolDefinition of Array.isArray(tools) ? tools : []) {
    const toolFunction = toolFunctionOf(toolDefinition)
    const toolName = String(toolFunction.name ?? "").trim()
    if (!toolName || seenNames.has(toolName)) continue
    seenNames.add(toolName)
    const parameterProperties = schemaPropertiesOf(toolDefinition)
    const requiredProperties = Array.isArray(toolFunction.parameters?.required) ? toolFunction.parameters.required : []
    normalizedTools.push({
      name: toolName,
      description: String(toolFunction.description ?? "").replace(/\s+/g, " ").slice(0, descriptionCap),
      properties: parameterProperties ? Object.keys(parameterProperties) : [],
      required: requiredProperties.map(String),
    })
  }
  const isPriority = (toolName) => PRIORITY_TOOL_NAMES.some((targetName) => matchesToolName(toolName, targetName))
  const isCore = (toolName) => CORE_TOOL_NAMES.some((targetName) => matchesToolName(toolName, targetName))
  const priorityTools = normalizedTools.filter((entry) => isPriority(entry.name))
  const coreTools = normalizedTools.filter((entry) => !isPriority(entry.name) && isCore(entry.name))
  const otherTools = normalizedTools.filter((entry) => !isPriority(entry.name) && !isCore(entry.name))
  return [...priorityTools, ...coreTools, ...otherTools].slice(0, maxTools)
}

export function remapToolArguments(argumentsObject, toolDefinition) {
  if (!argumentsObject || typeof argumentsObject !== "object" || Array.isArray(argumentsObject)) return argumentsObject
  const parameterProperties = schemaPropertiesOf(toolDefinition)
  if (!parameterProperties) return argumentsObject
  const remappedArguments = {}
  for (const [argumentName, argumentValue] of Object.entries(argumentsObject)) {
    if (argumentName in parameterProperties) {
      remappedArguments[argumentName] = argumentValue
      continue
    }
    const aliasGroup = ARGUMENT_ALIAS_GROUPS.find((groupNames) => groupNames.includes(argumentName))
    const targetName = aliasGroup?.find((groupName) => groupName in parameterProperties)
    if (targetName && !(targetName in remappedArguments)) remappedArguments[targetName] = argumentValue
    else remappedArguments[argumentName] = argumentValue
  }
  for (const [propertyName, propertySchema] of Object.entries(parameterProperties)) {
    if (propertySchema?.type !== "array" || !Array.isArray(remappedArguments[propertyName])) continue
    const itemSchema = propertySchema.items
    if (!itemSchema?.properties || typeof itemSchema.properties !== "object") continue
    remappedArguments[propertyName] = remappedArguments[propertyName].map((itemValue) =>
      remapToolArguments(itemValue, { function: { parameters: itemSchema } }),
    )
  }
  return remappedArguments
}

function compactSchemaValue(schemaValue, depth = 0) {
  if (!schemaValue || typeof schemaValue !== "object") return schemaValue
  if (Array.isArray(schemaValue)) return schemaValue.map((entry) => compactSchemaValue(entry, depth + 1))
  const compacted = {}
  if (schemaValue.type !== undefined) compacted.type = schemaValue.type
  if (Array.isArray(schemaValue.enum)) compacted.enum = schemaValue.enum
  if (depth >= COMPACT_SCHEMA_DEPTH) return compacted
  if (schemaValue.items) compacted.items = compactSchemaValue(schemaValue.items, depth + 1)
  if (schemaValue.properties && typeof schemaValue.properties === "object") {
    compacted.properties = {}
    for (const [propertyKey, propertySchema] of Object.entries(schemaValue.properties)) {
      compacted.properties[propertyKey] = compactSchemaValue(propertySchema, depth + 1)
    }
  }
  if (Array.isArray(schemaValue.required)) compacted.required = schemaValue.required
  return compacted
}

function manualBudgetOf(maxChars) {
  const numericMaxChars = Number(maxChars)
  return Number.isFinite(numericMaxChars) && numericMaxChars > 0 ? Math.floor(numericMaxChars) : DEFAULT_TOOL_MANUAL_CHARS
}

export function renderToolManual(tools, { maxChars = DEFAULT_TOOL_MANUAL_CHARS } = {}) {
  if (!Array.isArray(tools) || !tools.length) return ""
  const toolDefinitions = tools.map((toolDefinition) => toolDefinition?.function || toolDefinition || {})
  const firstTool = toolDefinitions[0]
  const allToolNames = toolDefinitions.map((toolFunction) => toolFunction.name).filter(Boolean)
  const exampleRequiredKeys = firstTool?.parameters?.required || []
  const exampleArgumentEntries = exampleRequiredKeys.map(
    (requiredKey) => `"${requiredKey}":${JSON.stringify(exampleValueForSchema(firstTool?.parameters?.properties?.[requiredKey]))}`,
  )
  const exampleArguments = `{${exampleArgumentEntries.join(",")}}`
  const headerText = [
    "## 工具调用",
    "",
    "只有回答不需要工具。需要查询、读取、写入、打开、搜索、生成或任何外部动作时，输出工具调用标记。",
    "标记格式固定为：",
    `${MARKER_OPEN}{"name":"${firstTool?.name || "工具名"}","arguments":${exampleArguments}}${MARKER_CLOSE}`,
    `可用工具：${allToolNames.join("、")}`,
  ].join("\n")
  const rulesText = [
    "",
    "规则：",
    "1. `arguments` 必须是合法 JSON 对象，字段名严格按对应工具的 schema，必填项不能缺；",
    "2. 标记必须原样写出，不要放进代码块、不要转义、不要在标记前后加解释性的话；",
    "3. 一次可以调用多个工具（每行一个标记）；",
    "4. 不需要动手、只需要回答时，**不要**输出标记；",
    "5. 你会拿到形如 `【工具结果 id=… name=…】` 的回灌内容，据此继续；不要假装自己已经执行过。",
    "6. 只使用上面这一种标记。不要使用 DSML、invoke、parameter、arg_value 等标签。",
    "7. 工具参数写在 `arguments` 字段内。不要在标记外写 JSON。",
  ].join("\n")
  const manualBudget = manualBudgetOf(maxChars)
  const reservedText = headerText + rulesText
  let remainingChars = Math.max(0, manualBudget - reservedText.length - 200)
  const toolLines = []
  const omittedNames = []
  const schemaHeader = "参数 schema："
  for (const [toolIndex, toolFunction] of toolDefinitions.entries()) {
    const rawDescription = String(toolFunction.description || "（无描述）").replace(/\s+/g, " ")
    const description =
      rawDescription.length > HIGHEST_TOOL_DESCRIPTION_CHARS
        ? `${rawDescription.slice(0, HIGHEST_TOOL_DESCRIPTION_CHARS)}…`
        : rawDescription
    const compactedParameters = toolFunction.parameters
      ? compactSchemaValue(toolFunction.parameters)
      : { type: "object", properties: {} }
    const nameAndDescription = `- ${toolFunction.name}：${description}`
    const fullSchemaText = `  ${schemaHeader}${JSON.stringify(compactedParameters)}`
    const nameOnlyText = `- ${toolFunction.name}：${description}（参数 schema 过长，本轮只给名字）`
    const shortNameOnlyText = `- ${toolFunction.name}（参数 schema 过长，本轮只给名字）`
    if (nameAndDescription.length + fullSchemaText.length + 1 <= remainingChars) {
      toolLines.push(nameAndDescription, fullSchemaText)
      remainingChars -= nameAndDescription.length + fullSchemaText.length + 2
      continue
    }
    if (toolIndex === 0 && nameOnlyText.length <= remainingChars) {
      toolLines.push(nameOnlyText)
      remainingChars -= nameOnlyText.length + 1
      continue
    }
    if (toolIndex === 0 && shortNameOnlyText.length <= remainingChars) {
      toolLines.push(shortNameOnlyText)
      remainingChars -= shortNameOnlyText.length + 1
      continue
    }
    if (nameAndDescription.length <= remainingChars && toolIndex > 0) {
      toolLines.push(nameAndDescription)
      remainingChars -= nameAndDescription.length + 1
    } else {
      omittedNames.push(toolFunction.name)
    }
  }
  let omittedText = omittedNames.length
    ? [`- 本轮只给名字（参数 schema 已省略）：${omittedNames.slice(0, 20).join("、")}${omittedNames.length > 20 ? ` 等 ${omittedNames.length} 个` : ""}`]
    : []
  const lines = [...toolLines, ...omittedText]
  let renderedManual = headerText + "\n" + lines.join("\n") + rulesText
  if (renderedManual.length > manualBudget) {
    const suffix = "…（工具清单已截断）"
    const allowed = Math.max(0, manualBudget - suffix.length)
    const truncatedLines = []
    let usedChars = headerText.length + 1
    for (const line of lines) {
      if (usedChars + line.length + 1 > allowed) break
      truncatedLines.push(line)
      usedChars += line.length + 1
    }
    renderedManual = headerText + "\n" + truncatedLines.join("\n") + (truncatedLines.length < lines.length ? suffix : "") + rulesText
  }
  return renderedManual
}

function surrogateSafeBoundaryEnd(sourceText, boundary, floor = 0) {
  let bounded = Math.max(floor, Math.min(boundary, sourceText.length))
  while (bounded > floor) {
    const previousCode = sourceText.charCodeAt(bounded - 1)
    if (previousCode >= 0xd800 && previousCode <= 0xdbff) {
      bounded--
    } else if (previousCode >= 0xdc00 && previousCode <= 0xdfff) {
      const twoBefore = bounded >= 2 ? sourceText.charCodeAt(bounded - 2) : 0
      if (!(twoBefore >= 0xd800 && twoBefore <= 0xdbff)) bounded--
      else break
    } else {
      break
    }
  }
  return bounded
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
        const dsmlMarkerIndex = fullText.indexOf("<｜｜DSML｜｜")
        const candidates = [openMarkerIndex, wrapperMarkerIndex, dsmlMarkerIndex].filter((index) => index >= 0)
        if (candidates.length) markerIndex = Math.min(...candidates)
      }
      let safeEnd = markerIndex >= 0 ? markerIndex : fullText.length
      if (markerIndex < 0) {
        for (let prefixLength = 1; prefixLength <= Math.min(Math.max(MARKER_OPEN.length, "<tool_calls>".length, "<｜｜DSML｜｜".length) - 1, safeEnd); prefixLength++) {
          if (isMarkerPrefix(fullText.slice(safeEnd - prefixLength))) {
            safeEnd -= prefixLength
            break
          }
        }
      }
      safeEnd = surrogateSafeBoundaryEnd(fullText, safeEnd, emittedLength)
      if (safeEnd <= emittedLength) return ""
      const deltaText = fullText.slice(emittedLength, safeEnd)
      emittedLength = safeEnd
      return deltaText
    },
    flush() {
      const safeEnd = surrogateSafeBoundaryEnd(fullText, enabled && markerIndex >= 0 ? markerIndex : fullText.length, emittedLength)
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

function stripAdjacentWrappers(sourceText) {
  return sourceText
    .replace(/<tool_calls\s*>(?=\s*<tool_call>)/gi, "")
    .replace(/(<\/tool_call>)\s*<\/tool_calls\s*>/gi, "$1")
    .replace(/<\/?｜｜DSML｜｜[^>]*>/g, "")
}

function topLevelJsonObjects(sourceText) {
  const objects = []
  let depth = 0
  let objectStart = -1
  let inString = false
  let escaped = false
  for (let cursor = 0; cursor < sourceText.length; cursor++) {
    const currentChar = sourceText[cursor]
    if (inString) {
      if (escaped) escaped = false
      else if (currentChar === "\\") escaped = true
      else if (currentChar === '"') inString = false
      continue
    }
    if (currentChar === '"') {
      inString = true
      continue
    }
    if (currentChar === "{") {
      if (depth === 0) objectStart = cursor
      depth++
    } else if (currentChar === "}" && depth > 0) {
      depth--
      if (depth === 0 && objectStart >= 0) {
        objects.push(sourceText.slice(objectStart, cursor + 1))
        objectStart = -1
      }
    }
  }
  return objects
}

const WRAPPER_PATTERN = /<tool_calls\s*>([\s\S]*?)<\/tool_calls\s*>/g
const DSML_INVOKE_PATTERN = /<｜｜DSML｜｜\s*invoke\s+([^>]*?)>/g
const DSML_PARAMETER_PATTERN = /<｜｜DSML｜｜\s*parameter\s+([^>]*?)>([\s\S]*?)<\/｜｜DSML｜｜\s*parameter>/g
const DSML_INVOKE_CLOSE_PATTERN = /<\/｜｜DSML｜｜\s*invoke>/g
const TEXT_INVOKE_PATTERN = /(?:^|\n)\s*(?:invoke|tool)\s+name="([^"]+)"\s*$/gm
const TEXT_PARAMETER_PATTERN = /(?:^|\n)\s*([A-Za-z0-9_-]+)\s*[:=]\s*(.+)$/gm

function dsmlAttribute(attributeText, name) {
  const match = attributeText.match(new RegExp(`${name}="([^"]*)"`, "i"))
  return match ? match[1] : ""
}

function decodeDsmlValue(rawValue) {
  try {
    return JSON.parse(rawValue)
  } catch {
    return rawValue
  }
}

export function expandDsmlToolCalls(sourceText) {
  const invocations = []
  for (const invokeMatch of String(sourceText ?? "").matchAll(DSML_INVOKE_PATTERN)) {
    const name = dsmlAttribute(invokeMatch[1], "name")
    if (!name) continue
    const endIndex = invokeMatch.index + invokeMatch[0].length
    DSML_INVOKE_CLOSE_PATTERN.lastIndex = endIndex
    const closeMatch = DSML_INVOKE_CLOSE_PATTERN.exec(sourceText)
    if (!closeMatch) continue
    const closeIndex = closeMatch.index
    const bodyText = sourceText.slice(endIndex, closeIndex)
    const args = {}
    for (const parameterMatch of bodyText.matchAll(DSML_PARAMETER_PATTERN)) {
      const parameterName = dsmlAttribute(parameterMatch[1], "name")
      if (parameterName) args[parameterName] = decodeDsmlValue(parameterMatch[2])
    }
    invocations.push({ name, arguments: args, start: invokeMatch.index, end: closeIndex + closeMatch[0].length })
  }
  if (!invocations.length) return String(sourceText ?? "")
  const parts = []
  let cursor = 0
  for (const invocation of invocations) {
    parts.push(sourceText.slice(cursor, invocation.start))
    parts.push(`${MARKER_OPEN}${JSON.stringify({ name: invocation.name, arguments: invocation.arguments })}${MARKER_CLOSE}`)
    cursor = invocation.end
  }
  parts.push(sourceText.slice(cursor))
  return parts.join("")
}

function applyTextInvocations(sourceText) {
  const invocations = extractTextInvocations(sourceText).filter((invocation) => invocation.matched)
  if (!invocations.length) return sourceText
  const parts = []
  let cursor = 0
  for (const invocation of invocations) {
    parts.push(sourceText.slice(cursor, invocation.start))
    parts.push(`${MARKER_OPEN}${JSON.stringify({ name: invocation.name, arguments: invocation.arguments })}${MARKER_CLOSE}`)
    cursor = invocation.end
  }
  parts.push(sourceText.slice(cursor))
  return parts.join("")
}

function extractTextInvocations(sourceText) {
  const invocations = []
  for (const invokeMatch of String(sourceText ?? "").matchAll(TEXT_INVOKE_PATTERN)) {
    const name = invokeMatch[1]
    if (!name) continue
    const endIndex = invokeMatch.index + invokeMatch[0].length
    let endCursor = endIndex
    const args = {}
    for (;;) {
      TEXT_PARAMETER_PATTERN.lastIndex = endCursor
      const parameterMatch = TEXT_PARAMETER_PATTERN.exec(sourceText)
      if (!parameterMatch) break
      if (parameterMatch.index !== endCursor && sourceText.slice(endCursor, parameterMatch.index).trim()) break
      const argumentName = parameterMatch[1]
      if (!/^(name|args|arguments|tool)$/i.test(argumentName)) {
        args[argumentName] = decodeDsmlValue(parameterMatch[2])
        endCursor = parameterMatch.index + parameterMatch[0].length
        continue
      }
      endCursor = parameterMatch.index + parameterMatch[0].length
    }
    invocations.push({
      name,
      arguments: args,
      start: invokeMatch.index,
      end: endCursor,
      matched: endCursor > endIndex,
    })
  }
  return invocations
}

export function expandToolMarkerWrappers(sourceText) {
  const expandedParts = []
  let cursor = 0
  for (const wrapperMatch of sourceText.matchAll(WRAPPER_PATTERN)) {
    expandedParts.push(sourceText.slice(cursor, wrapperMatch.index))
    const jsonObjectList = topLevelJsonObjects(wrapperMatch[1])
    if (jsonObjectList.length) {
      expandedParts.push(jsonObjectList.map((jsonObject) => `${MARKER_OPEN}${jsonObject}${MARKER_CLOSE}`).join("\n"))
    } else {
      expandedParts.push(`${MARKER_OPEN}${wrapperMatch[1]}${MARKER_CLOSE}`)
    }
    cursor = wrapperMatch.index + wrapperMatch[0].length
  }
  if (!expandedParts.length) return sourceText
  expandedParts.push(sourceText.slice(cursor))
  return expandedParts.join("")
}

function closeUnclosedToolMarkers(sourceText) {
  if (sourceText.includes(MARKER_CLOSE)) return sourceText
  const openIndex = sourceText.lastIndexOf(MARKER_OPEN)
  if (openIndex < 0) return sourceText
  const bodyStart = openIndex + MARKER_OPEN.length
  const objects = topLevelJsonObjects(sourceText.slice(bodyStart))
  if (!objects.length) return sourceText
  const objectText = objects[0]
  let parsedCall = null
  try {
    parsedCall = JSON.parse(objectText)
  } catch {
    return sourceText
  }
  if (!parsedCall || typeof parsedCall !== "object" || Array.isArray(parsedCall)) return sourceText
  const objectEnd = bodyStart + sourceText.slice(bodyStart).indexOf(objectText) + objectText.length
  const tailText = sourceText.slice(objectEnd).replace(/<｜｜DSML｜｜[\s\S]*$/g, "").trim()
  return `${sourceText.slice(0, objectEnd)}${MARKER_CLOSE}${tailText}`
}

export function extractToolCalls(text, tools) {
  const plainSourceText = expandToolMarkerWrappers(closeUnclosedToolMarkers(expandDsmlToolCalls(text)))
  const sourceText = plainSourceText.includes(MARKER_OPEN)
    ? plainSourceText
    : applyTextInvocations(plainSourceText)
  const expandedSource = expandToolMarkerWrappers(sourceText)
  const availableToolNames = new Set(
    (tools || []).map((toolDefinition) => (toolDefinition?.function || toolDefinition || {}).name).filter(Boolean),
  )
  const strippedText = stripAdjacentWrappers(expandedSource)
  if (!strippedText.includes(MARKER_OPEN.slice(0, -1)))
    return { calls: [], text: strippedText, rejected: [], afterMarkers: "", rawText: String(text ?? "") }

  const calls = []
  const rejected = []
  const consumedRanges = []
  const closeMarkerLength = MARKER_CLOSE.length
  const insideConsumedRange = (position) =>
    consumedRanges.some(([rangeStart, rangeEnd]) => position >= rangeStart && position < rangeEnd)

  const openPattern = new RegExp(MARKER_OPEN, "g")
  let openMatch
  while ((openMatch = openPattern.exec(strippedText))) {
    if (insideConsumedRange(openMatch.index)) continue
    const markerStart = openMatch.index + openMatch[0].length
    let closeIndex = strippedText.indexOf(MARKER_CLOSE, markerStart)
    if (closeIndex < 0) {
      const tailOpenIndex = strippedText.indexOf(MARKER_OPEN, markerStart)
      if (tailOpenIndex >= 0) consumedRanges.push([openMatch.index, tailOpenIndex])
      continue
    }
    const nextOpenIndex = strippedText.indexOf(MARKER_OPEN, markerStart)
    let markerBody = strippedText.slice(markerStart, closeIndex).trim()
    let parsedCall = null
    try {
      parsedCall = JSON.parse(markerBody)
    } catch {}
    let parsedIsCallObject = parsedCall && typeof parsedCall === "object" && !Array.isArray(parsedCall)
    if (!parsedIsCallObject && nextOpenIndex >= 0 && nextOpenIndex < closeIndex) {
      consumedRanges.push([openMatch.index, nextOpenIndex])
      continue
    }
    if (!parsedIsCallObject) {
      let searchFrom = closeIndex + closeMarkerLength
      for (;;) {
        const laterCloseIndex = strippedText.indexOf(MARKER_CLOSE, searchFrom)
        if (laterCloseIndex < 0) break
        const laterBody = strippedText.slice(markerStart, laterCloseIndex).trim()
        let laterParsed = null
        try {
          laterParsed = JSON.parse(laterBody)
        } catch {}
        if (laterParsed && typeof laterParsed === "object" && !Array.isArray(laterParsed)) {
          closeIndex = laterCloseIndex
          markerBody = laterBody
          parsedCall = laterParsed
          parsedIsCallObject = true
          break
        }
        searchFrom = laterCloseIndex + closeMarkerLength
      }
    }
    if (!parsedCall) {
      const innerJson = markerBody.match(/\{[\s\S]*\}/)
      if (innerJson) {
        try {
          parsedCall = JSON.parse(innerJson[0])
        } catch {}
      }
    }
    consumedRanges.push([openMatch.index, closeIndex + closeMarkerLength])
    if (parsedCall === null || parsedCall === undefined) {
      rejected.push("工具调用标记体不是合法 JSON，未执行")
      continue
    }
    if (typeof parsedCall !== "object" || Array.isArray(parsedCall)) {
      rejected.push("标记体必须是 JSON 对象")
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
  const afterMarkers = stripAdjacentWrappers(strippedText.slice(cursor))
  remainingText += afterMarkers
  remainingText = remainingText.replace(/\n{3,}/g, "\n\n").trim()

  return { calls, text: remainingText, rejected, afterMarkers, rawText: String(text ?? "") }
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
