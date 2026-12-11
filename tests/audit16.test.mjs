import assert from "node:assert/strict"
import test, { after } from "node:test"

import { basicToken, startFakeUpstream } from "./helpers/fake-upstream.mjs"

const TOKEN = basicToken({ phone: "13800138000", secret: "plugin0001" })
const fakeUpstream = await startFakeUpstream()
after(() => {
  fakeUpstream.close()
})
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url

const { LingxiPlugin } = await import("../index.mjs")
const { isDefinitiveAuthRejection } = await import("../src/api.mjs")
const { errorResponse } = await import("../src/errors.mjs")
const { normalizeCredential } = await import("../src/credential.mjs")
const { runAccountExclusive } = await import("../src/account.mjs")
const hooks = await LingxiPlugin({})

async function loaderFor() {
  return hooks.auth.loader(async () => ({ type: "api", key: TOKEN }))
}

test("retrieve：畸形百分号转义 /models/% → 400 + kept，不再裸抛 URIError", async () => {
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/models/%`, { method: "GET" })
  assert.equal(fetchResponse.status, 400)
  assert.equal(fetchResponse.headers.get("x-magpie-sign-in"), "kept")
  const errorPayload = await fetchResponse.json()
  assert.equal(errorPayload.error.code, "invalid_request")
})

test("retrieve：非法转义 /models/%ZZ → 400 + kept", async () => {
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/models/%ZZ`, { method: "GET" })
  assert.equal(fetchResponse.status, 400)
  assert.equal(fetchResponse.headers.get("x-magpie-sign-in"), "kept")
})

test("retrieve：合法编码 id 解码后查目录，未命中 → 404 + kept", async () => {
  const loader = await loaderFor()
  const fetchResponse = await loader.fetch(`${loader.baseURL}/models/%E4%B8%AD`, { method: "GET" })
  assert.equal(fetchResponse.status, 404)
  assert.equal(fetchResponse.headers.get("x-magpie-sign-in"), "kept")
  const errorPayload = await fetchResponse.json()
  assert.equal(errorPayload.error.code, "model_not_found")
})

test("模型级 401 白名单文案不判鉴权失效，落 404 + kept", async () => {
  assert.equal(isDefinitiveAuthRejection({ status: 401, message: "该模型不在白名单内" }), false)
  const responseObject = errorResponse({ status: 401, message: "该模型不在白名单内" })
  assert.equal(responseObject.status, 404)
  assert.equal(responseObject.headers.get("x-magpie-sign-in"), "kept")
  const errorPayload = await responseObject.json()
  assert.equal(errorPayload.error.code, "model_not_found")
})

test("模型级英文 unauthorized 落 404 model_not_found，而非通用 upstream_error", async () => {
  assert.equal(isDefinitiveAuthRejection({ status: 401, message: "this model is unauthorized for your account" }), false)
  const responseObject = errorResponse({ status: 401, message: "this model is unauthorized for your account" })
  assert.equal(responseObject.status, 404)
  assert.equal(responseObject.headers.get("x-magpie-sign-in"), "kept")
  const errorPayload = await responseObject.json()
  assert.equal(errorPayload.error.code, "model_not_found")
})

test("406 模型级 unauthorized 同样落 404 + kept", async () => {
  const responseObject = errorResponse({ status: 406, message: "model unauthorized for this account" })
  assert.equal(responseObject.status, 404)
  assert.equal(responseObject.headers.get("x-magpie-sign-in"), "kept")
})

test("真鉴权过期仍判 expired 省 kept；406+01000002 仍 401（守卫回归）", async () => {
  assert.equal(isDefinitiveAuthRejection({ status: 401, message: "令牌已过期" }), true)
  const expiredResponse = errorResponse({ status: 401, message: "令牌已过期" })
  assert.equal(expiredResponse.status, 401)
  assert.equal(expiredResponse.headers.get("x-magpie-sign-in"), null)
  const authCodeResponse = errorResponse({ status: 406, code: "01000002", message: "鉴权失败" })
  assert.equal(authCodeResponse.status, 401)
  const authCodePayload = await authCodeResponse.json()
  assert.equal(authCodePayload.error.code, "session_expired")
})

test("粘贴令牌尾随字母词不污染 authorization（hello/123/token）", () => {
  const cleanToken = basicToken()
  for (const suffix of [" hello", " 123", " token"]) {
    const normalized = normalizeCredential(cleanToken + suffix)
    assert.equal(normalized.ok, true, `suffix ${suffix} 应被接受`)
    assert.equal(normalized.credential.authorization, cleanToken, `suffix ${suffix} 的 authorization 必须等于干净令牌`)
  }
})

test("干净令牌与跨行续接仍正常（往返校验回归）", () => {
  const cleanToken = basicToken()
  const direct = normalizeCredential(cleanToken)
  assert.equal(direct.ok, true)
  assert.equal(direct.credential.authorization, cleanToken)
  const payload = cleanToken.slice("Basic ".length)
  const splitIndex = Math.floor(payload.length / 2)
  const multiline = `Basic ${payload.slice(0, splitIndex)}\n${payload.slice(splitIndex)}`
  const joined = normalizeCredential(multiline)
  assert.equal(joined.ok, true)
  assert.equal(joined.credential.authorization, cleanToken)
})

test("排队中的排他任务对 abort 即时响应，且不破坏排他性", async () => {
  const exclusiveAuth = "Basic " + Buffer.from("pc:audit16exclusive:exclusive-secret", "utf8").toString("base64")
  let releaseFirstTurn
  const firstTurn = runAccountExclusive(exclusiveAuth, () => new Promise((resolveTurn) => { releaseFirstTurn = resolveTurn }))
  const abortController = new AbortController()
  const queuedTurn = runAccountExclusive(exclusiveAuth, async () => "queued-ran", abortController.signal)
  abortController.abort()
  const abortStart = Date.now()
  await assert.rejects(queuedTurn, (errorObject) => errorObject.name === "AbortError")
  assert.ok(Date.now() - abortStart < 200, "取消应在排队时即时生效，不等前序整轮")
  let thirdTurnRan = false
  const thirdTurn = runAccountExclusive(exclusiveAuth, async () => { thirdTurnRan = true })
  await new Promise((resolveTick) => setTimeout(resolveTick, 60))
  assert.equal(thirdTurnRan, false, "前序仍在跑时，后续任务不得抢先执行")
  releaseFirstTurn()
  await firstTurn
  await thirdTurn
  assert.equal(thirdTurnRan, true)
})
