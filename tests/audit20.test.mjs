import assert from "node:assert/strict"
import test from "node:test"

const { readSse } = await import("../src/protocol.mjs")
const encoder = new TextEncoder()

async function runWithChunks(wire, chunkBoundaries) {
  const bytes = encoder.encode(wire)
  const chunks = []
  let start = 0
  for (const boundary of [...chunkBoundaries, bytes.length]) {
    if (boundary > start) chunks.push(bytes.slice(start, boundary))
    start = boundary
  }
  let chunkIndex = 0
  const body = new ReadableStream({
    pull(controller) {
      if (chunkIndex < chunks.length) { controller.enqueue(chunks[chunkIndex]); chunkIndex++; return }
      controller.close()
    },
  })
  const received = []
  const outcome = await readSse(body, (payload) => received.push(payload), {
    idleMs: 5000,
    isFinishPayload: (payload) => payload === "[DONE]",
    renewsIdle: () => true,
  })
  return { received, finished: outcome.finished }
}

function splitBetweenCrAndLf(wire) {
  const boundaries = []
  let searchFrom = 0
  for (;;) {
    const crIndex = wire.indexOf("\r\n", searchFrom)
    if (crIndex < 0) break
    boundaries.push(encoder.encode(wire.slice(0, crIndex + 1)).length)
    searchFrom = crIndex + 2
  }
  return boundaries
}

function splitAfterEveryLf(wire) {
  const boundaries = []
  let searchFrom = 0
  for (;;) {
    const lfIndex = wire.indexOf("\n", searchFrom)
    if (lfIndex < 0) break
    boundaries.push(encoder.encode(wire.slice(0, lfIndex + 1)).length)
    searchFrom = lfIndex + 1
  }
  return boundaries
}

test("B1：CRLF 在 CR 与 LF 之间被网络分块切开时多行 data 不拆散", async () => {
  const wire = "data: A\r\ndata: B\r\n\r\ndata: [DONE]\r\n\r\n"
  const result = await runWithChunks(wire, splitBetweenCrAndLf(wire))
  assert.deepEqual(result.received, ["A\nB", "[DONE]"])
  assert.equal(result.finished, true)
})

test("B1：CRLF 单块完整到达时行为一致", async () => {
  const wire = "data: A\r\ndata: B\r\n\r\ndata: [DONE]\r\n\r\n"
  const result = await runWithChunks(wire, [])
  assert.deepEqual(result.received, ["A\nB", "[DONE]"])
  assert.equal(result.finished, true)
})

test("B1：LF-only 在每个 LF 后切块时多行 data 不拆散", async () => {
  const wire = "data: A\ndata: B\n\ndata: [DONE]\n\n"
  const result = await runWithChunks(wire, splitAfterEveryLf(wire))
  assert.deepEqual(result.received, ["A\nB", "[DONE]"])
  assert.equal(result.finished, true)
})

test("B1：CR-only 单块时多行 data 正确拼接", async () => {
  const wire = "data: A\rdata: B\r\rdata: [DONE]\r\r"
  const result = await runWithChunks(wire, [])
  assert.deepEqual(result.received, ["A\nB", "[DONE]"])
  assert.equal(result.finished, true)
})

test("B1：三个事件 CRLF 跨分块各自完整", async () => {
  const wire = "data: X\r\n\r\ndata: Y\r\ndata: Z\r\n\r\ndata: [DONE]\r\n\r\n"
  const result = await runWithChunks(wire, splitBetweenCrAndLf(wire))
  assert.deepEqual(result.received, ["X", "Y\nZ", "[DONE]"])
  assert.equal(result.finished, true)
})

test("B1：无收尾帧时 finished 为 false", async () => {
  const wire = "data: A\r\ndata: B\r\n\r\n"
  const result = await runWithChunks(wire, splitBetweenCrAndLf(wire))
  assert.deepEqual(result.received, ["A\nB"])
  assert.equal(result.finished, false)
})
