import fileSystem from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const REPOSITORY_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const { ICON: iconDataUri } = await import(pathToFileURL(path.join(REPOSITORY_ROOT, "src", "icon.mjs")).href)

const manifestPath = path.join(REPOSITORY_ROOT, "package.json")
let manifestVersion = "0.4.8"
try {
  const existingManifest = JSON.parse(fileSystem.readFileSync(manifestPath, "utf8"))
  if (typeof existingManifest.version === "string" && existingManifest.version.trim()) manifestVersion = existingManifest.version.trim()
} catch {}

const packageManifest = {
  name: "magpie-mCloud",
  version: manifestVersion,
  description:
    "magpie provider for 中国移动云盘「灵犀」AI：浏览器、App 扫码、手机号+短信、粘贴令牌四条登录路；流式对话、深度思考/联网开关、工具调用（提示词约定 + 标准 tool_calls）。",
  type: "module",
  main: "./index.mjs",
  exports: "./index.mjs",
  files: ["index.mjs", "src/", "tools/", "docs/", "README.md", "CHANGELOG.md", "LICENSE"],
  keywords: [
    "magpie",
    "magpie-plugin",
    "opencode",
    "opencode-plugin",
    "opencode-auth",
    "provider",
    "yun139",
    "mcloud",
    "lingxi",
    "灵犀",
    "移动云盘",
  ],
  license: "MIT",
  engines: { node: "^22.19.0 || >=24.0.0" },
  magpie: { name: "移动云盘灵犀", icon: iconDataUri, maxConcurrency: 4 },
  scripts: { test: "node --test", check: "node tools/check.mjs" },
  repository: { type: "git", url: "git+https://github.com/nircikt/magpie-mCloud.git" },
}

fileSystem.writeFileSync(path.join(REPOSITORY_ROOT, "package.json"), JSON.stringify(packageManifest, null, 2) + "\n", "utf8")
console.log("✓ package.json")
