import assert from "node:assert/strict"
import test, { after } from "node:test"

import { basicToken, startFakeUpstream } from "./helpers/fake-upstream.mjs"

const fakeUpstream = await startFakeUpstream()
after(() => {
  fakeUpstream.close()
})
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url

const { LingxiPlugin } = await import("../index.mjs")
const hooks = await LingxiPlugin({})

test("启发式过期但上游仍认：loader 放行、usage 不标 expired", async () => {
  const staleToken = basicToken({ secret: "stale-but-alive", expiresAt: Date.now() - 60_000 })
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: staleToken }))
  const response = await loader.fetch(`${loader.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "huoshan_deepseek_v4_1_flash", stream: false, messages: [{ role: "user", content: "你好" }] }),
  })
  assert.equal(response.status, 200, "上游 getUser 通过就不该凭启发式时间戳判死")
  const usage = await hooks.auth.usage(async () => ({ type: "api", key: staleToken }))
  assert.equal(usage.signIn, "kept")
})

test("凭据形状坏掉：usage 标 kept 而不是粘性 expired", async () => {
  const usage = await hooks.auth.usage(async () => ({ type: "api", key: "这不是令牌" }))
  assert.equal(usage.signIn, "kept")
  assert.match(usage.error, /认不出/)
})

test("真的没登录：usage 才标 expired", async () => {
  const usage = await hooks.auth.usage(async () => null)
  assert.equal(usage.signIn, "expired")
})