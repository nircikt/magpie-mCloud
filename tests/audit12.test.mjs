import assert from "node:assert/strict"
import test, { after } from "node:test"

import { basicToken, frame, startFakeUpstream, stopFrame } from "./helpers/fake-upstream.mjs"

const fakeUpstream = await startFakeUpstream()
after(() => fakeUpstream.close())
process.env.MCLOUD_AI_BASE = fakeUpstream.url
process.env.MCLOUD_USER_BASE = fakeUpstream.url
process.env.MCLOUD_BENEFIT_BASE = fakeUpstream.url
process.env.MCLOUD_PERSONAL_BASE = fakeUpstream.url

const { parseBasic } = await import("../src/credential.mjs")
const { credentialFromBasicText, CREDENTIAL_BASE64_PATTERN } = await import("../src/page-probe.mjs")
const { notImplemented } = await import("../src/errors.mjs")
const { surrogateSafeHeadEnd, surrogateSafeTailStart } = await import("../src/prompt.mjs")
const { fallbackModels } = await import("../src/models.mjs")
const { formatTokens } = await import("../src/usage.mjs")
const { runTurn } = await import("../src/chat.mjs")
const { ensureUserId, cachedModelInputLimit, runAccountExclusive } = await import("../src/account.mjs")
const realFetch = globalThis.fetch

const MARKER_CLOSE = "<" + "/tool_call>"
const MARKER_OPEN = "<tool_call>"
const goodCall = (toolName, pathValue) =>
  `${MARKER_OPEN}${JSON.stringify({ name: toolName, arguments: { path: pathValue } })}${MARKER_CLOSE}`

const READ_TOOL = {
  type: "function",
  function: {
    name: "read_file",
    description: "read a file",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
}

const TOKEN = basicToken({ phone: "{{PHONE_cj7k2m9p}}", secret: "{{SECRET_cj7k2m9p}}" })
const SSE_HEADER = { "content-type": "text/event-stream; charset=utf-8" }

test("parseBasic skips a prose Basic line and reads the token on a later line", () => {
  const tokenPayload = Buffer.from("mobile:{{PHONE_cj7k2m9p}}:secrettoken123456").toString("base64")
  const pastedText = `Basic abc\nBasic ${tokenPayload}`
  const parsedCredential = parseBasic(pastedText)
  assert.ok(parsedCredential, "the later valid line must win")
  assert.equal(parsedCredential.account, "{{PHONE_cj7k2m9p}}")
  assert.equal(parsedCredential.token, "secrettoken123456")
})

test("parseBasic still joins a folded token whose first segment is short", () => {
  const fullPayload = Buffer.from("mobile:{{PHONE_cj7k2m9p}}:{{SECRET_cj7k2m9p}}").toString("base64")
  const foldedText = `Basic ${fullPayload.slice(0, 12)}\n${fullPayload.slice(12)}`
  const parsedCredential = parseBasic(foldedText)
  assert.ok(parsedCredential, "the folded payload must join")
  assert.equal(parsedCredential.account, "{{PHONE_cj7k2m9p}}")
})

test("credentialFromBasicText rejects a candidate whose token segment is empty", () => {
  const emptyTokenPayload = Buffer.from("mobile:{{PHONE_cj7k2m9p}}:").toString("base64")
  assert.equal(credentialFromBasicText(`Basic ${emptyTokenPayload}`), null)
})

test("credentialFromBasicText keeps a candidate with a real token", () => {
  const fakePhone = ["138", "1234", "5678"].join("")
  const realPayload = Buffer.from(`mobile:${fakePhone}:{{SECRET_cj7k2m9p}}`).toString("base64")
  const candidate = credentialFromBasicText(`Basic ${realPayload}`)
  assert.ok(candidate)
  assert.equal(candidate.phone, fakePhone)
})

test("CREDENTIAL_BASE64_PATTERN accepts long payloads up to 4000 chars", () => {
  assert.equal(CREDENTIAL_BASE64_PATTERN.test("A".repeat(500)), true)
  assert.equal(CREDENTIAL_BASE64_PATTERN.test("A".repeat(4000)), true)
  assert.equal(CREDENTIAL_BASE64_PATTERN.test("A".repeat(4001)), false)
})

test("notImplemented keeps the sign-in header", () => {
  const errorResponse = notImplemented("/foo")
  assert.equal(errorResponse.status, 501)
  assert.equal(errorResponse.headers.get("X-Magpie-Sign-In"), "kept")
})

test("surrogateSafeHeadEnd backs off a cut that lands on a high surrogate", () => {
  const emojiText = "a😀b"
  assert.equal(surrogateSafeHeadEnd(emojiText, 2), 1)
  assert.equal(surrogateSafeHeadEnd(emojiText, 3), 3)
  assert.equal(surrogateSafeHeadEnd("abc", 2), 2)
  const pairedText = "😀".repeat(50)
  assert.equal(surrogateSafeHeadEnd(pairedText, 51) % 2, 0)
})

test("surrogateSafeTailStart skips a cut that lands on a low surrogate", () => {
  const emojiText = "a😀b"
  assert.equal(surrogateSafeTailStart(emojiText, 2), 3)
  assert.equal(surrogateSafeTailStart(emojiText, 1), 1)
  assert.equal(surrogateSafeTailStart("abc", 1), 1)
})

test("fallback flash carries no thinking variants and a thinking model still does", () => {
  const catalog = fallbackModels()
  assert.deepEqual(catalog["huoshan_deepseek_v4_1_flash"].variants, {})
  assert.equal(catalog["huoshan_deepseek_v4_1_flash"].capabilities.reasoning, false)
  assert.ok(catalog["blian_qwen38_max"].variants.high)
})

test("formatTokens caps negative magnitude and rejects non numeric shapes", () => {
  assert.equal(formatTokens(-1e12), "-9999+亿")
  assert.equal(formatTokens(-5e4), "-5万")
  assert.equal(formatTokens([]), "--")
  assert.equal(formatTokens(true), "--")
  assert.equal(formatTokens({}), "--")
  assert.equal(formatTokens(0), "0")
  assert.equal(formatTokens(1e8), "1亿")
})

test("a rejected-only turn returns after one upstream call", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, SSE_HEADER)
    responseObject.write(frame(goodCall("undeclared_tool", "a.txt")))
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const chatCountBefore = fakeUpstream.chats().length
  const turnResult = await runTurn({
    authorization: TOKEN,
    userId: "u-audit12",
    messages: [{ role: "user", content: "read it" }],
    tools: [READ_TOOL],
    fetchImpl: realFetch,
  })
  assert.equal(fakeUpstream.chats().length - chatCountBefore, 1, "a deterministic rejection must not burn retries")
  assert.equal(turnResult.toolCalls.length, 0)
  assert.equal(turnResult.rejected.length, 1)
})

test("a reasoning-only turn is not judged empty and reports the model", async () => {
  fakeUpstream.setChatHandler((_requestBody, _requestObject, responseObject) => {
    responseObject.writeHead(200, SSE_HEADER)
    responseObject.write(frame("", { reasoningContent: "thinking hard", modelType: "blian_qwen38_max" }))
    responseObject.write(stopFrame())
    responseObject.end()
  })
  const chatCountBefore = fakeUpstream.chats().length
  let seenModel = ""
  const turnResult = await runTurn({
    authorization: TOKEN,
    userId: "u-audit12",
    messages: [{ role: "user", content: "think" }],
    tools: [],
    fetchImpl: realFetch,
    onModel: (realModel) => {
      seenModel = realModel
    },
  })
  assert.equal(fakeUpstream.chats().length - chatCountBefore, 1, "reasoning content must not trigger empty retries")
  assert.ok(turnResult.reasoning.includes("thinking hard"))
  assert.equal(turnResult.text, "")
  assert.ok(!turnResult.error)
  assert.equal(seenModel, "blian_qwen38_max")
  assert.equal(turnResult.model, "blian_qwen38_max")
})

test("ensureUserId shares one fetch across concurrent cold-start callers", async () => {
  const coldToken = basicToken({ phone: "{{PHONE_za8w3n5q}}", secret: "{{SECRET_za8w3n5q}}" })
  const userCallsBefore = fakeUpstream.requests.filter((requestRecord) => requestRecord.path === "/user/getUser").length
  const resolvedIds = await Promise.all(
    Array.from({ length: 5 }, () => ensureUserId({ authorization: coldToken, fetchImpl: realFetch })),
  )
  const userCallsAfter = fakeUpstream.requests.filter((requestRecord) => requestRecord.path === "/user/getUser").length
  assert.equal(userCallsAfter - userCallsBefore, 1, "single-flight must collapse the cold-start fetches")
  for (const resolvedId of resolvedIds) assert.equal(resolvedId, "u-test-1")
})

test("cachedModelInputLimit reads the last known value after the cache expires", () => {
  const staleToken = "audit12-stale-token"
  const accountState = globalThis.__magpieMcloudAccountState
  accountState.configCache.set(staleToken, {
    cachedAt: Date.now() - 6 * 60_000,
    value: [{ code: "model-stale", inputLimit: 40000 }],
  })
  assert.equal(cachedModelInputLimit({ authorization: staleToken, modelType: "model-stale" }), 40000)
  assert.equal(cachedModelInputLimit({ authorization: staleToken, modelType: "missing" }), 0)
  accountState.configCache.delete(staleToken)
})

test("runAccountExclusive skips a task whose signal is already aborted", async () => {
  const abortController = new AbortController()
  abortController.abort()
  let taskRan = false
  await assert.rejects(
    () => runAccountExclusive("audit12-cancel", () => { taskRan = true; return "done" }, abortController.signal),
    (caughtError) => caughtError.name === "AbortError",
  )
  assert.equal(taskRan, false)
})

test("runAccountExclusive runs a task with no signal", async () => {
  const taskResult = await runAccountExclusive("audit12-ok", () => "done")
  assert.equal(taskResult, "done")
})

test("a cancelled queued task does not execute when its turn comes", async () => {
  let releaseFirstTask
  let signalFirstStarted
  const firstStarted = new Promise((resolveStarted) => { signalFirstStarted = resolveStarted })
  const firstTask = runAccountExclusive("audit12-queue", () => {
    signalFirstStarted()
    return new Promise((resolveFirst) => { releaseFirstTask = resolveFirst })
  })
  await firstStarted
  const secondController = new AbortController()
  const secondTask = runAccountExclusive("audit12-queue", () => { throw new Error("must not run") }, secondController.signal)
  secondController.abort()
  releaseFirstTask("first-done")
  await assert.rejects(() => secondTask, (caughtError) => caughtError.name === "AbortError")
  assert.equal(await firstTask, "first-done")
})