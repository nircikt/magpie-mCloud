import assert from "node:assert/strict"
import test from "node:test"

import { CODES, errorResponse, jsonError, notImplemented } from "../src/errors.mjs"

async function bodyOf(responseObject) {
  return responseObject.json()
}

test("鉴权：406 + 01000002 必须是 401（当成上游故障就会一直重试）", async () => {
  const responseObject = errorResponse({ status: 406, code: "01000002", message: "鉴权失败" })
  assert.equal(responseObject.status, 401)
  assert.equal((await bodyOf(responseObject)).error.code, CODES.sessionExpired)
})

test("鉴权：只有文案也要认", async () => {
  assert.equal(errorResponse({ status: 406, message: "鉴权失败" }).status, 401)
  assert.equal(errorResponse({ status: 500, message: "token 已过期，请重新登录" }).status, 500)
  assert.equal(errorResponse({ status: 500, message: "token 已过期，请重新登录" }).headers.get("X-Magpie-Sign-In"), "kept")
  assert.equal(errorResponse({ code: "01000002", message: "鉴权失败" }).status, 401)
  assert.equal(errorResponse({ status: 403, message: "模型未开通" }).status, 403)
  assert.equal(errorResponse({ status: 403, message: "模型未开通" }).headers.get("X-Magpie-Sign-In"), "kept")
})

test("超长：10030301 / 文案 → 400 context_length_exceeded", async () => {
  const responseObject = errorResponse({ status: 200, code: "10030301", message: "文本输入内容已超最大字符限制" })
  assert.equal(responseObject.status, 400)
  const bodyObject = await bodyOf(responseObject)
  assert.equal(bodyObject.error.code, CODES.contextLengthExceeded)
  assert.match(bodyObject.error.message, /上限/)
})

test("模型不可用 → 404（换模型才有救）", async () => {
  const responseObject = errorResponse({ status: 200, code: "01000001", message: "参数错误" })
  assert.equal(responseObject.status, 404)
  assert.equal((await bodyOf(responseObject)).error.code, CODES.modelNotFound)
})

test("400 里出现 token 字样不等于要重新登录", async () => {
  const responseObject = errorResponse({ status: 400, message: "invalid token count" })
  assert.equal(responseObject.status, 400)
  assert.equal((await bodyOf(responseObject)).error.code, CODES.invalidRequest)
})

test("限流 / 不可用 / 超时 各有各的码", async () => {
  assert.equal((await bodyOf(errorResponse({ status: 429, message: "x" }))).error.code, CODES.rateLimited)
  assert.equal((await bodyOf(errorResponse({ status: 503, message: "x" }))).error.code, CODES.upstreamUnavailable)
  assert.equal((await bodyOf(errorResponse({ status: 504, message: "x" }))).error.code, CODES.upstreamTimeout)
})

test("连接层断线报 503 且保留账号，不误判为令牌失效", async () => {
  const responseObject = errorResponse(new Error("socket hang up"))
  assert.equal(responseObject.status, 503)
  assert.equal(responseObject.headers.get("X-Magpie-Sign-In"), "kept")
  assert.equal((await bodyOf(responseObject)).error.code, CODES.upstreamUnavailable)
})

test("额度耗尽 → 429 + 命中词 + Retry-After（网关不再重试）", async () => {
  const responseObject = errorResponse({ status: 502, message: "本月 Token 额度已用完" })
  assert.equal(responseObject.status, 429)
  assert.equal(responseObject.headers.get("Retry-After"), "60")
  const bodyObject = await bodyOf(responseObject)
  assert.match(bodyObject.error.message, /余额/)
  assert.match(bodyObject.error.message, /余额不足/)
  assert.equal(bodyObject.error.code, CODES.insufficientQuota)
})

test("用户取消 → 499，不算上游故障", async () => {
  const abortError = new Error("This operation was aborted")
  abortError.name = "AbortError"
  const responseObject = errorResponse(abortError)
  assert.equal(responseObject.status, 499)
  assert.equal((await bodyOf(responseObject)).error.code, CODES.requestCancelled)
})

test("功能推荐卡片 → 400 invalid_request，宿主不重试", async () => {
  const responseObject = errorResponse({ message: "上游返回了功能推荐卡片" })
  const errorBody = await bodyOf(responseObject)
  assert.equal(responseObject.status, 400)
  assert.equal(errorBody.error.code, CODES.invalidRequest)
  assert.match(errorBody.error.message, /推荐卡片/)
})

test("jsonError / notImplemented 形状正确", async () => {
  const jsonErrorResponse = jsonError(401, "没有令牌", CODES.signInRequired)
  assert.equal(jsonErrorResponse.status, 401)
  assert.equal((await bodyOf(jsonErrorResponse)).error.type, "authentication_error")
  const unsupportedResponse = notImplemented("/embeddings")
  assert.equal(unsupportedResponse.status, 501)
  assert.match((await bodyOf(unsupportedResponse)).error.message, /只提供/)
})

test("图片分辨率过小 → 400，不当 502 重试", () => {
  const responseObject = errorResponse({ message: "图片分辨率过小，无法处理", status: 502, code: "upstream_error" })
  assert.equal(responseObject.status, 400)
  return responseObject.json().then((bodyObject) => {
    assert.equal(bodyObject.error.code, "invalid_request")
  })
})

test("图片格式不支持 → 400，交给用户换图，不当 502", () => {
  const responseObject = errorResponse({ message: "当前图片格式不支持处理，请重新选择图片", status: 502, code: "upstream_error" })
  assert.equal(responseObject.status, 400)
  return responseObject.json().then((bodyObject) => {
    assert.equal(bodyObject.error.code, "invalid_request")
    assert.match(bodyObject.error.message, /图片/)
  })
})
