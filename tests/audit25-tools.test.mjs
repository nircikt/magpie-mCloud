import assert from "node:assert/strict"
import { test } from "node:test"
import { extractToolCalls, renderToolManual, validateArguments } from "../src/tools.mjs"

const closeMarker = "<" + "/tool_call>"
const tools = ["alpha", "beta"].map((name) => ({ type: "function", function: { name, parameters: { type: "object", properties: {} } } }))

test("mixed single and wrapper markers preserve both calls", () => {
  const source = '<tool_call>{"name":"alpha","arguments":{}}' + closeMarker + '\n<tool_calls>{"name":"beta","arguments":{}}<' + '/tool_calls>'
  const result = extractToolCalls(source, tools)
  assert.deepEqual(result.calls.map((call) => call.name), ["alpha", "beta"])
  assert.doesNotMatch(result.text, /tool_calls/)
})

for (const schema of [{ type: "integer", enum: [1, 2, 3] }, { type: "boolean", enum: [true] }, { type: ["integer", "null"], enum: [5, 6, null] }]) {
  test("manual enum example satisfies its own validator: " + JSON.stringify(schema), () => {
    const declaredTools = [{ type: "function", function: { name: "alpha", parameters: { type: "object", properties: { level: schema }, required: ["level"] } } }]
    const manual = renderToolManual(declaredTools)
    const match = manual.match(/<tool_call>(.*?)<\/tool_call>/s)
    assert.ok(match)
    const example = JSON.parse(match[1])
    assert.equal(validateArguments(JSON.stringify(example.arguments), declaredTools, "alpha"), "")
  })
}

test("malformed closed marker reports parse failure", () => {
  const result = extractToolCalls('正文<tool_call>{"name":"alpha","arguments":' + closeMarker + '尾巴', tools)
  assert.equal(result.calls.length, 0)
  assert.ok(result.rejected.length > 0)
  assert.equal(result.text, "正文尾巴")
})
