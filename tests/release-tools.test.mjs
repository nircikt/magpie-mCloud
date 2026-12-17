import assert from "node:assert/strict"
import test from "node:test"

import { diffContractTexts, extractContractText } from "../tools/contract-lib.mjs"
import { pluginListEntry, providerRow } from "../tools/release-lib.mjs"

test("contract extraction keeps section text and ignores binary noise", () => {
  const binaryBuffer = Buffer.from(
    "\u0000\u0001// ---- plugin contract ----\r\nconst answer = 1\r\n\u0002\u0003" +
      "// ---- auth contract ----\r\nconst token = 2\r\n",
    "latin1",
  )
  const contractText = extractContractText(binaryBuffer)
  assert.match(contractText, /plugin contract/)
  assert.match(contractText, /auth contract/)
  assert.match(contractText, /const answer = 1/)
})

test("contract diff reports added and removed lines", () => {
  const diff = diffContractTexts("same\nold\n", "same\nnew\n")
  assert.deepEqual(diff.added, ["new"])
  assert.deepEqual(diff.removed, ["old"])
})

test("plugin list parser reads spec state and version", () => {
  const entry = pluginListEntry("> github:nircikt/magpie-mCloud#4dce37c (magpie-mCloud 0.5.7)  on", "magpie-mCloud")
  assert.equal(entry.specText, "github:nircikt/magpie-mCloud#4dce37c")
  assert.equal(entry.version, "0.5.7")
  assert.equal(entry.enabled, true)
})

test("provider row parser finds the live provider state", () => {
  const row = providerRow("  mcloud (移动云盘灵犀, 13 models)  signed in\n  other (x) switched off", "mcloud")
  assert.match(row, /signed in/)
})
