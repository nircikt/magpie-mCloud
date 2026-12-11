import assert from "node:assert/strict"
import test from "node:test"

import { extractToolCalls, validateArguments } from "../src/tools.mjs"

const TOOLS = [
  { function: { name: "probe", description: "探针", parameters: { type: "object", properties: {} } } },
  {
    function: {
      name: "mode",
      description: "模式",
      parameters: { type: "object", properties: { level: { type: "string", enum: ["low", "high"] } }, required: ["level"] },
    },
  },
]

const OPEN = "<tool_" + "call>"
const CLOSE = "</tool_" + "call>"

test("坏标记跨吞下一个标记时不产生重复调用", () => {
  const text = `前置说明\n${OPEN}坏${CLOSE}${OPEN}{"name":"probe","arguments":{}}${CLOSE}\n后置说明`
  const result = extractToolCalls(text, TOOLS)
  assert.equal(result.calls.length, 1, "同一段标记只能解析出一次调用")
  assert.equal(result.calls[0].name, "probe")
  assert.equal(result.text, "前置说明\n\n后置说明")
  assert.equal(result.rejected.length, 1)
  assert.match(result.rejected[0], /不是合法 JSON/)
})

test("正常连续两个标记仍然解析出两个调用", () => {
  const text = `${OPEN}{"name":"probe","arguments":{}}${CLOSE}\n${OPEN}{"name":"probe","arguments":{}}${CLOSE}`
  const result = extractToolCalls(text, TOOLS)
  assert.equal(result.calls.length, 2)
  assert.equal(result.text, "")
})

test("未闭合标记保留在正文里，不被静默吞掉", () => {
  const text = `回答正文 ${OPEN}{"name":"probe"`
  const result = extractToolCalls(text, TOOLS)
  assert.equal(result.calls.length, 0)
  assert.match(result.text, /回答正文/)
  assert.match(result.text, /tool_call/, "没闭合的标记要留在正文供排查")
})

test("enum 之外的取值被拒绝", () => {
  assert.equal(validateArguments('{"level":"medium"}', TOOLS, "mode"), "参数 level 只能是 low / high 之一")
  assert.equal(validateArguments('{"level":"high"}', TOOLS, "mode"), "")
})