import { extractToolCalls, normalizeClientTools, renderToolManual } from "./tools.mjs"

const DEFAULT_MAX_ROUNDS = 8

function toolResultText(callEntry, result) {
  const rendered = result && typeof result === "object" && !Array.isArray(result) && typeof result.text === "string"
    ? result.text
    : JSON.stringify(result ?? null)
  return {
    callId: callEntry.id,
    message: `【工具结果 id=${callEntry.id} name=${callEntry.name}】\n${rendered}`,
  }
}

function argumentObject(callEntry) {
  try {
    const parsed = JSON.parse(callEntry.arguments)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function toToolArray(hostTools) {
  if (Array.isArray(hostTools)) return hostTools
  return Object.entries(hostTools || {}).map(([toolName, toolDefinition]) => ({
    name: toolName,
    description: toolDefinition?.description || "",
    parameters: toolDefinition?.args || toolDefinition?.parameters || { type: "object", properties: {} },
    execute: toolDefinition?.execute,
  }))
}

export function createAgentRuntime({ hostTools, maxRounds = DEFAULT_MAX_ROUNDS } = {}) {
  const toolDefinitions = toToolArray(hostTools)
  const normalizedTools = normalizeClientTools(toolDefinitions, { maxTools: 40, descriptionCap: 240 })
  const toolMap = new Map(
    toolDefinitions.map((entry) => [entry?.name, entry]),
  )
  const toolManual = renderToolManual(toolDefinitions, { maxChars: 12000 })
  const agentPrompt = [
    "# Internal agent runtime",
    "You run on this computer through mCloud.",
    "Use the listed tools whenever the task needs local files, folders, commands, GitHub, or a browser.",
    "Do not say that you lack access. Do not ask the client to execute a tool.",
    "Emit <tool_call>{\"name\":\"TOOL_NAME\",\"arguments\":{}}</tool_call> only when a tool is needed.",
    "Use exact parameter keys from the tool list. Put all arguments inside the JSON object.",
    "The plugin executes the tool and returns 【工具结果 ...】. Continue the task after that result.",
    "Give a normal final answer when the task is done. Do not emit a tool call in the final answer.",
    toolManual,
  ].filter(Boolean).join("\n\n")

  async function run({ executeTurn, messages, context, onDelta = () => {}, onReasoning = () => {}, onModel = () => {}, signal }) {
    const workingMessages = Array.isArray(messages) ? messages.map((entry) => ({ ...entry })) : []
    const additionalSystem = [agentPrompt]
    let toolRoundCount = 0
    let malformedRetryCount = 0
    for (;;) {
      const turnResult = await executeTurn({
        messages: workingMessages,
        systemParts: additionalSystem,
        agentMode: true,
        holdOutput: true,
        onDelta: (deltaText) => {
          if (toolRoundCount === 0) onDelta(deltaText)
        },
        onReasoning: (reasoningDelta) => {
          if (toolRoundCount === 0) onReasoning(reasoningDelta)
        },
        onModel,
      })
      const rawOutput = turnResult.agentMarkers || turnResult.text || ""
      if (process.env.MAGPIE_MCLOUD_DEBUG_TOOL) console.log("[mcloud-tool]", JSON.stringify({ source: turnResult.agentMarkers ? "agentMarkers" : "text", rawOutput: rawOutput.slice(0, 4000), text: turnResult.text, reasoning: turnResult.reasoning, code: turnResult.code }))
      const extracted = extractToolCalls(rawOutput, toolDefinitions)
      const calls = extracted.calls
      const recognizedCall =
        (turnResult.agentMarkers || turnResult.text || "").includes("<tool_call") ||
        (turnResult.agentMarkers || turnResult.text || "").includes("<｜｜DSML｜｜") ||
        (turnResult.agentMarkers || turnResult.text || "").includes("invoke name=")
      if (turnResult.card || (!calls.length && !recognizedCall) || toolRoundCount >= maxRounds ) {
        if (turnResult.code === "upstream_truncated") {
          turnResult.text = turnResult.streamedText || turnResult.text || ""
          turnResult.agentMarkers = turnResult.rawText || turnResult.agentMarkers || turnResult.text
        }
        return { turnResult, exhausted: calls.length > 0 }
      }
      if (!calls.length && (!recognizedCall || malformedRetryCount >= 2)) {
        return {
          turnResult: {
            ...turnResult,
            text: `（模型请求了插件不认识的工具或工具调用格式错误，本次没有执行。）`,
            rawToolOutput: rawOutput,
            streamedText: "",
            reasoning: "",
            rawToolOutput: rawOutput,
          },
          exhausted: false,
        }
      }
      if (!calls.length) {
        malformedRetryCount++
        workingMessages.push({
          role: "assistant",
          content: rawOutput,
        })
        workingMessages.push({
          role: "tool",
          tool_call_id: `malformed_${malformedRetryCount}`,
          name: "internal_tool_parser",
          content:
            "【工具结果 id=malformed_" + malformedRetryCount + " name=internal_tool_parser】\n" +
            JSON.stringify({
              ok: false,
              error: "工具调用格式无法解析",
              rawOutput: rawOutput.slice(0, 4000),
              instruction: "请改用 <tool_call>{\"name\":\"工具名\",\"arguments\":{...}}</tool_call> 格式，只使用插件提供的工具名和参数键。",
            }),
        })
        continue
      }
      toolRoundCount++
      workingMessages.push({
        role: "assistant",
        content: "",
        tool_calls: calls.map((callEntry) => ({
          id: callEntry.id,
          type: "function",
          function: { name: callEntry.name, arguments: callEntry.arguments },
        })),
      })
      for (const callEntry of calls) {
        const toolDefinition = toolMap.get(callEntry.name)
        let toolResult
        try {
          if (!toolDefinition?.execute) throw new Error(`工具 ${callEntry.name} 不存在`)
          toolResult = await toolDefinition.execute(argumentObject(callEntry), context)
        } catch (error) {
          toolResult = { ok: false, error: String(error?.message ?? error) }
        }
        const rendered = toolResultText(callEntry, toolResult)
        workingMessages.push({
          role: "tool",
          tool_call_id: rendered.callId,
          name: callEntry.name,
          content: rendered.message,
        })
      }
      if (signal?.aborted) throw Object.assign(new Error("请求已取消"), { name: "AbortError" })
    }
  }

  return { prompt: agentPrompt, toolNames: normalizedTools.map((entry) => entry.name), run }
}
