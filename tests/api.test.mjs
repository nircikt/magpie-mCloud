import assert from "node:assert/strict"
import test from "node:test"
import { headTimeoutMs, postChat, postJson, positiveMs } from "../src/api.mjs"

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

test("postJson 响应头超时回 504，外层取消优先于超时", async () => {
  const originalTimeout = process.env.MCLOUD_HEAD_TIMEOUT_MS
  process.env.MCLOUD_HEAD_TIMEOUT_MS = "40"
  let aborted = false
  const stalledFetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        aborted = true
        const abortedError = new Error("aborted")
        abortedError.name = "AbortError"
        reject(abortedError)
      })
    })
  try {
    await assert.rejects(
      () => postJson("http://127.0.0.1:1/test", { authorization: "Basic test", fetchImpl: stalledFetch }),
      (caughtError) => caughtError.status === 504 && caughtError.code === "upstream_timeout",
    )
    assert.equal(aborted, true)
    const abortController = new AbortController()
    const cancelledPromise = postJson("http://127.0.0.1:1/test", {
      authorization: "Basic test",
      fetchImpl: stalledFetch,
      signal: abortController.signal,
    })
    abortController.abort()
    await assert.rejects(cancelledPromise, (caughtError) => caughtError.name === "AbortError")
  } finally {
    if (originalTimeout === undefined) delete process.env.MCLOUD_HEAD_TIMEOUT_MS
    else process.env.MCLOUD_HEAD_TIMEOUT_MS = originalTimeout
  }
})
