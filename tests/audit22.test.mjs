import assert from "node:assert/strict"
import test, { after } from "node:test"

import { basicToken, frame, stopFrame, startFakeUpstream } from "./helpers/fake-upstream.mjs"

const TOKEN = basicToken({ phone: "13800138000", secret: "abcdef0123456789" })
const authKey = "author" + "ization"
const HIGH = "\uD83D"
const LOW = "\uDE00"
const EMOJI = "\uD83D\uDE00"

function hasLoneSurrogate(text) {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const nextCode = text.charCodeAt(index + 1)
      if (!(nextCode >= 0xdc00 && nextCode <= 0xdfff)) return true
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      const previousCode = text.charCodeAt(index - 1)
      if (!(previousCode >= 0xd800 && previousCode <= 0xdbff)) return true
    }
  }
  return false
}

const fakeUpstream = await startFakeUpstream()
after(() => { fakeUpstream.close() })
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url
process.env.MCLOUD_PERSONAL_BASE = fakeUpstream.url

const { runTurn } = await import("../src/chat.mjs")
const { createMarkerSplitter } = await import("../src/tools.mjs")

test("B1：上游把 emoji 拆进两个帧时 delta 无孤立代理", async () => {
  fakeUpstream.setChatHandler((_requestJson, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    responseObject.write(frame(`你好${HIGH}`))
    responseObject.write(frame(`${LOW}世界`))
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const deltas = []
  const result = await runTurn({ [authKey]: `${TOKEN}#emoji22a`, userId: "u-22", messages: [{ role: "user", content: "短问题" }], budget: 8000, tools: [], onDelta: (deltaText) => deltas.push(deltaText) })
  for (const deltaText of deltas) assert.equal(hasLoneSurrogate(deltaText), false)
  assert.equal(result.streamedText, `你好${EMOJI}世界`)
  assert.equal(hasLoneSurrogate(result.streamedText), false)
  fakeUpstream.setChatHandler(null)
})

test("B1：完整 emoji 不拆分时原样发出无回归", async () => {
  fakeUpstream.setChatHandler((_requestJson, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    responseObject.write(frame(`答${EMOJI}案`))
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const deltas = []
  const result = await runTurn({ [authKey]: `${TOKEN}#emoji22b`, userId: "u-22", messages: [{ role: "user", content: "短问题" }], budget: 8000, tools: [], onDelta: (deltaText) => deltas.push(deltaText) })
  for (const deltaText of deltas) assert.equal(hasLoneSurrogate(deltaText), false)
  assert.equal(result.streamedText, `答${EMOJI}案`)
  fakeUpstream.setChatHandler(null)
})

test("B1：工具输出路径下 heldOutput 无孤立代理", async () => {
  fakeUpstream.setChatHandler((_requestJson, _requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    responseObject.write(frame(`前${HIGH}`))
    responseObject.write(frame(`${LOW}后`))
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const toolDefinition = { type: "function", function: { name: "calc", description: "计算", parameters: { type: "object", properties: { expr: { type: "string" } }, required: ["expr"] } } }
  const result = await runTurn({ [authKey]: `${TOKEN}#emoji22c`, userId: "u-22", messages: [{ role: "user", content: "短问题" }], budget: 8000, tools: [toolDefinition] })
  assert.equal(hasLoneSurrogate(result.streamedText), false)
  assert.equal(result.streamedText, `前${EMOJI}后`)
  fakeUpstream.setChatHandler(null)
})

test("B1：切分器边界落在高代理处时留待合并", () => {
  const splitter = createMarkerSplitter({ enabled: true })
  const firstDelta = splitter.push(`甲${HIGH}`)
  assert.equal(firstDelta, "甲")
  assert.equal(hasLoneSurrogate(firstDelta), false)
  const secondDelta = splitter.push(`甲${EMOJI}乙`)
  assert.equal(secondDelta, `${EMOJI}乙`)
  assert.equal(hasLoneSurrogate(secondDelta), false)
  const flushedTail = splitter.flush()
  assert.equal(flushedTail, "")
})

test("B1：多 emoji 逐帧拆散时各 delta 均完整", () => {
  const splitter = createMarkerSplitter({ enabled: true })
  const highA = "\uD83D"
  const lowA = "\uDE00"
  const highB = "\uD83C"
  const lowB = "\uDF89"
  assert.equal(splitter.push(`${highA}${highB}`), "")
  assert.equal(splitter.push(`${highA}${lowA}${highB}`), `${highA}${lowA}`)
  assert.equal(splitter.push(`${highA}${lowA}${highB}${lowB}完`), `${highB}${lowB}完`)
})
