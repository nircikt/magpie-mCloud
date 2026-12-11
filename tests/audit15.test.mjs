import assert from "node:assert/strict"
import test, { after } from "node:test"

import { basicToken, frame, startFakeUpstream } from "./helpers/fake-upstream.mjs"

const TOKEN = basicToken({ phone: "13800138000", secret: "plugin0001" })
const fakeUpstream = await startFakeUpstream()
after(() => {
  fakeUpstream.close()
})
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url

const { LingxiPlugin } = await import("../index.mjs")
const { chatHeadTimeoutMs, postChat } = await import("../src/api.mjs")
const hooks = await LingxiPlugin({})

function loaderFor(token = TOKEN) {
  return hooks.auth.loader(async () => ({ type: "api", key: token }))
}

function sseFrames(rawText) {
  return rawText
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data: ") && line.slice(6) !== "[DONE]")
    .map((line) => JSON.parse(line.slice(6)))
}

test("retrieve：GET /v1/models/{id} 命中账号模型 → 200 单模型对象", async () => {
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/models/blian_qwen38_max`, { method: "GET" })
  assert.equal(fetchResponse.status, 200)
  const modelObject = await fetchResponse.json()
  assert.equal(modelObject.id, "blian_qwen38_max")
  assert.equal(modelObject.object, "model")
  assert.ok(modelObject.owned_by)
})

test("retrieve：GET /v1/models/{id} 未知模型 → 404 + kept", async () => {
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/models/no_such_model_xyz`, { method: "GET" })
  assert.equal(fetchResponse.status, 404)
  assert.equal(fetchResponse.headers.get("x-magpie-sign-in"), "kept")
  const errorPayload = await fetchResponse.json()
  assert.equal(errorPayload.error.code, "model_not_found")
})

test("截断非流式：上游提前断开 → finish_reason=length", async () => {
  fakeUpstream.setChatHandler((requestJson, requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    responseObject.write(frame("半截回答"))
    responseObject.end()
  })
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "blian_qwen38_max", stream: false, messages: [{ role: "user", content: "说点什么" }] }),
  })
  assert.equal(fetchResponse.status, 200)
  const completion = await fetchResponse.json()
  assert.equal(completion.choices[0].finish_reason, "length")
  assert.match(completion.choices[0].message.content, /半截回答/)
  fakeUpstream.setChatHandler(null)
})

test("截断流式：上游提前断开 → 收尾帧 finish_reason=length", async () => {
  fakeUpstream.setChatHandler((requestJson, requestObject, responseObject) => {
    responseObject.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    responseObject.write(frame("半截"))
    responseObject.end()
  })
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "blian_qwen38_max", stream: true, messages: [{ role: "user", content: "说点什么" }] }),
  })
  assert.equal(fetchResponse.status, 200)
  const frames = sseFrames(await fetchResponse.text())
  const finishReason = frames.map((frameObject) => frameObject.choices?.[0]?.finish_reason).filter(Boolean).at(-1)
  assert.equal(finishReason, "length")
  fakeUpstream.setChatHandler(null)
})

test("首包超时分档：thinking 默认 120s，非 thinking 默认 30s，env 可覆盖", () => {
  const savedHead = process.env.MCLOUD_HEAD_TIMEOUT_MS
  const savedThink = process.env.MCLOUD_THINK_HEAD_TIMEOUT_MS
  try {
    delete process.env.MCLOUD_HEAD_TIMEOUT_MS
    delete process.env.MCLOUD_THINK_HEAD_TIMEOUT_MS
    assert.equal(chatHeadTimeoutMs({ thinking: false }), 30_000)
    assert.equal(chatHeadTimeoutMs({ thinking: true }), 120_000)
    process.env.MCLOUD_HEAD_TIMEOUT_MS = "45000"
    assert.equal(chatHeadTimeoutMs({ thinking: false }), 45_000)
    assert.equal(chatHeadTimeoutMs({ thinking: true }), 120_000)
    process.env.MCLOUD_THINK_HEAD_TIMEOUT_MS = "200000"
    assert.equal(chatHeadTimeoutMs({ thinking: true }), 200_000)
  } finally {
    if (savedHead === undefined) delete process.env.MCLOUD_HEAD_TIMEOUT_MS
    else process.env.MCLOUD_HEAD_TIMEOUT_MS = savedHead
    if (savedThink === undefined) delete process.env.MCLOUD_THINK_HEAD_TIMEOUT_MS
    else process.env.MCLOUD_THINK_HEAD_TIMEOUT_MS = savedThink
  }
})

test("首包超时分档接线：慢首包下 thinking 存活、非 thinking 504", async () => {
  const savedHead = process.env.MCLOUD_HEAD_TIMEOUT_MS
  const savedThink = process.env.MCLOUD_THINK_HEAD_TIMEOUT_MS
  process.env.MCLOUD_HEAD_TIMEOUT_MS = "60"
  process.env.MCLOUD_THINK_HEAD_TIMEOUT_MS = "500"
  const delayedFetch = () =>
    new Promise((resolve) => {
      setTimeout(() => resolve(new Response(null, { status: 200 })), 150)
    })
  try {
    const thinkingResult = await postChat({
      authorization: "Basic dGVzdA==",
      userId: "u-tier",
      dialogue: "hi",
      thinking: true,
      fetchImpl: delayedFetch,
    })
    assert.equal(thinkingResult.res.status, 200)
    await assert.rejects(
      postChat({ authorization: "Basic dGVzdA==", userId: "u-tier", dialogue: "hi", thinking: false, fetchImpl: delayedFetch }),
      (errorObject) => errorObject.status === 504 && errorObject.code === "upstream_timeout",
    )
  } finally {
    if (savedHead === undefined) delete process.env.MCLOUD_HEAD_TIMEOUT_MS
    else process.env.MCLOUD_HEAD_TIMEOUT_MS = savedHead
    if (savedThink === undefined) delete process.env.MCLOUD_THINK_HEAD_TIMEOUT_MS
    else process.env.MCLOUD_THINK_HEAD_TIMEOUT_MS = savedThink
  }
})

test("额度兜底：读不到 Token 权益 → aside 窗口 + kept，不再空窗", async () => {
  const asideUpstream = await startFakeUpstream({ benefit: () => ({ benefitNo: "RHR135", benefitValue: 0, benefitUsed: 0 }) })
  const savedAiBase = process.env.MCLOUD_AI_BASE
  const savedUserBase = process.env.MCLOUD_USER_BASE
  const savedBenefitBase = process.env.MCLOUD_BENEFIT_BASE
  process.env.MCLOUD_AI_BASE = asideUpstream.url
  process.env.MCLOUD_USER_BASE = asideUpstream.url
  process.env.MCLOUD_BENEFIT_BASE = asideUpstream.url
  try {
    const asideToken = basicToken({ phone: "{{PHONE_33444555666}}", secret: "aside-secret" })
    const report = await hooks.auth.usage(async () => ({ type: "api", key: asideToken }))
    assert.equal(report.signIn, "kept")
    assert.equal(report.windows.length, 1)
    assert.equal(report.windows[0].aside, true)
    assert.ok(report.windows[0].display)
    assert.equal(report.windows[0].used, undefined)
  } finally {
    process.env.MCLOUD_AI_BASE = savedAiBase
    process.env.MCLOUD_USER_BASE = savedUserBase
    process.env.MCLOUD_BENEFIT_BASE = savedBenefitBase
    await asideUpstream.close()
  }
})
