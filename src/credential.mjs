const ALLOWED_PREFIXES = new Set(["mobile", "pc"])

function base64Encode(text) {
  return Buffer.from(text, "utf8").toString("base64")
}

function base64Decode(text) {
  try {
    const decodedText = Buffer.from(text, "base64").toString("utf8")
    return decodedText.includes("\uFFFD") ? "" : decodedText
  } catch {
    return ""
  }
}

function expiryFromToken(token) {
  const timestampSegments = String(token)
    .split(/[|,;]/)
    .map((segment) => segment.trim())
    .filter((segment) => /^\d{13}$/.test(segment))
  const lastTimestamp = timestampSegments.at(-1)
  if (lastTimestamp) {
    const epochMillis = Number(lastTimestamp)
    if (epochMillis > Date.UTC(2015, 0, 1) && epochMillis < Date.UTC(2100, 0, 1)) return new Date(epochMillis).toISOString()
  }
  return null
}

function basicPayloadCandidates(text) {
  const lineList = String(text || "").split(/\r?\n/)
  const candidates = []
  for (let lineIndex = 0; lineIndex < lineList.length; lineIndex++) {
    const lineText = lineList[lineIndex]
    const keywordMatches = [...lineText.matchAll(/\bBasic/gi)]
    for (let keywordIndex = 0; keywordIndex < keywordMatches.length; keywordIndex++) {
      const regionStart = keywordMatches[keywordIndex].index + keywordMatches[keywordIndex][0].length
      const regionEnd = keywordIndex + 1 < keywordMatches.length ? keywordMatches[keywordIndex + 1].index : lineText.length
      const payloadMatch = /^[ \t]*([A-Za-z0-9+/= \t]*)/.exec(lineText.slice(regionStart, regionEnd))
      const capturedPayload = payloadMatch ? payloadMatch[1] : ""
      const headPayload = capturedPayload.replace(/[ \t]+/g, "")
      const contiguousPayload = capturedPayload.split(/[ \t]/)[0]
      let joinedPayload = headPayload
      if (keywordIndex === keywordMatches.length - 1) {
        for (let nextIndex = lineIndex + 1; nextIndex < lineList.length; nextIndex++) {
          const nextLine = lineList[nextIndex].trim()
          if (!/^[A-Za-z0-9+/=]+$/.test(nextLine)) break
          joinedPayload += nextLine
        }
      }
      if (joinedPayload !== headPayload && joinedPayload.length >= 16) candidates.push(joinedPayload)
      if (headPayload.length >= 16) candidates.push(headPayload)
      if (contiguousPayload !== headPayload && contiguousPayload.length >= 16) candidates.push(contiguousPayload)
    }
  }
  return candidates
}

function decodeBasicPayload(basicPayload) {
  if (!basicPayload || basicPayload.length < 16) return null
  const paddedPayload = basicPayload + "=".repeat((4 - (basicPayload.length % 4)) % 4)
  const decodedValue = base64Decode(paddedPayload)
  if (base64Encode(decodedValue).replace(/=+$/, "") !== paddedPayload.replace(/=+$/, "")) return null
  const parts = decodedValue.split(":")
  if (parts.length < 3) return null
  const [prefix, account, ...rest] = parts
  if (!account || !rest.join("").trim()) return null
  const token = rest.join(":").trim()
  return {
    prefix: (prefix || "mobile").toLowerCase(),
    account,
    token,
    authorization: `Basic ${paddedPayload}`,
    expiresAt: expiryFromToken(token),
  }
}

export function parseBasic(value) {
  for (const basicPayload of basicPayloadCandidates(value)) {
    const parsedCredential = decodeBasicPayload(basicPayload)
    if (parsedCredential) return parsedCredential
  }
  return null
}

export function normalizeCredential(rawInput) {
  const pastedText = String(rawInput || "").trim()
  if (!pastedText) return { ok: false, message: "还没有令牌：把云盘登录响应里的 Basic 令牌粘进来" }

  const directCredential = parseBasic(pastedText)
  if (directCredential) return acceptedCredential(directCredential)

  const compactText = pastedText.replace(/\s+/g, "")
  const base64Candidate = compactText.match(/[A-Za-z0-9+/=]{24,}/)
  if (base64Candidate && !compactText.includes(":")) {
    const decodedCandidate = parseBasic(`Basic ${base64Candidate[0]}`)
    if (decodedCandidate) return acceptedCredential(decodedCandidate)
  }

  const firstLineText = pastedText.split(/\r?\n/)[0].trim()
  const textParts = firstLineText.split(":").map((textPart) => textPart.trim())
  if (textParts.length >= 3) {
    const [prefix, account, ...rest] = textParts
    if (/^1[3-9]\d{9}$/.test(account)) {
      const normalizedPrefix = prefix.toLowerCase() || "mobile"
      if (!ALLOWED_PREFIXES.has(normalizedPrefix))
        return { ok: false, message: `前缀只能是 mobile 或 pc，这条写的是 ${normalizedPrefix}：改成 \`mobile:手机号:令牌\` 再试` }
      const token = rest.join(":").trim().split(/\s+/)[0]
      if (token) {
        const plainCredential = {
          prefix: normalizedPrefix,
          account: account.trim(),
          token,
          authorization: `Basic ${base64Encode(`${normalizedPrefix}:${account.trim()}:${token}`)}`,
        }
        return acceptedCredential(plainCredential)
      }
    }
  }

  if (/^1[3-9]\d{9}$/.test(compactText)) {
    return { ok: false, message: "只看到手机号，还缺令牌：需要整条 `Basic …`，或 `mobile:手机号:令牌`" }
  }
  return {
    ok: false,
    message: "认不出这是哪种令牌：需要整条 `Basic …`（推荐）或 `mobile:手机号:令牌`；README「取令牌」有步骤",
  }
}

function acceptedCredential({ prefix, account, token, authorization }) {
  if (!ALLOWED_PREFIXES.has(prefix))
    return { ok: false, message: `令牌里的前缀是 ${prefix || "(空)"}，只认 mobile 或 pc：重新取一条云盘 Basic 令牌` }
  return {
    ok: true,
    credential: {
      authorization: authorization.startsWith("Basic ") ? authorization : `Basic ${authorization}`,
      prefix,
      account,
      token,
      expiresAt: expiryFromToken(token),
    },
  }
}

export function isExpired(credential) {
  const expiresAt = credential?.expiresAt
  if (!expiresAt) return false
  const expiryTime = Date.parse(expiresAt)
  return Number.isFinite(expiryTime) ? expiryTime <= Date.now() : false
}

export function maskPhone(value) {
  const phoneMatch = /(?<!\d)1[3-9]\d{9}(?!\d)/.exec(String(value || "").replace(/[\s-]/g, "").replace(/^\+?86/, ""))
  if (!phoneMatch) return ""
  const phoneDigits = phoneMatch[0]
  return `${phoneDigits.slice(0, 3)}****${phoneDigits.slice(7)}`
}

export function accountLabel(credential) {
  const maskedPhone = maskPhone(credential?.account)
  if (maskedPhone) return maskedPhone
  const tokenTail = String(credential?.token || "").slice(-4)
  return tokenTail ? `令牌 …${tokenTail}` : ""
}
