import { MARKER_CLOSE, MARKER_OPEN, expandToolMarkerWrappers, normalizeClientTools, remapToolArguments } from "./tools.mjs"

export const TOOL_BRIDGE_MARKER_OPEN = MARKER_OPEN
export const TOOL_BRIDGE_MARKER_CLOSE = MARKER_CLOSE
const MAX_BRIDGE_PROMPT_CHARS = 12000

function toolLineOf(toolEntry) {
  const requiredLabel = toolEntry.required.length ?toolEntry.required.join(", ") : ""
  const propertyLabel = toolEntry.properties.join(", ")
  const details = [
    requiredLabel ? `required: ${requiredLabel}` : "",
    propertyLabel ? `params: ${propertyLabel}` : "",
  ].filter(Boolean).join("; ")
  return details ? `- ${toolEntry.name} (${details})${toolEntry.description ? ` — ${toolEntry.description}` : ""}` : `- ${toolEntry.name}${toolEntry.description ? ` — ${toolEntry.description}` : ""}`
}

export function buildToolBridgePrompt(clientTools) {
  const tools = normalizeClientTools(clientTools)
  if (!tools.length) return ""
  const lines = tools.map(toolLineOf)
  const head = [
    "# Local tool bridge",
    "You can use the client's real tools. The client executes them on this computer and returns the result.",
    "If the user asks about local files, folders, Office documents, commands, browser tabs, or system state, use a tool before answering.",
    "Never say you have no file, command, browser, or system access when tools are listed here.",
    "Tool-call format:",
    `${TOOL_BRIDGE_MARKER_OPEN}{"name":"TOOL_NAME","arguments":{}}${TOOL_BRIDGE_MARKER_CLOSE}`,
    "Rules:",
    "1. Use exact tool names from the list. Do not invent a tool.",
    "2. Put all arguments inside the JSON object in the `arguments` field.",
    "3. Use exact parameter keys shown in each tool line. If the user says path but the tool says file_path, use file_path.",
    "4. For array items, use the same argument name conventions inside each item.",
    "5. You may emit several tool calls, one per line. Do not wrap markers in code fences.",
    "6. After tool results arrive, continue the task and give a normal final answer.",
    "7. Do not claim the tool succeeded until the client returns its result.",
    "Available tools:",
  ]
  let prompt = ""
  for (const line of lines) {
    const candidate = prompt ? `${prompt}\n${line}` : [...head, line].join("\n")
    if (candidate.length > MAX_BRIDGE_PROMPT_CHARS) break
    prompt = candidate
  }
  if (!prompt) prompt = head.join("\n")
  if (prompt.length > MAX_BRIDGE_PROMPT_CHARS) prompt = prompt.slice(0, MAX_BRIDGE_PROMPT_CHARS)
  return prompt
}

function jsonObjectsOf(sourceText) {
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

export function extractBridgeCalls(text, clientTools) {
  const sourceText = expandToolMarkerWrappers(String(text ?? ""))
  const knownTools = new Map(
    (Array.isArray(clientTools) ? clientTools : []).map((toolDefinition) => {
      const toolFunction = toolFunctionOf(toolDefinition)
      return [String(toolFunction.name ?? ""), toolDefinition]
    }).filter(([toolName]) => toolName),
  )
  const calls = []
  let cursor = 0
  while (cursor < sourceText.length) {
    const openIndex = sourceText.indexOf(TOOL_BRIDGE_MARKER_OPEN, cursor)
    if (openIndex < 0) break
    const bodyStart = openIndex + TOOL_BRIDGE_MARKER_OPEN.length
    let closeIndex = sourceText.indexOf(TOOL_BRIDGE_MARKER_CLOSE, bodyStart)
    if (closeIndex < 0) break
    let bodyText = sourceText.slice(bodyStart, closeIndex).trim()
    let jsonObjects = jsonObjectsOf(bodyText)
    if (!jsonObjects.length) {
      const laterCloseIndex = sourceText.indexOf(TOOL_BRIDGE_MARKER_CLOSE, closeIndex + TOOL_BRIDGE_MARKER_CLOSE.length)
      if (laterCloseIndex >= 0) {
        const laterBodyText = sourceText.slice(bodyStart, laterCloseIndex).trim()
        const laterJsonObjects = jsonObjectsOf(laterBodyText)
        if (laterJsonObjects.length) {
          closeIndex = laterCloseIndex
          bodyText = laterBodyText
          jsonObjects = laterJsonObjects
        }
      }
    }
    for (const jsonObject of jsonObjects) {
      let parsedCall = null
      try {
        parsedCall = JSON.parse(jsonObject)
      } catch {
        continue
      }
      if (!parsedCall || typeof parsedCall !== "object" || Array.isArray(parsedCall)) continue
      const toolName = String(parsedCall.name ?? parsedCall.tool ?? "")
      const clientTool = knownTools.get(toolName)
      if (!clientTool) continue
      const rawArguments = parsedCall.arguments ?? parsedCall.args ?? parsedCall.parameters ?? {}
      const safeArguments = remapToolArguments(rawArguments, clientTool)
      const argumentText = typeof safeArguments === "string" ? safeArguments : JSON.stringify(safeArguments ?? {})
      calls.push({
        id: `call_bridge_${calls.length + 1}_${Math.random().toString(36).slice(2, 8)}`,
        name: toolName,
        arguments: argumentText,
      })
    }
    cursor = closeIndex + TOOL_BRIDGE_MARKER_CLOSE.length
  }
  return calls
}

function toolFunctionOf(toolDefinition) {
  return toolDefinition?.function || toolDefinition || {}
}

export function bridgeToolCallResponse({ model, calls, usage, id = `chatcmpl-bridge-${Math.random().toString(36).slice(2)}` }) {
  const toolCalls = calls.map((callEntry) => ({
    id: callEntry.id,
    type: "function",
    function: { name: callEntry.name, arguments: callEntry.arguments },
  }))
  return Response.json({
    id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: toolCalls }, finish_reason: "tool_calls" }],
    usage: usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  })
}

export function bridgeToolCallSseResponse({ model, calls, usage, id = `chatcmpl-bridge-${Math.random().toString(36).slice(2)}` }) {
  const encoder = new TextEncoder()
  const created = Math.floor(Date.now() / 1000)
  const frames = []
  const chunk = (delta, finishReason = null) => ({
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })
  frames.push(chunk({ role: "assistant", content: "" }))
  calls.forEach((callEntry, callIndex) => {
    frames.push(chunk({ tool_calls: [{ index: callIndex, id: callEntry.id, type: "function", function: { name: callEntry.name, arguments: "" } }] }))
    frames.push(chunk({ tool_calls: [{ index: callIndex, function: { arguments: callEntry.arguments } }] }))
  })
  frames.push(chunk({}, "tool_calls"))
  if (usage) frames.push({ ...chunk({}, null), choices: [], usage })
  const stream = new ReadableStream({
    start(streamController) {
      for (const frame of frames) streamController.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`))
      streamController.enqueue(encoder.encode("data: [DONE]\n\n"))
      streamController.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive" },
  })
}
