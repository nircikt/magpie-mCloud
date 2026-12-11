import assert from "node:assert/strict"
import test from "node:test"

import { normalizeCredential } from "../src/credential.mjs"

const wrapSecret = "S".repeat(80)
const wrapDecoded = `mobile:13800138000:${wrapSecret}`
const wrapBase64 = Buffer.from(wrapDecoded, "utf8").toString("base64")
const wrapBasic = `Basic ${wrapBase64}`

const cleanDecoded = "mobile:13800138000:abc123def456"
const cleanBase64 = Buffer.from(cleanDecoded, "utf8").toString("base64")
const cleanBasic = `Basic ${cleanBase64}`

test("对齐折行 64 宽还原全量令牌", () => {
  const wrapped = `Basic ${wrapBase64.slice(0, 64)}\n${wrapBase64.slice(64)}`
  const parsed = normalizeCredential(wrapped)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.credential.token, wrapSecret)
  assert.equal(parsed.credential.authorization, wrapBasic)
})

test("对齐折行 76 宽还原全量令牌", () => {
  const wrapped = `Basic ${wrapBase64.slice(0, 76)}\n${wrapBase64.slice(76)}`
  const parsed = normalizeCredential(wrapped)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.credential.token, wrapSecret)
  assert.equal(parsed.credential.authorization, wrapBasic)
})

test("非对齐折行仍还原全量令牌", () => {
  const wrapped = `Basic ${wrapBase64.slice(0, 65)}\n${wrapBase64.slice(65)}`
  const parsed = normalizeCredential(wrapped)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.credential.token, wrapSecret)
})

test("同行第二个 Basic 在首个无效时仍被解析", () => {
  const pasted = `Basic Z2FyYmFnZQ== ${cleanBasic}`
  const parsed = normalizeCredential(pasted)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.credential.authorization, cleanBasic)
})

test("Basic 独占一行载荷在下一行仍被解析", () => {
  const parsed = normalizeCredential(`Authorization: Basic\n${cleanBase64}`)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.credential.authorization, cleanBasic)
})

test("同行尾随字母词不污染令牌", () => {
  for (const trailingWord of ["hello", "123", "token"]) {
    const parsed = normalizeCredential(`${cleanBasic} ${trailingWord}`)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.credential.authorization, cleanBasic)
  }
})

test("下一行尾随字母词不污染令牌", () => {
  const parsed = normalizeCredential(`${cleanBasic}\nhello`)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.credential.authorization, cleanBasic)
})

test("同行两条合法凭据取第一条", () => {
  const secondDecoded = "mobile:13800138000:second-secret"
  const secondBasic = `Basic ${Buffer.from(secondDecoded, "utf8").toString("base64")}`
  const parsed = normalizeCredential(`${cleanBasic} ${secondBasic}`)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.credential.authorization, cleanBasic)
})

test("完整令牌后跟无关带 padding 行仍取干净令牌", () => {
  const unrelatedLine = Buffer.from("unrelated!", "utf8").toString("base64")
  const parsed = normalizeCredential(`${cleanBasic}\n${unrelatedLine}`)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.credential.authorization, cleanBasic)
})

test("抓包文本包裹仍取干净令牌", () => {
  const parsed = normalizeCredential(`curl -H 'authorization: ${cleanBasic}' https://ai.yun.139.com`)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.credential.authorization, cleanBasic)
})
