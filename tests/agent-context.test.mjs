import assert from "node:assert/strict"
import test from "node:test"

import { buildSystemPrompt } from "../src/prompt.mjs"
import { renderToolManual } from "../src/tools.mjs"

const toolList = [
  { type: "function", function: { name: "alpha", description: "First tool", parameters: { type: "object", properties: {} } } },
  { type: "function", function: { name: "read_file", description: "Read a local file", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } },
  { type: "function", function: { name: "write_file", description: "Write a local file", parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } } },
]

test("system prompt anchors the current task before the persona", () => {
  const prompt = buildSystemPrompt({ system: "PERSONA_MARK", tools: toolList, currentTask: "TASK_MARK read the file" })
  assert.match(prompt, /TASK_MARK/)
  assert.match(prompt, /PERSONA_MARK/)
  assert.ok(prompt.indexOf("TASK_MARK") < prompt.indexOf("PERSONA_MARK"))
  assert.match(prompt, /需要查询、读取、写入/)
})

test("tool manual names every tool even when schema budget is small", () => {
  const manual = renderToolManual(toolList, { maxChars: 900 })
  assert.match(manual, /alpha/)
  assert.match(manual, /read_file/)
  assert.match(manual, /write_file/)
  assert.match(manual, /标记格式固定为/)
  assert.ok(manual.length <= 900)
})

test("tool manual lists every tool name on one line", () => {
  const manual = renderToolManual(toolList)
  assert.match(manual, /可用工具：alpha、read_file、write_file/)
})
