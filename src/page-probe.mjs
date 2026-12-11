export const PHONE_PATTERN = /(?<!\d)1[3-9]\d{9}(?!\d)/
export const MASKED_PHONE_PATTERN = /1[3-9]\d{1,3}\*{2,}\d{2,4}/
export const TOKEN_PATTERN = /^[A-Za-z0-9+/=_.:|,;-]{16,400}$/
export const JWT_PATTERN = /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/
export const BASIC_TOKEN_PATTERN = /Basic\s+[A-Za-z0-9+/=]{24,}/
export const CREDENTIAL_BASE64_PATTERN = /^[A-Za-z0-9+/=]{24,4000}$/

const TOKEN_STORAGE_KEY_PATTERN = /token|authorization|auth\b|ticket|session/i
const TOKEN_FIELD_NAMES = ["token", "authToken", "accessToken", "userDomainToken", "authorization", "Authorization", "ticket", "key"]
const PHONE_FIELD_NAMES = ["accountPhone", "account", "phone", "mobilePhone", "mobile", "userAccount", "encryptAccount", "simplifyAccount"]
const MAXIMUM_STORAGE_VALUE_LENGTH = 20000
const MAXIMUM_CANDIDATES = 12

export const READ_PAGE_STATE_SCRIPT = `(() => {
  const state = { location: "", title: "", auth: null, ls: [], ss: [], cookie: "", panel: null }
  try { state.location = String(location.href) } catch (readError) {}
  try { state.title = String(document.title) } catch (readError) {}
  try {
    const authState = window.MCloudVM && window.MCloudVM.$store && window.MCloudVM.$store.state && window.MCloudVM.$store.state.auth
    if (authState) {
      state.auth = {
        token: authState.token || "", authToken: authState.authToken || "",
        accessToken: authState.accessToken || "", userDomainToken: authState.userDomainToken || "",
        accountPhone: authState.accountPhone || "", account: authState.account || "",
        userDomainId: authState.userDomainId || "", userid: authState.userid || "",
        secretKey: authState.secretKey || "", encryptAccount: authState.encryptAccount || ""
      }
    }
  } catch (readError) {}
  const readStorage = (storageArea) => {
    const entries = []
    try {
      for (let storageIndex = 0; storageIndex < storageArea.length; storageIndex++) {
        const storageKey = storageArea.key(storageIndex)
        const storageValue = storageArea.getItem(storageKey) || ""
        if (!storageValue) continue
        entries.push([storageKey, storageValue.slice(0, ${MAXIMUM_STORAGE_VALUE_LENGTH})])
      }
    } catch (readError) {}
    return entries
  }
  state.ls = readStorage(window.localStorage)
  state.ss = readStorage(window.sessionStorage)
  try { state.cookie = document.cookie || "" } catch (readError) {}
  try {
    const visibleNodes = (selector) => [...document.querySelectorAll(selector)].filter((node) => !!node.offsetParent)
    const matchingText = (text) => [...document.querySelectorAll("span,button,div,a")].filter(
      (node) => !!node.offsetParent && (node.innerText || "").trim() === text
    ).length
    const captchaNodes = [...document.querySelectorAll("*")].filter(
      (node) => !!node.offsetParent && /captcha|nc-container|slider|yidun/i.test(String(node.className) + " " + String(node.id))
    ).length
    state.panel = {
      phoneInputs: visibleNodes("input").filter((node) => node.maxLength === 11).length,
      codeInputs: visibleNodes("input").filter((node) => node.maxLength === 6).length,
      pictureCodeInputs: visibleNodes("input").filter((node) => node.maxLength === 4).length,
      passwordInputs: visibleNodes("input[type=password]").length,
      sendButton: matchingText("获取验证码"),
      resendButton: matchingText("重新获取"),
      countdown: [...document.querySelectorAll("span,div,button,a")].filter((node) => {
        const nodeText = (node.innerText || "").trim()
        return !!node.offsetParent && nodeText.length < 12 && (/^\\d+\\s*秒/.test(nodeText) || /^重新获取/.test(nodeText))
      }).length,
      loginButton: matchingText("登录/注册") + matchingText("登录"),
      captchaNodes,
      captchaFrames: document.querySelectorAll("iframe").length
    }
  } catch (readError) {}
  return JSON.stringify(state)
})()`

export function basicAuthorizationOf(phoneNumber, tokenText) {
  return `Basic ${Buffer.from(`mobile:${phoneNumber}:${tokenText}`, "utf8").toString("base64")}`
}

function decodedBase64Text(value) {
  const trimmedValue = String(value || "").trim()
  if (trimmedValue.length < 12 || trimmedValue.length > 4000) return ""
  if (!/^[A-Za-z0-9+/=]+$/.test(trimmedValue)) return ""
  try {
    return Buffer.from(trimmedValue, "base64").toString("utf8")
  } catch {
    return ""
  }
}

function phoneFromStorageValue(storageKey, storageValue) {
  const normalizedValue = String(storageValue || "").replace(/[\s-]/g, "")
  const directMatch = PHONE_PATTERN.exec(normalizedValue)
  if (directMatch) return directMatch[0]
  const decodedValue = decodedBase64Text(storageValue)
  if (!decodedValue) return ""
  const decodedMatch = PHONE_PATTERN.exec(decodedValue.replace(/[\s-]/g, ""))
  if (!decodedMatch) return ""
  if (/encrypt|account|phone|mobile/i.test(String(storageKey || ""))) return decodedMatch[0]
  return decodedValue.trim() === decodedMatch[0] ? decodedMatch[0] : ""
}

function tokenFromStorageValue(storageKey, storageValue) {
  const trimmedValue = String(storageValue || "").trim()
  if (!trimmedValue) return ""
  if (JWT_PATTERN.test(trimmedValue)) return trimmedValue
  if (!TOKEN_STORAGE_KEY_PATTERN.test(String(storageKey || ""))) return ""
  if (PHONE_PATTERN.test(trimmedValue)) return ""
  if (!TOKEN_PATTERN.test(trimmedValue)) return ""
  return trimmedValue
}

function tokensFromRecord(record) {
  const foundTokens = []
  if (!record || typeof record !== "object") return foundTokens
  for (const fieldName of TOKEN_FIELD_NAMES) {
    const fieldValue = record[fieldName]
    if (typeof fieldValue !== "string") continue
    const trimmedValue = fieldValue.trim()
    if (trimmedValue.length < 16 || PHONE_PATTERN.test(trimmedValue)) continue
    if (JWT_PATTERN.test(trimmedValue)) {
      foundTokens.push(trimmedValue)
      continue
    }
    if (!TOKEN_PATTERN.test(trimmedValue)) continue
    foundTokens.push(trimmedValue)
  }
  return foundTokens
}

function tokensFromCookieText(cookieText) {
  const foundTokens = []
  for (const cookieChunk of String(cookieText || "").split(";")) {
    const separatorIndex = cookieChunk.indexOf("=")
    if (separatorIndex < 0) continue
    const cookieName = cookieChunk.slice(0, separatorIndex).trim()
    let cookieValue = ""
    try {
      cookieValue = decodeURIComponent(cookieChunk.slice(separatorIndex + 1).trim())
    } catch {
      cookieValue = cookieChunk.slice(separatorIndex + 1).trim()
    }
    if (!cookieValue) continue
    if (!/token|auth|ticket|skey/i.test(cookieName)) continue
    if (!TOKEN_PATTERN.test(cookieValue)) continue
    if (PHONE_PATTERN.test(cookieValue)) continue
    foundTokens.push(cookieValue)
  }
  return foundTokens
}

export function credentialCandidatesFromPageProbe(rawProbe) {
  let probeState = rawProbe
  if (typeof probeState === "string") {
    if (!probeState.trim()) return []
    try {
      probeState = JSON.parse(probeState)
    } catch {
      return []
    }
  }
  if (!probeState || typeof probeState !== "object") return []

  const phoneNumbers = []
  const tokenTexts = []
  const addPhoneNumber = (phoneNumber) => {
    const digitsOnly = String(phoneNumber || "").replace(/[\s-]/g, "")
    if (!/^1[3-9]\d{9}$/.test(digitsOnly)) return
    if (phoneNumbers.includes(digitsOnly)) return
    phoneNumbers.push(digitsOnly)
  }
  const addTokenText = (tokenText) => {
    const trimmedText = String(tokenText || "").trim()
    if (trimmedText.length < 16) return
    if (tokenTexts.includes(trimmedText)) return
    tokenTexts.push(trimmedText)
  }

  const authState = probeState.auth
  if (authState && typeof authState === "object") {
    const authPhone = authState.accountPhone || authState.account
    const authPhoneMatch = PHONE_PATTERN.exec(String(authPhone || "").replace(/[\s-]/g, ""))
    if (authPhoneMatch) addPhoneNumber(authPhoneMatch[0])
    for (const authToken of tokensFromRecord(authState)) addTokenText(authToken)
    if (authState.encryptAccount) addPhoneNumber(phoneFromStorageValue("encryptAccount", authState.encryptAccount))
  }

  for (const storageArea of [probeState.ls, probeState.ss]) {
    for (const storageEntry of Array.isArray(storageArea) ? storageArea : []) {
      if (!Array.isArray(storageEntry)) continue
      const [storageKey, storageValue] = storageEntry
      if (typeof storageValue !== "string") continue
      addPhoneNumber(phoneFromStorageValue(storageKey, storageValue))
      if (storageValue.startsWith("{")) {
        try {
          for (const recordToken of tokensFromRecord(JSON.parse(storageValue))) addTokenText(recordToken)
        } catch {}
      }
      addTokenText(tokenFromStorageValue(storageKey, storageValue))
    }
  }

  for (const cookieToken of tokensFromCookieText(probeState.cookie)) addTokenText(cookieToken)
  const cookiePhoneMatch = PHONE_PATTERN.exec(String(probeState.cookie || ""))
  if (cookiePhoneMatch) addPhoneNumber(cookiePhoneMatch[0])

  const candidates = []
  for (const tokenText of tokenTexts.slice(0, 8)) {
    for (const phoneNumber of phoneNumbers.slice(0, 4)) {
      const candidateKey = `${phoneNumber}|${tokenText}`
      if (candidates.some((existingCandidate) => existingCandidate.key === candidateKey)) continue
      candidates.push({
        key: candidateKey,
        phone: phoneNumber,
        token: tokenText,
        authorization: basicAuthorizationOf(phoneNumber, tokenText),
      })
      if (candidates.length >= MAXIMUM_CANDIDATES) return candidates
    }
  }
  return candidates
}

export function maskedPhoneInPageProbe(rawProbe) {
  const probeText = typeof rawProbe === "string" ? rawProbe : JSON.stringify(rawProbe || {})
  const maskedMatch = MASKED_PHONE_PATTERN.exec(probeText)
  return maskedMatch ? maskedMatch[0] : ""
}

export function loginPanelFromPageProbe(rawProbe) {
  let probeState = rawProbe
  if (typeof probeState === "string") {
    try {
      probeState = JSON.parse(probeState)
    } catch {
      return null
    }
  }
  const panel = probeState && typeof probeState === "object" ? probeState.panel : null
  return panel && typeof panel === "object" ? panel : null
}

export function credentialFromBasicText(authorizationText) {
  const basicMatch = BASIC_TOKEN_PATTERN.exec(String(authorizationText || ""))
  if (!basicMatch) return null
  const authorizationValue = `Basic ${basicMatch[0].replace(/^Basic\s+/i, "")}`
  const decodedText = decodedBase64Text(basicMatch[0].replace(/^Basic\s+/i, ""))
  const parts = decodedText.split(":")
  const phoneMatch = PHONE_PATTERN.exec(decodedText)
  const phoneNumber = phoneMatch ? phoneMatch[0] : ""
  const tokenText = parts.length >= 3 ? parts.slice(2).join(":") : ""
  if (!tokenText.trim()) return null
  return {
    key: authorizationValue,
    authorization: authorizationValue,
    phone: phoneNumber,
    token: tokenText,
    kind: "basic",
  }
}

function credentialFromBareBase64(candidateText) {
  const trimmedText = String(candidateText || "").trim()
  if (!CREDENTIAL_BASE64_PATTERN.test(trimmedText)) return null
  const decodedText = decodedBase64Text(trimmedText)
  const parts = decodedText.split(":")
  if (parts.length < 3) return null
  if (!/^(mobile|pc|web)$/i.test(parts[0].trim())) return null
  if (!/^1[3-9]\d{9}$/.test(parts[1].trim())) return null
  const tokenText = parts.slice(2).join(":")
  if (tokenText.length < 16) return null
  return {
    key: trimmedText,
    authorization: `Basic ${trimmedText}`,
    phone: parts[1].trim(),
    token: tokenText,
    kind: "bare-base64",
  }
}

export function directCredentialsFromPageProbe(rawProbe) {
  let probeState = rawProbe
  if (typeof probeState === "string") {
    if (!probeState.trim()) return []
    try {
      probeState = JSON.parse(probeState)
    } catch {
      return []
    }
  }
  if (!probeState || typeof probeState !== "object") return []

  const foundTexts = []
  const collectText = (candidateValue) => {
    if (typeof candidateValue !== "string") return
    const trimmedText = candidateValue.trim()
    if (trimmedText.length < 24 || trimmedText.length > 4000) return
    if (foundTexts.includes(trimmedText)) return
    foundTexts.push(trimmedText)
  }

  if (probeState.auth && typeof probeState.auth === "object") {
    for (const authValue of Object.values(probeState.auth)) collectText(authValue)
  }
  for (const storageArea of [probeState.ls, probeState.ss]) {
    for (const storageEntry of Array.isArray(storageArea) ? storageArea : []) {
      if (!Array.isArray(storageEntry)) continue
      collectText(storageEntry[1])
      const storageValue = String(storageEntry[1] || "")
      if (!storageValue.startsWith("{")) continue
      try {
        const storageRecord = JSON.parse(storageValue)
        for (const recordValue of Object.values(storageRecord || {})) collectText(recordValue)
      } catch {}
    }
  }
  collectText(probeState.cookie)

  const credentials = []
  const addCredential = (credentialEntry) => {
    if (!credentialEntry) return
    if (credentials.some((existingCredential) => existingCredential.authorization === credentialEntry.authorization)) return
    credentials.push(credentialEntry)
  }

  for (const foundText of foundTexts) {
    addCredential(credentialFromBasicText(foundText))
    if (!BASIC_TOKEN_PATTERN.test(foundText)) {
      addCredential(credentialFromBareBase64(foundText))
      for (const embeddedBase64 of foundText.match(/[A-Za-z0-9+/=]{40,4000}/g) || []) {
        addCredential(credentialFromBareBase64(embeddedBase64))
      }
    }
    if (credentials.length >= 6) break
  }
  return credentials
}

export function allCredentialCandidates(rawProbe) {
  const candidates = []
  const addCandidate = (candidateEntry) => {
    if (!candidateEntry?.authorization) return
    if (candidates.some((existingCandidate) => existingCandidate.authorization === candidateEntry.authorization)) return
    candidates.push(candidateEntry)
  }
  for (const directCredential of directCredentialsFromPageProbe(rawProbe)) addCandidate(directCredential)
  for (const pairedCandidate of credentialCandidatesFromPageProbe(rawProbe)) addCandidate(pairedCandidate)
  return candidates
}

export function credentialFromRequestHeaders(requestHeaders) {
  if (!requestHeaders || typeof requestHeaders !== "object") return null
  for (const [headerName, headerValue] of Object.entries(requestHeaders)) {
    if (typeof headerValue !== "string") continue
    if (!/authorization|auth|x-yun/i.test(headerName)) continue
    const credential = credentialFromBasicText(headerValue)
    if (credential) return credential
  }
  return null
}

export function pageProbeSummary(rawProbe) {
  let probeState = rawProbe
  if (typeof probeState === "string") {
    try {
      probeState = JSON.parse(probeState)
    } catch {
      return { readable: false }
    }
  }
  if (!probeState || typeof probeState !== "object") return { readable: false }

  const authState = probeState.auth && typeof probeState.auth === "object" ? probeState.auth : {}
  const filledAuthFields = Object.entries(authState)
    .filter(([, fieldValue]) => typeof fieldValue === "string" && fieldValue.length > 0)
    .map(([fieldName]) => fieldName)
  const storageKeys = []
  for (const storageArea of [probeState.ls, probeState.ss]) {
    for (const storageEntry of Array.isArray(storageArea) ? storageArea : []) {
      if (Array.isArray(storageEntry) && typeof storageEntry[0] === "string") storageKeys.push(storageEntry[0])
    }
  }
  const directCredentials = directCredentialsFromPageProbe(probeState)
  return {
    readable: true,
    location: String(probeState.location || ""),
    filledAuthFields,
    storageKeys: storageKeys.slice(0, 30),
    cookieLength: String(probeState.cookie || "").length,
    hasBasicCredential: directCredentials.length > 0,
    directCredentialKinds: directCredentials.map((credentialEntry) => credentialEntry.kind),
    candidateCount: allCredentialCandidates(probeState).length,
    maskedPhone: maskedPhoneInPageProbe(probeState),
    panel: loginPanelFromPageProbe(probeState),
  }
}
