import assert from "node:assert/strict"
import test from "node:test"

import { isDefinitiveAuthRejection } from "../src/api.mjs"
import { errorResponse } from "../src/errors.mjs"
import { fallbackModels, modelEntry } from "../src/models.mjs"
import { ensureUserId, primeUserId } from "../src/account.mjs"

test("裸 401 的模型级文案不判为登录过期", () => {
  assert.equal(
    isDefinitiveAuthRejection({ status: 401, message: "当前模型不支持" }),
    false,
  )
})

test("裸 401 的模型级文案落到 404 且保留登录态", async () => {
  const response = errorResponse({ status: 401, message: "当前模型不支持" })
  assert.equal(response.status, 404)
  assert.equal(response.headers.get("X-Magpie-Sign-In"), "kept")
})

test("真正鉴权失败的 401 仍判为登录过期", () => {
  assert.equal(
    isDefinitiveAuthRejection({ status: 401, message: "鉴权失败" }),
    true,
  )
  assert.equal(
    isDefinitiveAuthRejection({ status: 406, code: "01000002", message: "模型不支持" }),
    true,
  )
})

test("模型条目声明为付费额度", () => {
  for (const entry of Object.values(fallbackModels())) {
    assert.equal(entry.free, false)
  }
  assert.equal(modelEntry({ id: "a" }).free, false)
})

test("登录时预置的 userId 免去冷启动取值请求", async () => {
  const authorization = "Basic " + Buffer.from("cold:" + Date.now()).toString("base64")
  let upstreamCalls = 0
  primeUserId(authorization, "primed-user")
  const userId = await ensureUserId({
    authorization,
    fetchImpl: async () => {
      upstreamCalls += 1
      throw new Error("不该发出请求")
    },
  })
  assert.equal(userId, "primed-user")
  assert.equal(upstreamCalls, 0)
})
