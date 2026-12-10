import assert from "node:assert/strict"
import test from "node:test"
import { headTimeoutMs, postChat, positiveMs } from "../src/api.mjs"

test("正毫秒读取：空串和零值都回退", () => {
  assert.equal(positiveMs("", 30_000), 30_000)
  assert.equal(positiveMs("0", 30_000), 30_000)
  assert.equal(positiveMs("-1", 30_000), 30_000)
  assert.equal(positiveMs("25", 30_000), 25)
})

test("postChat 响应头超时回 504，真正 abort 底层请求", async () => {
  const originalTimeout = process.env.MCLOUD_HEAD_TIMEOUT_MS
  process.env.MCLOUD_HEAD_TIMEOUT_MS = "30"
  let aborted = false
  const stalledFetch = (_url, init) =>
    new Promise(() => {
      init.signal.addEventListener("abort", () => {
        aborted = true
      })
    })
  try {
    assert.equal(headTimeoutMs(), 30)
    await assert.rejects(
      () => postChat({ authorization: "Basic test", userId: "u-1", dialogue: "hi", fetchImpl: stalledFetch }),
      (caughtError) => caughtError.status === 504 && caughtError.code === "upstream_timeout",
    )
    assert.equal(aborted, true)
  } finally {
    if (originalTimeout === undefined) delete process.env.MCLOUD_HEAD_TIMEOUT_MS
    else process.env.MCLOUD_HEAD_TIMEOUT_MS = originalTimeout
  }
})
