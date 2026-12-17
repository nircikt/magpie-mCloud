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

  async function run({ executeTurn, messages, context, onDelta, onReasoning, onModel, signal }) {
    const workingMessages = Array.isArray(messages) ? messages.map((entry) => ({ ...entry })) : []
    const additionalSystem = [agentPrompt]
    let lastResult = null
    let toolRoundCount = 0
    for (;;) {
      const turnResult = await executeTurn({
        messages: workingMessages,
        systemParts: additionalSystem,
        agentMode: true,
        holdOutput: true,
        onDelta: toolRoundCount === 0 ? onDelta : () => {},
        onReasoning: toolRoundCount === 0 ? onReasoning : () => {},
        onModel,
      })
      lastResult = turnResult
      const extracted = extractToolCalls(turnResult.agentMarkers || turnResult.text || "", toolDefinitions)
      const calls = extracted.calls
      const recognizedCall = (turnResult.agentMarkers || turnResult.text || "").includes("<tool_call")
      if (turnResult.card || (!calls.length && !recognizedCall) || toolRoundCount >= maxRounds) {
        if (turnResult.code === "upstream_truncated" && turnResult.streamedText) turnResult.text = turnResult.streamedText
        return { turnResult, exhausted: calls.length > 0 }
      }
      if (!calls.length) {
        return {
          turnResult: {
            ...turnResult,
            text: "（模型请求了插件不认识的工具，本次没有执行。）",
            streamedText: "",
            reasoning: "",
          },
          exhausted: false,
        }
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
