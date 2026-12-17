import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

import { pluginListEntry, providerRow } from "./release-lib.mjs"

const repositoryRoot = resolve(process.argv[2] || process.cwd())
const specNeedle = process.argv[3] || "magpie-mCloud"
const providerId = process.argv[4] || "mcloud"
const failures = []

function passed(message) {
  console.log("  ok   " + message)
}

function failed(message) {
  failures.push(message)
  console.log("  FAIL " + message)
}

function checked(condition, message) {
  if (condition) passed(message)
  else failed(message)
}

function run(command, argumentsList, options = {}) {
  return execFileSync(command, argumentsList, { cwd: repositoryRoot, encoding: "utf8", ...options }).trim()
}

console.log("== repository ==")
const workingTreeText = run("git", ["status", "--porcelain"])
checked(workingTreeText === "", workingTreeText === "" ? "工作区干净" : "工作区有未提交改动")
const localHead = run("git", ["rev-parse", "HEAD"])
const remoteLine = run("git", ["ls-remote", "origin", "refs/heads/master"])
const remoteHead = remoteLine.split(/\s+/)[0] || ""
checked(remoteHead === localHead, `GitHub master ${remoteHead.slice(0, 7)} == 本地 ${localHead.slice(0, 7)}`)
const packageJson = JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8"))
passed(`本地版本 ${packageJson.version}`)

console.log("== magpie ==")
const pluginEntry = pluginListEntry(run("magpie", ["plugin", "list"]), specNeedle)
checked(Boolean(pluginEntry), pluginEntry ? `插件已注册：${pluginEntry.entryLine}` : `插件未注册：${specNeedle}`)
if (pluginEntry) {
  checked(pluginEntry.enabled, "插件已启用")
  checked(pluginEntry.specText.includes(localHead.slice(0, 7)), `插件 spec 指向 ${localHead.slice(0, 7)}`)
  checked(pluginEntry.version === packageJson.version, `Magpie 显示版本 ${pluginEntry.version || "未知"}`)
}
const installedPackagePath = join(homedir(), ".config", "magpie", "plugins", "node_modules", "magpie-mCloud", "package.json")
if (existsSync(installedPackagePath)) {
  const installedPackage = JSON.parse(readFileSync(installedPackagePath, "utf8"))
  checked(installedPackage.version === packageJson.version, `安装目录版本 ${installedPackage.version}`)
} else {
  failed(`找不到安装目录：${installedPackagePath}`)
}
const providerLine = providerRow(run("magpie", ["providers"]), providerId)
checked(Boolean(providerLine) && !/switched off/i.test(providerLine), providerLine ? `provider 已开启：${providerLine}` : `provider 没有开启：${providerId}`)

console.log(`\nRESULT: ${failures.length} fail`)
process.exit(failures.length ? 1 : 0)
