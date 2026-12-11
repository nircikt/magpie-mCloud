export const CLIENT_INFO = "||9|7.18.1|shell|shellVs|visitorId||android 13||||||"

export function positiveMs(envValue, fallbackMs) {
  const numericValue = Number(envValue)
  if (!Number.isFinite(numericValue) || numericValue <= 0) return fallbackMs
  return Math.min(numericValue, 2_147_483_647)
}

export function headTimeoutMs() {
  return positiveMs(process.env.MCLOUD_HEAD_TIMEOUT_MS, 30_000)
}

export function resolveFetch() {
  return globalThis.__magpieMcloudFetch || globalThis.fetch
}

export const AI_BASE = (process.env.MCLOUD_AI_BASE || "https://ai.yun.139.com").replace(/\/+$/, "")

export function userBase() {
  return (process.env.MCLOUD_USER_BASE || "https://user-njs.yun.139.com").replace(/\/+$/, "")
}

export function sourceChannel() {
  return String(process.env.MCLOUD_SOURCE_CHANNEL || "101")
}

export function h5Version() {
  return String(process.env.MCLOUD_H5_VERSION || "2.4.2")
}

export function requestHeaders({ authorization, version = "v1", accept = "application/json", tid } = {}) {
  return {
    "content-type": "application/json",
    Authorization: authorization,
    "x-yun-api-version": version,
    "x-yun-app-channel": sourceChannel(),
    "x-yun-client-info": CLIENT_INFO,
    "x-yun-tid": tid || crypto.randomUUID(),
    accept,
  }
}

export class UpstreamError extends Error {
  constructor(message, { status = 502, code = "", body = "", retryAfter = "" } = {}) {
    super(message)
    this.name = "UpstreamError"
    this.status = status
    this.code = code
    this.body = body
    this.retryAfter = retryAfter
  }
}

export async function postJson(url, { authorization, body, version = "v2", fetchImpl = resolveFetch(), signal } = {}) {
  const timeoutController = new AbortController()
  const timeoutHandle = setTimeout(() => timeoutController.abort(), headTimeoutMs())
  const onOuterAbort = () => timeoutController.abort()
  if (signal?.aborted) timeoutController.abort()
  else signal?.addEventListener("abort", onOuterAbort, { once: true })
  const combinedSignal = timeoutController.signal
  let httpResponse
  let responseText = ""
  try {
    httpResponse = await fetchImpl(url, {
      method: "POST",
      headers: requestHeaders({ authorization, version }),
      body: JSON.stringify(body ?? {}),
      signal: combinedSignal,
    })
    responseText = await httpResponse.text()
  } catch (requestError) {
    if (timeoutController.signal.aborted && !signal?.aborted) {
      throw new UpstreamError(`请求超时（${headTimeoutMs()} 毫秒）`, { status: 504, code: "upstream_timeout" })
    }
    throw requestError
  } finally {
    clearTimeout(timeoutHandle)
    signal?.removeEventListener("abort", onOuterAbort)
  }
  let parsedJson = null
  try {
    parsedJson = JSON.parse(responseText)
  } catch {
  }
  if (!httpResponse.ok || !parsedJson || parsedJson.success === false) {
    throw new UpstreamError(parsedJson?.message || parsedJson?.msg || responseText.slice(0, 200) || `HTTP ${httpResponse.status}`, {
      status: httpResponse.status,
      code: String(parsedJson?.code || ""),
      body: responseText.slice(0, 2000),
      retryAfter: httpResponse.headers?.get?.("retry-after") || "",
    })
  }
  return parsedJson
}

export async function fetchUserId({ authorization, fetchImpl = resolveFetch(), signal } = {}) {
  const failureReasons = []
  let lastError = null
  for (const version of ["v1", "v2"]) {
    try {
      const userPayload = await postJson(`${userBase()}/user/getUser`, {
        authorization,
        body: {},
        version,
        fetchImpl,
        signal,
      })
      const userId = String(userPayload?.data?.userDomainId || userPayload?.data?.userId || "")
      if (userId) return userId
      failureReasons.push(`getUser ${version}: 响应里没有 userDomainId`)
    } catch (requestError) {
      if (requestError?.status !== 404 && requestError?.status !== 405) throw requestError
      lastError = requestError
      failureReasons.push(`getUser ${version}: ${String(requestError?.message || requestError)}`)
    }
  }
  throw new UpstreamError(`换 userId 失败：${failureReasons.join(" | ")}`, { body: String(lastError?.body || "").slice(0, 500) })
}

export async function verifyAuthorization({ authorization, fetchImpl = resolveFetch(), signal } = {}) {
  const failureReasons = []
  let definitiveRejection = false
  for (const version of ["v1", "v2"]) {
    try {
      const userPayload = await postJson(`${userBase()}/user/getUser`, {
        authorization,
        body: {},
        version,
        fetchImpl,
        signal,
      })
      const userId = String(userPayload?.data?.userDomainId || userPayload?.data?.userId || "")
      if (!userId) {
        failureReasons.push(`getUser ${version}: 响应里没有 userDomainId`)
        continue
      }
      return { ok: true, userId, version }
    } catch (verifyError) {
      const verifyStatus = Number(verifyError?.status) || 0
      if (verifyStatus === 401 || verifyStatus === 406) definitiveRejection = true
      failureReasons.push(`getUser ${version}: ${String(verifyError?.message || verifyError)}`)
    }
  }
  return { ok: false, reason: failureReasons.join(" | "), definitive: definitiveRejection }
}

export async function postChat({
  authorization,
  userId,
  dialogue,
  prompt = "",
  thinking = false,
  webSearch = false,
  forceLlm = false,
  sessionId = "",
  attachment,
  signal,
  fetchImpl = resolveFetch(),
  tid,
} = {}) {
  const requestBody = {
    userId,
    sessionId,
    applicationType: "chat",
    applicationId: "",
    sourceChannel: sourceChannel(),
    dialogueInput: {
      dialogue,
      prompt,
      inputTime: localIso(),
      enableForceLlm: !!forceLlm,
      enableForceNetworkSearch: !!webSearch,
      enableModelThinking: !!thinking,
      enableAllNetworkSearch: false,
      enableKnowledgeAndNetworkSearch: false,
      enableRegenerate: false,
      versionInfo: { h5Version: h5Version() },
      extInfo: "{}",
      sortInfo: {},
      toolSetting: { imageToolSetting: { enableLlmDescribe: true } },
      ...(attachment ? { attachment } : {}),
    },
  }
  const headController = new AbortController()
  const onCallerAbort = () => headController.abort()
  if (signal) {
    if (signal.aborted) headController.abort()
    else signal.addEventListener("abort", onCallerAbort, { once: true })
  }
  let headTimer
  const headTimeout = new Promise((_, reject) => {
    headTimer = setTimeout(() => {
      headController.abort()
      reject(new UpstreamError("上游响应头超时：云盘迟迟不接这次对话", { status: 504, code: "upstream_timeout" }))
    }, headTimeoutMs())
  })
  let httpResponse
  try {
    httpResponse = await Promise.race([
      fetchImpl(`${AI_BASE}/api/outer/assistant/chat/v2/add`, {
        method: "POST",
        headers: requestHeaders({ authorization, version: "v1", accept: "text/event-stream", tid }),
        body: JSON.stringify(requestBody),
        signal: headController.signal,
      }),
      headTimeout,
    ])
  } catch (headError) {
    signal?.removeEventListener("abort", onCallerAbort)
    throw headError
  } finally {
    clearTimeout(headTimer)
  }
  return { res: httpResponse, body: requestBody, detachHeadAbort: () => signal?.removeEventListener("abort", onCallerAbort) }
}

export async function getAccountConfig({ authorization, userId, fetchImpl = resolveFetch(), signal } = {}) {
  const configResponse = await postJson(`${AI_BASE}/api/outer/assistant/chat/config/get`, {
    authorization,
    body: { userId, sourceChannel: sourceChannel(), versionInfo: { h5Version: h5Version() } },
    version: "v2",
    fetchImpl,
    signal,
  })
  return configResponse.data || {}
}

export async function switchModel({ authorization, userId, modelType, thinking, networkSearch, fetchImpl = resolveFetch(), signal } = {}) {
  const requestBody = { userId, sourceChannel: sourceChannel(), modelType }
  if (thinking !== undefined) requestBody.modelThinkingStatus = !!thinking
  if (networkSearch !== undefined) requestBody.networkSearchStatus = !!networkSearch
  return postJson(`${AI_BASE}/api/outer/assistant/chat/config`, {
    authorization,
    body: requestBody,
    version: "v2",
    fetchImpl,
    signal,
  })
}

export function localIso(date = new Date()) {
  const padNumber = (value, width = 2) => String(Math.abs(value)).padStart(width, "0")
  const offsetMinutes = -date.getTimezoneOffset()
  const offsetSign = offsetMinutes >= 0 ? "+" : "-"
  return (
    `${date.getFullYear()}-${padNumber(date.getMonth() + 1)}-${padNumber(date.getDate())}T` +
    `${padNumber(date.getHours())}:${padNumber(date.getMinutes())}:${padNumber(date.getSeconds())}.` +
    `${padNumber(date.getMilliseconds(), 3)}${offsetSign}${padNumber(Math.trunc(offsetMinutes / 60))}:${padNumber(offsetMinutes % 60)}`
  )
}

