import fileSystem from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { CODES } from "../src/errors.mjs"

const REPOSITORY_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const readRepositoryFile = (relativePath) => fileSystem.readFileSync(path.join(REPOSITORY_ROOT, relativePath), "utf8")
const repositoryPathExists = (relativePath) => fileSystem.existsSync(path.join(REPOSITORY_ROOT, relativePath))

const LINE_COMMENT_MARK = "/" + "/"
const BLOCK_COMMENT_OPEN = "/" + "*"
const BLOCK_COMMENT_CLOSE = "*" + "/"

const REGEX_PRECEDING_CHARS = "=(:,[!&|?{};+-*%~^<>"
const REGEX_PRECEDING_KEYWORDS = /\b(?:return|case|typeof|instanceof|in|of|new|delete|void|do|else|yield|await)$/

function maskLiterals(sourceLine) {
  let masked = ""
  let cursor = 0
  while (cursor < sourceLine.length) {
    const currentChar = sourceLine[cursor]
    if (currentChar === "'" || currentChar === '"' || currentChar === "`") {
      const quoteChar = currentChar
      cursor++
      while (cursor < sourceLine.length && sourceLine[cursor] !== quoteChar) {
        if (sourceLine[cursor] === "\\") cursor++
        cursor++
      }
      cursor++
      masked += " "
      continue
    }
    if (currentChar === "/") {
      const precedingText = masked.trimEnd()
      const precedingChar = precedingText.slice(-1)
      const regexAllowed =
        precedingChar === "" ||
        REGEX_PRECEDING_CHARS.includes(precedingChar) ||
        REGEX_PRECEDING_KEYWORDS.test(precedingText)
      if (regexAllowed) {
        cursor++
        let insideCharacterClass = false
        while (cursor < sourceLine.length) {
          const regexChar = sourceLine[cursor]
          if (regexChar === "\\") {
            cursor += 2
            continue
          }
          if (regexChar === "[") insideCharacterClass = true
          else if (regexChar === "]") insideCharacterClass = false
          else if (regexChar === "/" && !insideCharacterClass) {
            cursor++
            break
          }
          cursor++
        }
        while (cursor < sourceLine.length && /[a-z]/i.test(sourceLine[cursor])) cursor++
        masked += " "
        continue
      }
    }
    masked += currentChar
    cursor++
  }
  return masked
}

let failureCount = 0
const checkPassed = (title) => console.log(`✓ ${title}`)
const checkFailed = (title) => {
  failureCount++
  console.log(`✗ ${title}`)
}

const sourceModuleFiles = fileSystem
  .readdirSync(path.join(REPOSITORY_ROOT, "src"))
  .filter((sourceFileName) => sourceFileName.endsWith(".mjs"))
  .map((sourceFileName) => `src/${sourceFileName}`)

{
  const packageManifest = JSON.parse(readRepositoryFile("package.json"))
  const packagedFiles = packageManifest.files || []
  const unpackagedModules = sourceModuleFiles.filter(
    (modulePath) => !packagedFiles.some((packagedEntry) => packagedEntry === "src/" || packagedEntry === modulePath),
  )
  if (unpackagedModules.length) checkFailed(`package.json.files 没覆盖：${unpackagedModules.join(", ")}`)
  else checkPassed(`打包清单覆盖 src/ 下 ${sourceModuleFiles.length} 个模块`)
  for (const requiredFile of ["index.mjs", "README.md", "LICENSE"]) {
    if (!packagedFiles.includes(requiredFile)) checkFailed(`files 少了 ${requiredFile}`)
  }
}

{
  const packageManifest = JSON.parse(readRepositoryFile("package.json"))
  const { ICON: iconDataUri } = await import(pathToFileURL(path.join(REPOSITORY_ROOT, "src", "icon.mjs")).href)
  if (packageManifest.magpie?.icon !== iconDataUri) {
    checkFailed("package.json 的 magpie.icon 与 src/icon.mjs 不一致：跑 node tools/gen-package.mjs")
  } else checkPassed("插件卡图标与 provider 图标一致")
}

{
  const errorCodeVocabulary = new Set(Object.values(CODES))
  const codeOffences = []
  for (const sourceFilePath of ["index.mjs", ...sourceModuleFiles]) {
    const sourceText = readRepositoryFile(sourceFilePath)
    for (const codeReference of sourceText.matchAll(/CODES\.(\w+)/g)) {
      if (!(codeReference[1] in CODES)) codeOffences.push(`${sourceFilePath}: CODES.${codeReference[1]}`)
    }
    for (const literalCode of sourceText.matchAll(/code:\s*["']([a-z_-]+)["']/g)) {
      if (!errorCodeVocabulary.has(literalCode[1])) codeOffences.push(`${sourceFilePath}: code "${literalCode[1]}"`)
    }
  }
  if (codeOffences.length) codeOffences.forEach(checkFailed)
  else checkPassed(`错误码全部在词表内（${errorCodeVocabulary.size} 个）`)
}

{
  const collectRepositoryFiles = (relativeDirectory) =>
    fileSystem
      .readdirSync(path.join(REPOSITORY_ROOT, relativeDirectory), { withFileTypes: true })
      .flatMap((directoryEntry) =>
        directoryEntry.isDirectory()
          ? collectRepositoryFiles(`${relativeDirectory}/${directoryEntry.name}`)
          : [`${relativeDirectory}/${directoryEntry.name}`],
      )
  const scannedFilePaths = [
    "index.mjs",
    "README.md",
    "AGENTS.md",
    "CHANGELOG.md",
    "package.json",
    "docs/protocol.md",
    ...sourceModuleFiles,
    ...collectRepositoryFiles("tools").filter((toolPath) => toolPath.endsWith(".mjs")),
    ...collectRepositoryFiles("tests").filter((testPath) => testPath.endsWith(".mjs")),
  ].filter((scannedPath) => repositoryPathExists(scannedPath))
  const examplePhonePrefixes = ["13800138", "13900139"]
  const examplePhoneNumbers = new Set(["13800138000", "17812344697", "13700137000", "13900139000"])
  const localPathMarks = ["C:" + "\\Users", "D:" + "\\DSH", "/" + "Users/"]
  const replacementCharacter = String.fromCharCode(0xfffd)
  const credentialOffences = []
  for (const scannedFilePath of scannedFilePaths) {
    const scannedText = readRepositoryFile(scannedFilePath)
    if (/Basic\s+[A-Za-z0-9+/]{40,}/i.test(scannedText)) credentialOffences.push(`${scannedFilePath}: 看起来写进了真实令牌`)
    if (/eyJ[A-Za-z0-9_-]{20,}\./.test(scannedText)) credentialOffences.push(`${scannedFilePath}: 看起来写进了 JWT`)
    const phoneNormalizedText = scannedText.replace(/(\+?86)(1[3-9]\d{9})/g, "$2")
    for (const phoneMatch of phoneNormalizedText.matchAll(/(?<!\d)1[3-9]\d{9}(?!\d)/g)) {
      const phoneNumber = phoneMatch[0]
      if (examplePhoneNumbers.has(phoneNumber)) continue
      if (examplePhonePrefixes.some((examplePrefix) => phoneNumber.startsWith(examplePrefix))) continue
      credentialOffences.push(`${scannedFilePath}: 出现完整手机号 ${phoneNumber}`)
    }
    for (const localPathMark of localPathMarks) {
      if (scannedText.includes(localPathMark)) credentialOffences.push(`${scannedFilePath}: 出现本机路径 ${localPathMark}`)
    }
    if (scannedText.includes(replacementCharacter)) credentialOffences.push(`${scannedFilePath}: 出现乱码替换符 U+FFFD`)
    if (scannedText.charCodeAt(0) === 0xfeff) credentialOffences.push(`${scannedFilePath}: 文件带 BOM`)
  }
  if (credentialOffences.length) credentialOffences.forEach(checkFailed)
  else checkPassed("没有真实凭据 / 完整手机号 / 本机路径 / 乱码")
}

{
  const brokenLinks = []
  for (const documentPath of ["README.md", "AGENTS.md", "docs/protocol.md"]) {
    for (const linkMatch of readRepositoryFile(documentPath).matchAll(/\]\(\.\/([^)#]+)\)/g)) {
      if (!repositoryPathExists(linkMatch[1])) brokenLinks.push(`${documentPath}: ./${linkMatch[1]} 不存在`)
    }
  }
  if (brokenLinks.length) brokenLinks.forEach(checkFailed)
  else checkPassed("文档里的相对链接都能打开")
}

{
  const thirdPartySuspects = []
  for (const sourceFilePath of ["index.mjs", ...sourceModuleFiles]) {
    const sourceText = readRepositoryFile(sourceFilePath)
    if (/mcloud-ai-proxy|server\.mjs|sync-upstream|VENDOR|vendored/i.test(sourceText)) thirdPartySuspects.push(sourceFilePath)
  }
  if (thirdPartySuspects.length) {
    thirdPartySuspects.forEach((sourceFilePath) => checkFailed(`${sourceFilePath}: 出现了第三方实现的痕迹（本仓库要求全部自写）`))
  } else checkPassed("没有混入第三方实现")
}

{
  const forbiddenTokens = ["http.createServer", "server.listen", "writeFileSync"]
  const portFileOffences = []
  for (const guardedFilePath of ["index.mjs", ...sourceModuleFiles]) {
    const guardedText = readRepositoryFile(guardedFilePath)
    for (const forbiddenToken of forbiddenTokens) {
      if (guardedText.includes(forbiddenToken)) portFileOffences.push(`${guardedFilePath}: 代码里出现了 ${forbiddenToken}`)
    }
  }
  if (portFileOffences.length) portFileOffences.forEach(checkFailed)
  else checkPassed("插件不监听端口、不写文件")
}

{
  const codeFilePaths = [
    "index.mjs",
    ...sourceModuleFiles,
    ...fileSystem
      .readdirSync(path.join(REPOSITORY_ROOT, "tools"))
      .filter((toolFileName) => toolFileName.endsWith(".mjs"))
      .map((toolFileName) => `tools/${toolFileName}`),
    ...fileSystem
      .readdirSync(path.join(REPOSITORY_ROOT, "tests"))
      .filter((testFileName) => testFileName.endsWith(".mjs"))
      .map((testFileName) => `tests/${testFileName}`),
    ...fileSystem
      .readdirSync(path.join(REPOSITORY_ROOT, "tests", "helpers"))
      .filter((helperFileName) => helperFileName.endsWith(".mjs"))
      .map((helperFileName) => `tests/helpers/${helperFileName}`),
  ]

  const commentOffences = []
  for (const codeFilePath of codeFilePaths) {
    for (const [lineIndex, sourceLine] of readRepositoryFile(codeFilePath).split("\n").entries()) {
      const lineNumber = lineIndex + 1
      if (/^\s*(\/\/|\/\*|\*)/.test(sourceLine)) {
        commentOffences.push(`${codeFilePath}:${lineNumber} 有注释行`)
        continue
      }
      const maskedLine = maskLiterals(sourceLine)
      if (maskedLine.includes(LINE_COMMENT_MARK)) commentOffences.push(`${codeFilePath}:${lineNumber} 行尾有行注释`)
      if (maskedLine.includes(BLOCK_COMMENT_OPEN) || maskedLine.includes(BLOCK_COMMENT_CLOSE)) {
        commentOffences.push(`${codeFilePath}:${lineNumber} 有块注释标记`)
      }
    }
  }
  if (commentOffences.length) commentOffences.forEach(checkFailed)
  else checkPassed("代码里没有注释")
}

{
  const declarationNamePatterns = [
    /\b(?:const|let|var|function|class)\s+([A-Za-z_$][A-Za-z0-9_$]?)\b/g,
    /\bcatch\s*\(\s*([A-Za-z_$][A-Za-z0-9_$]?)\s*\)/g,
  ]
  const bindingListPatterns = [
    /\(([^()]*)\)\s*=>/g,
    /\bfunction\s*[A-Za-z0-9_$]*\s*\(([^()]*)\)/g,
    /\b(?:const|let|var)\s*\{([^}]*)\}\s*=/g,
    /\b(?:const|let|var)\s*\[([^\]]*)\]\s*=/g,
  ]
  const identifierPattern = /[A-Za-z_$][A-Za-z0-9_$]*/g
  const scannedPaths = ["index.mjs", ...sourceModuleFiles]
  const shortNameOffences = []
  for (const sourceFilePath of scannedPaths) {
    for (const [lineIndex, sourceLine] of readRepositoryFile(sourceFilePath).split("\n").entries()) {
      for (const declarationPattern of declarationNamePatterns) {
        for (const nameMatch of sourceLine.matchAll(declarationPattern)) {
          shortNameOffences.push(`${sourceFilePath}:${lineIndex + 1} 用了过短的名称 "${nameMatch[1]}"`)
        }
      }
      for (const bindingListPattern of bindingListPatterns) {
        for (const listMatch of sourceLine.matchAll(bindingListPattern)) {
          const bindingText = maskLiterals(listMatch[1]).replace(/[A-Za-z_$][A-Za-z0-9_$]*\s*:/g, "")
          for (const identifierMatch of bindingText.matchAll(identifierPattern)) {
            if (identifierMatch[0].length <= 2) {
              shortNameOffences.push(`${sourceFilePath}:${lineIndex + 1} 用了过短的名称 "${identifierMatch[0]}"`)
            }
          }
        }
      }
    }
  }
  if (shortNameOffences.length) shortNameOffences.forEach(checkFailed)
  else checkPassed("变量与函数名都表明用途（无单字母/双字母名）")
}

console.log(failureCount ? `\n${failureCount} 项未通过` : "\n全部通过")
process.exit(failureCount ? 1 : 0)
