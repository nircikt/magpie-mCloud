import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { diffContractTexts, extractContractText } from "./contract-lib.mjs"

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "..")
const baselinePath = join(repositoryRoot, "docs", "contract-baseline.txt")
const commandArguments = process.argv.slice(2)
const updateBaseline = commandArguments.includes("--update")
const executableArgument = commandArguments.find((argument) => !argument.startsWith("--"))

function executableCandidates() {
  const executableNames = process.platform === "win32" ? ["magpie.exe"] : ["magpie"]
  const pathDirectories = String(process.env.PATH || "").split(process.platform === "win32" ? ";" : ":")
  const candidates = []
  for (const directoryPath of pathDirectories) {
    if (!directoryPath) continue
    for (const executableName of executableNames) candidates.push(join(directoryPath, executableName))
  }
  return candidates
}

function resolvedExecutable() {
  if (executableArgument) return executableArgument
  if (process.env.MAGPIE_EXE) return process.env.MAGPIE_EXE
  return executableCandidates().find((executablePath) => existsSync(executablePath)) || ""
}

const executablePath = resolvedExecutable()
if (!executablePath || !existsSync(executablePath)) {
  console.error("找不到 magpie 可执行文件。传入路径，或设置 MAGPIE_EXE。")
  process.exit(2)
}

const contractText = extractContractText(readFileSync(executablePath))
if (!contractText) {
  console.error("没有从 magpie 可执行文件里提取到插件契约。")
  process.exit(2)
}

if (updateBaseline || !existsSync(baselinePath)) {
  mkdirSync(dirname(baselinePath), { recursive: true })
  writeFileSync(baselinePath, contractText)
  console.log(`${updateBaseline ? "已更新" : "已写入"}契约基线：${baselinePath}`)
  process.exit(0)
}

const previousText = readFileSync(baselinePath, "utf8")
const contractDiff = diffContractTexts(previousText, contractText)
if (!contractDiff.added.length && !contractDiff.removed.length) {
  console.log(`契约无变化（${contractDiff.currentLineCount} 行）`)
  process.exit(0)
}

console.log(`契约有变化：+${contractDiff.added.length} / -${contractDiff.removed.length}`)
for (const addedLine of contractDiff.added.slice(0, 40)) console.log("  +", addedLine.slice(0, 160))
for (const removedLine of contractDiff.removed.slice(0, 40)) console.log("  -", removedLine.slice(0, 160))
if (contractDiff.added.length > 40 || contractDiff.removed.length > 40) console.log("  …每类只列前 40 行")
console.log("确认无影响后再运行：node tools/contract-diff.mjs --update")
process.exit(1)
