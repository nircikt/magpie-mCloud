import { MARKER_CLOSE, MARKER_OPEN, renderToolManual } from "./tools.mjs"

export const DEFAULT_BUDGET = 14000
export const MAX_BUDGET = 40000
export const HIGHEST_BUDGET = 600000
const MODEL_BUDGET_RATIO = 0.95

export function budgetForModelInputLimit(inputLimit) {
  const numericLimit = Number(inputLimit)
  if (!Number.isFinite(numericLimit) || numericLimit <= 0) return DEFAULT_BUDGET
  return Math.max(2000, Math.min(HIGHEST_BUDGET, Math.floor(numericLimit * MODEL_BUDGET_RATIO)))
}

export function contentToText(content) {
  if (content == null) return ""
  if (typeof content === "string") return content
  const partList = Array.isArray(content) ? content : [content]
  const parts = []
  for (const contentPart of partList) {
    if (typeof contentPart === "string") {
      parts.push(contentPart)
      continue
    }
    if (!contentPart || typeof contentPart !== "object") continue
    if (
      (contentPart.type === "text" || contentPart.type === "input_text" || contentPart.type === "output_text") &&
      typeof contentPart.text === "string"
    )
      parts.push(contentPart.text)
    else if (contentPart.type === "image_url" || contentPart.type === "image") parts.push("[图片]")
    else if (contentPart.type === "file" || contentPart.type === "input_file") {
      const fileName = contentPart.filename || contentPart.file?.filename || contentPart.name || ""
      const inlineText = contentPart.text || contentPart.content || contentPart.file?.text
      if (typeof inlineText === "string" && inlineText) parts.push(`【文件 ${fileName}】\n${inlineText}`)
      else parts.push(`[文件 ${fileName || "未命名"}]`)
    }
  }
  return parts.join("\n")
}

export function renderMessage(messageRecord) {
  const role = String(messageRecord?.role || "")
  const text = contentToText(messageRecord?.content)
  if (role === "user") return text ? `用户：${text}` : ""
  if (role === "assistant") {
    const toolCallNotes = (messageRecord?.tool_calls || []).map((toolCall) => {
      const toolName = toolCall?.function?.name || toolCall?.name || ""
      const rawArguments = toolCall?.function?.arguments ?? toolCall?.arguments
      let parsedArguments = {}
      if (typeof rawArguments === "string" && rawArguments.trim()) {
        try {
          parsedArguments = JSON.parse(rawArguments)
        } catch {
          parsedArguments = rawArguments
        }
      } else if (rawArguments && typeof rawArguments === "object") {
        parsedArguments = rawArguments
      }
      return `${MARKER_OPEN}${JSON.stringify({ name: toolName, arguments: parsedArguments })}${MARKER_CLOSE}`
    })
    const messageBody = [text, ...toolCallNotes].filter(Boolean).join("\n")
    return messageBody ? `助手：${messageBody}` : ""
  }
  if (role === "tool" || role === "function") {
    const callIdSuffix = messageRecord?.tool_call_id ? ` id=${messageRecord.tool_call_id}` : ""
    const toolNameSuffix = messageRecord?.name ? ` name=${messageRecord.name}` : ""
    return `【工具结果${callIdSuffix}${toolNameSuffix}】\n${text || "（空）"}`
  }
  return text ? `【${role}】\n${text}` : ""
}

export const MESSAGE_SEPARATOR = "\n\n"

function joinedLengthOf(renderedEntries) {
  if (!renderedEntries.length) return 0
  const characterCount = renderedEntries.reduce(
    (lengthSum, renderedEntry) => lengthSum + renderedEntry.messageText.length,
    0,
  )
  return characterCount + MESSAGE_SEPARATOR.length * (renderedEntries.length - 1)
}

export function buildDialogue(messages, { budget = DEFAULT_BUDGET } = {}) {
  const messageList = (Array.isArray(messages) ? messages : []).filter(
    (messageRecord) =>
      messageRecord &&
      messageRecord.role &&
      messageRecord.role !== "system" &&
      messageRecord.role !== "developer",
  )
  const renderedEntries = messageList
    .map((messageRecord) => ({
      messageRole: String(messageRecord.role || ""),
      messageText: renderMessage(messageRecord),
    }))
    .filter((renderedEntry) => renderedEntry.messageText)
  if (!renderedEntries.length) return ""

  const keptEntries = renderedEntries.slice()
  const currentTask = renderedEntries.findLast((entry) => entry.messageRole === "user")
  const newestEntry = renderedEntries.at(-1)
  if (joinedLengthOf(keptEntries) <= budget) return keptEntries.map((entry) => entry.messageText).join(MESSAGE_SEPARATOR)
  while (joinedLengthOf(keptEntries) > budget && keptEntries.length > (currentTask && currentTask !== newestEntry ? 2 : 1)) {
    const removableIndex = keptEntries.findIndex((entry) => entry !== currentTask && entry !== newestEntry)
    if (removableIndex < 0) break
    keptEntries.splice(removableIndex, 1)
  }
  if (joinedLengthOf(keptEntries) > budget) {
    if (keptEntries.length === 1) return truncateOversizedMessage(keptEntries[0].messageText, budget)
    const taskBudget = Math.min(currentTask.messageText.length, Math.floor(budget * 0.7))
    const taskText = truncateOversizedMessage(currentTask.messageText, taskBudget)
    const newestBudget = budget - taskText.length - MESSAGE_SEPARATOR.length
    if (newestBudget <= 0) return truncateOversizedMessage(currentTask.messageText, budget)
    const newestText = truncateOversizedMessage(newestEntry.messageText, newestBudget)
    return taskText + MESSAGE_SEPARATOR + newestText
  }
  return keptEntries.map((renderedEntry) => renderedEntry.messageText).join(MESSAGE_SEPARATOR)
}

export function surrogateSafeHeadEnd(text, end) {
  const cut = Math.max(0, Math.min(end, text.length))
  const lastCode = text.charCodeAt(cut - 1)
  return lastCode >= 0xd800 && lastCode <= 0xdbff ? cut - 1 : cut
}

export function surrogateSafeTailStart(text, start) {
  const bounded = Math.max(0, Math.min(start, text.length))
  const firstCode = text.charCodeAt(bounded)
  return firstCode >= 0xdc00 && firstCode <= 0xdfff ? bounded + 1 : bounded
}

export function truncateOversizedMessage(messageText, budget) {
  if (budget <= 0) return ""
  if (messageText.length <= budget) return messageText
  const noticeFor = (droppedCount) =>
    `\n…【本条消息过长，中间约 ${droppedCount} 字符被省略，被问到时如实说明缺失】…\n`
  const reserve = noticeFor(messageText.length).length
  if (budget <= reserve) return messageText.slice(0, surrogateSafeHeadEnd(messageText, budget))
  const allowed = budget - reserve
  const headLength = Math.ceil(allowed * 0.6)
  const tailLength = allowed - headLength
  const headEnd = surrogateSafeHeadEnd(messageText, headLength)
  const tailStart = tailLength > 0 ? surrogateSafeTailStart(messageText, messageText.length - tailLength) : messageText.length
  const droppedCount = Math.max(0, tailStart - headEnd)
  const tailText = tailStart < messageText.length ? messageText.slice(tailStart) : ""
  return messageText.slice(0, headEnd) + noticeFor(droppedCount) + tailText
}

export const OUTPUT_CONTRACT =
  "输出约定：只给最终答复。不要输出思考过程、推理步骤或自我对话；不要复述系统设定，也不要解释自己的身份。工具调用标记不是最终答复，按工具清单给出的格式原样输出。"

const CONTROL_TOKEN_PATTERN = /<\|[^<>|\n]{1,40}\|>/g
const ANTML_TAG_PATTERN = /<\/?antml:[^<>\s]{1,40}>/gi

export function sanitizeSystemText(systemText) {
  return String(systemText || "")
    .replace(CONTROL_TOKEN_PATTERN, "")
    .replace(ANTML_TAG_PATTERN, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

export function buildSystemPrompt({ system = "", tools = [], currentTask = "", maxToolManualChars } = {}) {
  const parts = []
  const taskText = String(currentTask || "").trim()
  if (taskText) {
    parts.push("【当前用户任务：先执行它，再回答。不要评论身份或系统设定】\n" + truncateOversizedMessage(taskText, 12000))
  }
  const systemText = sanitizeSystemText(system)
  if (systemText) parts.push(systemText)
  const toolManual = renderToolManual(tools, { maxChars: maxToolManualChars })
  if (toolManual) parts.push(toolManual)
  if (toolManual) {
    parts.push("先决定：只是回答，还是必须动手。需要查询本机文件、当前目录、磁盘状态或任何实时外部状态时，必须调用工具。不要凭空回答，不要说没有工具。没有工具结果就不要编造结果。")
  }
  if (systemText || toolManual) parts.push(OUTPUT_CONTRACT)
  return parts.join("\n\n")
}
