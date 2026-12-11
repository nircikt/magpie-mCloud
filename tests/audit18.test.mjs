import assert from "node:assert/strict"
import test from "node:test"
import { cpSync, mkdtempSync, rmSync, readFileSync, writeFileSync, appendFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")

function withRepositoryCopy(callback) {
  const copyRoot = mkdtempSync(path.join(tmpdir(), "mcloud-audit18-"))
  try {
    cpSync(repositoryRoot, copyRoot, { recursive: true, filter: (sourcePath) => path.basename(sourcePath) !== ".git" })
    callback(copyRoot)
  } finally {
    rmSync(copyRoot, { recursive: true, force: true })
  }
}

function runTool(copyRoot, toolRelativePath) {
  return spawnSync(process.execPath, [toolRelativePath], { cwd: copyRoot, encoding: "utf8" })
}

function appendToSource(copyRoot, injectionLine) {
  appendFileSync(path.join(copyRoot, "src", "models.mjs"), `\n${injectionLine}\n`, "utf8")
}

test("gen-package 保留现有版本且描述为四条登录路", () => {
  withRepositoryCopy((copyRoot) => {
    const manifestPath = path.join(copyRoot, "package.json")
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
    manifest.version = "9.9.9"
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8")
    const generation = runTool(copyRoot, "tools/gen-package.mjs")
    assert.equal(generation.status, 0, generation.stderr)
    const regenerated = JSON.parse(readFileSync(manifestPath, "utf8"))
    assert.equal(regenerated.version, "9.9.9")
    assert.match(regenerated.description, /四条登录路/)
  })
})

test("命名门抓住多参箭头短名", () => {
  withRepositoryCopy((copyRoot) => {
    appendToSource(copyRoot, "export const pairSum = (a, b) => a + b")
    const checkResult = runTool(copyRoot, "tools/check.mjs")
    assert.equal(checkResult.status, 1)
    assert.match(checkResult.stdout, /过短的名称/)
  })
})

test("命名门抓住解构短名", () => {
  withRepositoryCopy((copyRoot) => {
    appendToSource(copyRoot, "export const pickQ = ({ q }) => q")
    const checkResult = runTool(copyRoot, "tools/check.mjs")
    assert.equal(checkResult.status, 1)
    assert.match(checkResult.stdout, /过短的名称/)
  })
})

test("命名门不误判解构重命名的属性键", () => {
  withRepositoryCopy((copyRoot) => {
    appendToSource(copyRoot, "export function renamedEntry({ id: modelId }) { return modelId }")
    const checkResult = runTool(copyRoot, "tools/check.mjs")
    assert.equal(checkResult.status, 0, checkResult.stdout)
  })
})

test("端口文件门抓住 src 内写文件", () => {
  withRepositoryCopy((copyRoot) => {
    appendToSource(copyRoot, 'const portFileProbe = "writeFileSync"')
    const checkResult = runTool(copyRoot, "tools/check.mjs")
    assert.equal(checkResult.status, 1)
    assert.match(checkResult.stdout, /writeFileSync/)
  })
})

test("注释门不误判含转义双斜杠的正则字面量", () => {
  withRepositoryCopy((copyRoot) => {
    appendToSource(copyRoot, "export const slashPattern = /\\/\\//")
    const checkResult = runTool(copyRoot, "tools/check.mjs")
    assert.equal(checkResult.status, 0, checkResult.stdout)
  })
})

test("注释门仍抓住真实行尾注释", () => {
  withRepositoryCopy((copyRoot) => {
    appendToSource(copyRoot, "export const commentedValue = 1 // trailing note")
    const checkResult = runTool(copyRoot, "tools/check.mjs")
    assert.equal(checkResult.status, 1)
    assert.match(checkResult.stdout, /行尾有行注释/)
  })
})

test("令牌门抓住小写 basic 关键词", () => {
  withRepositoryCopy((copyRoot) => {
    appendToSource(copyRoot, `export const leakedToken = "basic ${"A".repeat(64)}"`)
    const checkResult = runTool(copyRoot, "tools/check.mjs")
    assert.equal(checkResult.status, 1)
    assert.match(checkResult.stdout, /真实令牌/)
  })
})

test("错误码门抓住连字符字面量码", () => {
  withRepositoryCopy((copyRoot) => {
    appendToSource(copyRoot, 'export const badCodeShape = { code: "upstream-timeout" }')
    const checkResult = runTool(copyRoot, "tools/check.mjs")
    assert.equal(checkResult.status, 1)
    assert.match(checkResult.stdout, /upstream-timeout/)
  })
})
