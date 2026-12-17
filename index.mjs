import {
  accountModels,
  accountQueueBusy,
  beginSameModelTurn,
  cachedModelInputLimit,
  endSameModelTurn,
  ensureModel,
  ensureUserId,
  modelSwitchNeeded,
  primeUserId,
  resolveModelType,
  runAccountExclusive,
} from "./src/account.mjs"
import { AI_BASE, fetchUserId, verifyAuthorization } from "./src/api.mjs"
import { LOGIN_PAGE, findBrowser, startLoginWindow } from "./src/cdp-login.mjs"
import { estimateTokens, runTurn } from "./src/chat.mjs"
import { accountLabel, isExpired, maskPhone, normalizeCredential } from "./src/credential.mjs"
import { CODES, KEPT_HEADER, errorResponse, jsonError, notImplemented, signInRequired } from "./src/errors.mjs"
import { ICON } from "./src/icon.mjs"
import { PROVIDER, PROVIDER_NAME, fallbackModels, fromAccountConfig } from "./src/models.mjs"
import { contentToText } from "./src/prompt.mjs"
import { budgetForModelInputLimit } from "./src/prompt.mjs"
import { createQrLoginMethod } from "./src/qr-login.mjs"
import { createSmsLoginMethod } from "./src/sms-login.mjs"
import { formatTokens, readTokenBenefit } from "./src/usage.mjs"
import { ATTACH, contentFingerprintOf, dataUrlToBuffer, imageUrlOf, remoteUrlToBuffer, uploadName, uploadToCloud } from "./src/upload.mjs"
import { createLocalTools } from "./src/local-tools.mjs"
import { createGitHubTools } from "./src/github-tools.mjs"
import { createAgentRuntime } from "./src/agent-runtime.mjs"
import { createBrowserTools } from "./src/browser-tools.mjs"

const PROVIDER_SDK = "@ai-sdk/openai-compatible"

const BROWSER_MISSING_TEXT = "本机没有可用的 Chrome 或 Edge，登录窗口开不了。请先安装 Chrome 或 Edge，再重试。"

function browserWindowUnavailable(instructionsText = BROWSER_MISSING_TEXT) {
  return {
    url: "",
    opened: true,
    method: "auto",
    instructions: instructionsText,
    async callback() {
      return { type: "failed", error: instructionsText }
    },
  }
}

const BROWSER_DISABLED_TEXT = "浏览器登录被环境变量 MCLOUD_DISABLE_CDP 关掉了。删掉这个环境变量再试。"

const MAX_ATTACHMENTS = 8

const DEFAULT_MAX_CONCURRENCY = 4
const HIGHEST_MAX_CONCURRENCY = 8

function maximumConcurrency() {
  const configuredValue = Number(process.env.MCLOUD_MAX_CONCURRENCY)
  if (Number.isFinite(configuredValue) && configuredValue >= 1 && configuredValue <= HIGHEST_MAX_CONCURRENCY) {
    return Math.floor(configuredValue)
  }
  return DEFAULT_MAX_CONCURRENCY
}

async function collectAttachment({ authorization, messages, signal }) {
  const lastUser = [...(messages || [])].reverse().find((messageEntry) => messageEntry?.role === "user")
  if (!lastUser || !Array.isArray(lastUser.content)) return null

  const fileList = []
  const attachmentTypes = new Set()
  const unreadableParts = []
  const unreadableIndexes = new Set()
  const sentFingerprints = new Set()

  const addFileEntry = (fileId, fileName) => {
    if (fileList.length >= MAX_ATTACHMENTS) return
    if (fileList.some((existingFile) => existingFile.fileId === fileId)) return
    fileList.push({ fileId, name: fileName })
  }

  const acceptUpload = (contentFingerprint, partIndex, currentPartType) => {
    if (sentFingerprints.has(contentFingerprint)) return true
    if (fileList.length < MAX_ATTACHMENTS) return true
    unreadableParts.push(`${currentPartType}（超过单轮附件上限）`)
    unreadableIndexes.add(partIndex)
    return false
  }

  for (const [partIndex, contentPart] of lastUser.content.entries()) {
    const partType = contentPart?.type
    const isAttachmentPart =
      partType === "image_url" || partType === "image" || partType === "file" || partType === "input_file"
    if (!isAttachmentPart) continue
    if (partType === "image_url" || partType === "image") {
      const imageUrl = imageUrlOf(contentPart)
      if (!imageUrl) {
        unreadableParts.push("一张图片（没有内容）")
        unreadableIndexes.add(partIndex)
        continue
      }
      const imageFile = dataUrlToBuffer(imageUrl) || (await remoteUrlToBuffer(imageUrl, { signal }))
      if (!imageFile) {
        throw Object.assign(new Error("附件图片无法读取：只支持 data: base64 或 http(s) 链接，且内容不能为空"), {
          status: 400,
          code: CODES.invalidRequest,
        })
      }
      const imageFingerprint = contentFingerprintOf(imageFile.buffer)
      if (!acceptUpload(imageFingerprint, partIndex, "一张图片")) continue
      if (sentFingerprints.has(imageFingerprint)) continue
      const uploadedImage = await uploadToCloud({
        authorization,
        buffer: imageFile.buffer,
        name: uploadName(imageFile.buffer, "", imageFile.mime),
        mime: imageFile.mime,
        signal,
      })
      sentFingerprints.add(imageFingerprint)
      attachmentTypes.add(ATTACH.image)
      addFileEntry(uploadedImage.fileId, uploadedImage.name)
      continue
    }
    if (contentPart?.type === "file" || contentPart?.type === "input_file") {
      const documentName = contentPart.filename || contentPart.file?.filename || contentPart.name || "file"
      const inlineText = contentPart.text || contentPart.content || contentPart.file?.text
      const documentSource =
        contentPart.file?.file_data || contentPart.file_data || contentPart.data || contentPart.file?.data
      if (!documentSource && typeof inlineText === "string" && inlineText) continue
      if (!documentSource) {
        unreadableParts.push(`文件 ${documentName}（没有内容）`)
        unreadableIndexes.add(partIndex)
        continue
      }
      const documentFile = dataUrlToBuffer(documentSource) || (await remoteUrlToBuffer(documentSource, { signal }))
      if (!documentFile) {
        throw Object.assign(new Error("附件文档无法读取：只支持 data: base64 或 http(s) 链接，且内容不能为空"), {
          status: 400,
          code: CODES.invalidRequest,
        })
      }
      const documentFingerprint = contentFingerprintOf(documentFile.buffer)
      if (!acceptUpload(documentFingerprint, partIndex, `文件 ${documentName}`)) continue
      if (sentFingerprints.has(documentFingerprint)) continue
      const uploadedDocument = await uploadToCloud({
        authorization,
        buffer: documentFile.buffer,
        name: uploadName(documentFile.buffer, documentName, documentFile.mime),
        mime: documentFile.mime,
        signal,
      })
      sentFingerprints.add(documentFingerprint)
      attachmentTypes.add(ATTACH.document)
      addFileEntry(uploadedDocument.fileId, uploadedDocument.name)
    }
  }

  const unreadable = unreadableParts.length ? { unreadableParts, unreadableIndexes: [...unreadableIndexes] } : null
  if (!fileList.length) return unreadable ? { attachment: null, ...unreadable } : null
  return { attachment: { attachmentTypeList: [...attachmentTypes], fileList }, ...(unreadable || {}) }
}

function replaceUnreadableAttachmentParts(messages, unreadableIndexes) {
  if (!unreadableIndexes?.length) return messages
  const lastUserIndex = messages.map((messageEntry) => messageEntry?.role).lastIndexOf("user")
  if (lastUserIndex < 0) return messages
  const lastUser = messages[lastUserIndex]
  if (!Array.isArray(lastUser?.content)) return messages
  const placeholderIndexes = new Set(unreadableIndexes)
  const rewrittenContent = lastUser.content.map((contentPart, partIndex) => {
    if (!placeholderIndexes.has(partIndex)) return contentPart
    const isImagePart = contentPart?.type === "image_url" || contentPart?.type === "image"
    const partName = isImagePart
      ? "一张图片"
      : contentPart?.filename || contentPart?.file?.filename || contentPart?.name || "未命名"
    return { type: "text", text: `（附件「${partName}」没有送到云端，你看不到它的内容；不要猜它的内容）` }
  })
  const rewrittenMessages = [...messages]
  rewrittenMessages[lastUserIndex] = { ...lastUser, content: rewrittenContent }
  return rewrittenMessages
}

function readRawCredential(auth) {
  if (!auth) return ""
  if (typeof auth === "string") return auth
  for (const field of ["key", "access"]) if (typeof auth[field] === "string" && auth[field]) return auth[field]
  return ""
}

function credentialOf(auth) {
  const rawToken = readRawCredential(auth)
  if (!rawToken) {
    return {
      ok: false,
      missing: true,
      response: signInRequired(
        "还没有登录：给「移动云盘灵犀」添加账号，用浏览器登录一次",
      ),
    }
  }
  const normalizedCredential = normalizeCredential(rawToken)
  if (!normalizedCredential.ok) return { ok: false, missing: false, response: signInRequired(normalizedCredential.message) }
  primeUserId(normalizedCredential.credential.authorization, auth?.uid)
  return { ok: true, credential: normalizedCredential.credential }
}

async function readAuthSafe(getAuth) {
  try {
    return await getAuth()
  } catch {
    return undefined
  }
}

async function credentialFromHost(getAuth) {
  const rawAuth = await readAuthSafe(getAuth)
  if (rawAuth === undefined)
    return {
      ok: false,
      missing: false,
      response: jsonError(
        503,
        "读账号凭据失败：宿主没有把账号交出来。重发一次；还不行就重新登录这个插件一次。",
        CODES.upstreamUnavailable,
        undefined,
        KEPT_HEADER,
      ),
    }
  return credentialOf(rawAuth)
}

const expiryConfirmations = (globalThis.__magpieMcloudExpiryConfirm ??= new Map())
const expiryInflight = (globalThis.__magpieMcloudExpiryInflight ??= new Map())
const EXPIRY_CACHE_ENTRIES = 200
const usageReports = (globalThis.__magpieMcloudUsageReports ??= new Map())
const USAGE_CACHE_ENTRIES = 200

function rememberUsage(cacheKey, report, failed) {
  if (!usageReports.has(cacheKey) && usageReports.size >= USAGE_CACHE_ENTRIES) {
    const oldestKey = usageReports.keys().next().value
    if (oldestKey !== undefined) usageReports.delete(oldestKey)
  }
  usageReports.set(cacheKey, { at: Date.now(), failed, report })
}

async function expiredForReal(credential, signal) {
  if (!isExpired(credential)) return false
  const cacheKey = credential.authorization
  const cached = expiryConfirmations.get(cacheKey)
  if (cached && Date.now() - cached.checkedAt < 10 * 60_000) return !cached.alive
  const pendingConfirmation = expiryInflight.get(cacheKey)
  if (pendingConfirmation) return pendingConfirmation
  const confirmationTask = (async () => {
    const verification = await verifyAuthorization({ authorization: cacheKey, signal }).catch(() => ({ ok: false, definitive: false }))
    if (!verification.ok && !verification.definitive) return false
    if (!expiryConfirmations.has(cacheKey) && expiryConfirmations.size >= EXPIRY_CACHE_ENTRIES) {
      const oldestKey = expiryConfirmations.keys().next().value
      if (oldestKey !== undefined) expiryConfirmations.delete(oldestKey)
    }
    expiryConfirmations.set(cacheKey, { checkedAt: Date.now(), alive: verification.ok })
    return !verification.ok
  })()
  expiryInflight.set(cacheKey, confirmationTask)
  try {
    return await confirmationTask
  } finally {
    expiryInflight.delete(cacheKey)
  }
}

function expiredResponse(credential) {
  return jsonError(
    401,
    `令牌已在 ${credential.expiresAt} 过期：重新登录云盘、粘一条新的 Basic 令牌即可（不用重启）`,
    CODES.sessionExpired,
    "authentication_error",
  )
}

async function verifyCredential(authorization, signal) {
  const verification = await verifyAuthorization({ authorization, signal })
  if (verification.ok) return { ok: true, userId: verification.userId, definitive: true }
  return { ok: false, reason: verification.reason || "令牌没通过校验", definitive: verification.definitive !== false }
}

function successFrom(loginResult) {
  const maskedAccount = maskPhone(loginResult.account) || String(loginResult.account || "") || "云盘账号"
  return {
    key: loginResult.authorization,
    accountId: maskedAccount,
    ...(loginResult.userId ? { uid: loginResult.userId } : {}),
    ...(loginResult.expiresAt ? { expires: loginResult.expiresAt } : {}),
    metadata: { kind: "mcloud-basic", phone: maskedAccount, ...(loginResult.unverified ? { unverified: true } : {}) },
    type: "success",
  }
}

function pastedTokenSuccess(pastedText, userId) {
  const normalizedCredential = normalizeCredential(pastedText)
  const loginResult = {
    account: normalizedCredential.credential.account,
    userId,
    expiresAt: normalizedCredential.credential.expiresAt,
  }
  loginResult.authorization = normalizedCredential.credential.authorization
  return successFrom(loginResult)
}

async function modelCapabilities({ authorization, modelType, signal }) {
  if (!modelType) return { thinking: true, search: true }
  const catalog = await accountModels({ authorization, signal }).catch(() => [])
  const matchingModel = catalog.find((modelEntry) => modelEntry.code === modelType)
  return {
    thinking: matchingModel ? matchingModel.thinking !== false : true,
    search: matchingModel ? matchingModel.search !== false : true,
  }
}

function fallbackCatalog(reason) {
  const catalog = fallbackModels()
  try {
    catalog[Symbol.for("magpie.fellBack")] = true
    catalog[Symbol.for("magpie.fellBackWhy")] = reason
  } catch {}
  return catalog
}

function usageOf(turnResult) {
  const promptTokens =
    turnResult.billedPromptTokens > 0
      ? turnResult.billedPromptTokens
      : estimateTokens(turnResult.promptText) + estimateTokens(turnResult.dialogue)
  const completionTokens =
    turnResult.billedCompletionTokens > 0
      ? turnResult.billedCompletionTokens
      : estimateTokens(turnResult.text) + estimateTokens(turnResult.reasoning)
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
  }
}

function webSearchEnabled({ env = process.env, body = {} } = {}) {
  const configuredValue = String(env.MCLOUD_WEB_SEARCH ?? "").trim().toLowerCase()
  if (configuredValue === "1" || configuredValue === "true" || configuredValue === "on") return true
  if (configuredValue === "0" || configuredValue === "false" || configuredValue === "off") return false
  const requestValue = body.web_search ?? body.webSearch
  return requestValue === true || requestValue === 1 || requestValue === "1"
}

function thinkingEnabled({ env = process.env, body = {} } = {}) {
  const configuredValue = String(env.MCLOUD_THINKING ?? "").trim().toLowerCase()
  if (configuredValue === "1" || configuredValue === "true" || configuredValue === "on") return true
  if (configuredValue === "0" || configuredValue === "false" || configuredValue === "off") return false
  const requestValue = body.thinking ?? body.reasoning?.effort ?? body.reasoning_effort
  if (requestValue === false || requestValue === 0 || requestValue === "0") return false
  if (requestValue === true || requestValue === 1 || requestValue === "1") return true
  if (typeof requestValue !== "string") return false
  const level = requestValue.trim().toLowerCase()
  return level !== "" && level !== "none" && level !== "off" && level !== "false"
}

function turnErrorResponse(turnResult) {
  return errorResponse({ message: turnResult.error, code: turnResult.code, status: turnResult.status || 502 })
}

function attachmentFailure(attachmentError) {
  if (attachmentError?.name === "AbortError") return errorResponse(attachmentError)
  const failureMessage = `附件上传失败：${String(attachmentError?.message || attachmentError)}。文件没有送到云盘；去掉附件重发，或稍后再试。`
  const upstreamStatus = Number(attachmentError?.status) || 0
  const normalizedStatus = upstreamStatus >= 400 && upstreamStatus <= 599 ? upstreamStatus : 502
  return errorResponse(
    Object.assign(new Error(failureMessage), { status: normalizedStatus, code: attachmentError?.code, retryAfter: attachmentError?.retryAfter }),
  )
}

export const LingxiPlugin = async (input, options) => {
  if (typeof options?.fetch === "function") globalThis.__magpieMcloudFetch = options.fetch
  const browserTools = createBrowserTools()
  const localTools = createLocalTools()
  const gitHubTools = createGitHubTools()
  const hostTools = { ...browserTools, ...localTools, ...gitHubTools }
  const agentRuntime = createAgentRuntime({ hostTools })
  return {
    async config(providerConfig) {
      providerConfig.provider ??= {}
      providerConfig.provider[PROVIDER] ??= {
        name: PROVIDER_NAME,
        npm: PROVIDER_SDK,
        api: AI_BASE,
        models: fallbackModels(),
      }
    },

    auth: {
      provider: PROVIDER,
      icon: ICON,
      maxConcurrency: maximumConcurrency(),
      options: [],

      methods: [
        createQrLoginMethod({ verifyCredential }),
        createSmsLoginMethod({ verifyCredential }),
        {
          type: "oauth",
          label: "浏览器登录（自己点）",
          async authorize() {
            if (process.env.MCLOUD_DISABLE_CDP === "1") return browserWindowUnavailable(BROWSER_DISABLED_TEXT)
            if (!findBrowser(process.env)) return browserWindowUnavailable()
            return {
              url: "",
              opened: true,
              method: "auto",
              instructions:
                "点「继续」后插件会打开一个专门的登录窗口：在里面用短信、扫码或密码登录云盘（滑块验证码要拖一下）。" +
                "登录成功后插件自动取令牌并关掉窗口，不用再点一次。这个窗口是临时的。",
              async callback({ signal } = {}) {
                let loginSession
                try {
                  loginSession = await startLoginWindow({ url: LOGIN_PAGE })
                } catch (launchError) {
                  const launchMessage = String(launchError?.message || launchError)
                  return { type: "failed", error: `登录窗口没打开。${launchMessage}` }
                }
                try {
                  await loginSession
                    .showNotice("这是插件开的临时登录窗口：登录完成后插件会自动取令牌并关掉本窗口。")
                    .catch(() => null)
                  const captured = await loginSession.waitForCredential({ verify: verifyCredential, signal })
                  if (captured.ok) {
                    return successFrom({
                      authorization: captured.authorization,
                      account: captured.account,
                      userId: captured.userId,
                      unverified: captured.unverified,
                      expiresAt: normalizeCredential(captured.authorization).credential?.expiresAt || null,
                    })
                  }
                  return { type: "failed", error: `${captured.reason}。请重新点登录。` }
                } finally {
                  loginSession.stop()
                }
              },
            }
          },
        },
        {
          type: "api",
          label: "粘贴令牌",
          placeholder: "Basic 令牌，或 mobile:手机号:令牌",
          prompts: [
            {
              type: "password",
              key: "token",
              message: "云盘令牌（Basic … 或 手机号:令牌）",
              placeholder: "Basic bW9iaWxlOjEzODAwMTM4MDAwOnRva2Vu",
              validate: (value) => (normalizeCredential(value).ok ? undefined : "认不出这是令牌：需要整条 Basic … 或 手机号:令牌"),
            },
          ],
          async authorize(inputs, { signal } = {}) {
            const pastedText = String(inputs?.token || "")
            const normalizedCredential = normalizeCredential(pastedText)
            if (!normalizedCredential.ok) return { type: "failed", error: normalizedCredential.message }
            try {
              const userId = await fetchUserId({ authorization: normalizedCredential.credential.authorization, signal })
              return pastedTokenSuccess(pastedText, userId)
            } catch (verifyError) {
              return {
                type: "failed",
                error: `这条令牌没通过云盘校验：${String(verifyError?.message || verifyError)}`,
              }
            }
          },
        },
      ],

      async loader(getAuth) {
        return {
          baseURL: `${AI_BASE}/v1`,
          apiKey: "",
          async fetch(reqInput, init) {
            const url =
              typeof reqInput === "string"
                ? reqInput
                : reqInput instanceof URL
                  ? reqInput.toString()
                  : (reqInput?.url ?? "")
            const pathname = (() => {
              try {
                return new URL(url, AI_BASE).pathname
              } catch {
                return ""
              }
            })()

            const credentialState = await credentialFromHost(getAuth)
            if (!credentialState.ok) return credentialState.response
            const credential = credentialState.credential
            if (await expiredForReal(credential, init?.signal)) return expiredResponse(credential)

            if (/\/models$/.test(pathname)) {
              try {
                const models = await accountModels({ authorization: credential.authorization, signal: init?.signal })
                return Response.json({
                  object: "list",
                  data: models.map((accountModel) => ({
                    id: accountModel.code,
                    object: "model",
                    owned_by: PROVIDER_NAME,
                  })),
                })
              } catch (errorObject) {
                return errorResponse(errorObject)
              }
            }

            const modelRetrieveMatch = pathname.match(/\/models\/([^/]+)$/)
            if (modelRetrieveMatch) {
              let requestedModelId
              try {
                requestedModelId = decodeURIComponent(modelRetrieveMatch[1])
              } catch {
                return jsonError(400, "模型 id 含非法百分号转义：用正确的模型 id 再试", CODES.invalidRequest, "invalid_request", KEPT_HEADER)
              }
              try {
                const models = await accountModels({ authorization: credential.authorization, signal: init?.signal })
                const matchingModel = models.find((accountModel) => accountModel.code === requestedModelId)
                if (!matchingModel) {
                  return jsonError(404, `账号清单里没有模型 ${requestedModelId}：换一个模型再试`, CODES.modelNotFound, "model_not_found", KEPT_HEADER)
                }
                return Response.json({ id: matchingModel.code, object: "model", owned_by: PROVIDER_NAME })
              } catch (errorObject) {
                return errorResponse(errorObject)
              }
            }

            if (!/\/chat\/completions$/.test(pathname)) return notImplemented(pathname || url)

            let bodyText = init?.body
            if (bodyText == null && reqInput instanceof Request) {
              try {
                bodyText = await reqInput.text()
              } catch {
                return jsonError(400, "请求体读取失败：请重发一次完整的 JSON 请求", CODES.invalidRequest, undefined, KEPT_HEADER)
              }
            }
            if (bodyText instanceof Uint8Array) bodyText = new TextDecoder().decode(bodyText)
            if (typeof bodyText !== "string" || !bodyText.trim()) {
              return jsonError(400, "请求体为空或不是 JSON 字符串", CODES.invalidRequest, undefined, KEPT_HEADER)
            }
            let parsedBody
            try {
              parsedBody = JSON.parse(bodyText)
            } catch {
              return jsonError(400, "请求体不是合法 JSON", CODES.invalidRequest, undefined, KEPT_HEADER)
            }

            if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) {
              return jsonError(400, "请求体必须是 JSON 对象", CODES.invalidRequest, undefined, KEPT_HEADER)
            }
            if (!Array.isArray(parsedBody.messages) || !parsedBody.messages.length) {
              return jsonError(400, "请求体至少要有一条消息", CODES.invalidRequest, undefined, KEPT_HEADER)
            }

            const modelId = String(parsedBody.model ?? "")
            const abortController = new AbortController()
            const outerSignal = init?.signal ?? (reqInput instanceof Request ? reqInput.signal : undefined)
            const onOuterAbort = () => abortController.abort()
            if (outerSignal) {
              if (outerSignal.aborted) abortController.abort()
              else outerSignal.addEventListener("abort", onOuterAbort, { once: true })
            }
            const releaseOuterAbort = () => outerSignal?.removeEventListener?.("abort", onOuterAbort)

            let userId
            let resolvedModelType = ""
            try {
              userId = await ensureUserId({ authorization: credential.authorization, signal: abortController.signal })
              if (modelId) {
                resolvedModelType = await resolveModelType({ authorization: credential.authorization, modelId, signal: abortController.signal })
              }
            } catch (errorObject) {
              releaseOuterAbort()
              return errorResponse(errorObject)
            }
            if (modelId && !resolvedModelType) {
              releaseOuterAbort()
              return jsonError(404, `账号清单里没有模型 ${modelId}：换一个模型再试`, CODES.modelNotFound, "model_not_found", { "X-Magpie-Sign-In": "kept" })
            }

            const modelCapabilitiesResult = await modelCapabilities({ authorization: credential.authorization, modelType: resolvedModelType, signal: abortController.signal })
            let attachment = null
            let unreadableAttachmentIndexes = []
            try {
              const attachmentResult = await collectAttachment({ authorization: credential.authorization, messages: parsedBody.messages || [], signal: abortController.signal })
              attachment = attachmentResult?.attachment || null
              unreadableAttachmentIndexes = attachmentResult?.unreadableIndexes || []
            } catch (attachmentError) {
              releaseOuterAbort()
              return attachmentFailure(attachmentError)
            }
            let turnMessages = replaceUnreadableAttachmentParts(parsedBody.messages || [], unreadableAttachmentIndexes)
            const initialSystemText = (parsedBody.messages || [])
              .filter((messageEntry) => messageEntry?.role === "system" || messageEntry?.role === "developer")
              .map((messageEntry) => contentToText(messageEntry.content))
              .filter(Boolean)
              .join("\n\n")
            const thinkingRequested = thinkingEnabled({ body: parsedBody }) && modelCapabilitiesResult.thinking
            const executeTurn = async ({ messages, systemParts = [], agentMode = false, onDelta = () => {}, onReasoning = () => {}, onModel = () => {} }) => {
              if (resolvedModelType) {
                await ensureModel({ authorization: credential.authorization, modelType: resolvedModelType, signal: abortController.signal })
              }
              const turnTask = runTurn({
                authorization: credential.authorization,
                userId,
                messages,
                tools: [],
                attachment,
                system: initialSystemText,
                systemParts,
                agentMode,
                thinking: thinkingRequested,
                webSearch: webSearchEnabled({ body: parsedBody }) && modelCapabilitiesResult.search,
                budget: budgetForModelInputLimit(cachedModelInputLimit({ authorization: credential.authorization, modelType: resolvedModelType })),
                signal: abortController.signal,
                onDelta,
                onReasoning,
                onModel,
              })
              if (modelSwitchNeeded({ authorization: credential.authorization, modelType: resolvedModelType }) || accountQueueBusy(credential.authorization)) {
                return runAccountExclusive(credential.authorization, () => turnTask, abortController.signal)
              }
              beginSameModelTurn(credential.authorization)
              return turnTask.finally(() => endSameModelTurn(credential.authorization))
            }

            const wantsStream = parsedBody.stream !== false
            const messageId = `chatcmpl-${crypto.randomUUID()}`
            const created = Math.floor(Date.now() / 1000)
            let streamModel = modelId || resolvedModelType
            const turnContext = { directory: input?.directory || process.cwd(), abort: abortController.signal }
            const sendJson = (body) => Response.json(body)
            const buildFinalResponse = (turnResult) => {
              if (turnResult.error) return turnErrorResponse(turnResult)
              if (turnResult.card && !String(turnResult.text || "").trim()) {
                return jsonError(400, "上游把这句话当成了功能请求，返回了推荐卡片（没有真正回答）。换个说法再试一次。", CODES.invalidRequest, undefined, KEPT_HEADER)
              }
              const visibleReasoning = thinkingRequested ? String(turnResult.reasoning || "") : ""
              if (!String(turnResult.text || "").trim() && !visibleReasoning.trim()) {
                return jsonError(502, "上游返回空正文：这轮没有生成内容，也没有报错。请再试一次。", CODES.emptyContent, undefined, KEPT_HEADER)
              }
              return sendJson({
                id: messageId,
                object: "chat.completion",
                created,
                model: turnResult.model || modelId || resolvedModelType,
                choices: [{
                  index: 0,
                  message: { role: "assistant", content: turnResult.text || "", ...(visibleReasoning ? { reasoning_content: visibleReasoning } : {}) },
                  finish_reason: turnResult.code === "upstream_truncated" ? "length" : "stop",
                }],
                usage: usageOf(turnResult),
              })
            }
            try {
              const textEncoder = new TextEncoder()
              const streamHeaders = { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive" }
              const encodeStreamFrame = (deltaObject, finishReason = null) =>
                textEncoder.encode(`data: ${JSON.stringify({ id: messageId, object: "chat.completion.chunk", created, model: streamModel, choices: [{ index: 0, delta: deltaObject, finish_reason: finishReason }] })}\n\n`)
              const finalSseResponse = (turnResult) => {
                const visibleReasoning = thinkingRequested ? String(turnResult.reasoning || "") : ""
                const stream = new ReadableStream({
                  start(streamController) {
                    streamController.enqueue(encodeStreamFrame({ role: "assistant", content: "" }))
                    if (visibleReasoning) streamController.enqueue(encodeStreamFrame({ reasoning_content: visibleReasoning }))
                    streamController.enqueue(encodeStreamFrame({ content: turnResult.text || "" }))
                    streamController.enqueue(encodeStreamFrame({}, turnResult.code === "upstream_truncated" ? "length" : "stop"))
                    streamController.enqueue(textEncoder.encode("data: [DONE]\n\n"))
                    streamController.close()
                  },
                  cancel() {
                    abortController.abort()
                  },
                })
                return new Response(stream, { status: 200, headers: streamHeaders })
              }
              if (!wantsStream) {
                const agentOutcome = await agentRuntime.run({
                  executeTurn,
                  messages: turnMessages,
                  context: turnContext,
                  onModel: (realModel) => { if (realModel) streamModel = realModel },
                  signal: abortController.signal,
                })
                return buildFinalResponse(agentOutcome.turnResult)
              }

              const pendingEvents = []
              let firstEventResolve
              let firstEventSettled = false
              const firstEvent = new Promise((resolve) => {
                firstEventResolve = resolve
              })
              let streamController = null
              let streamStarted = false
              let streamClosed = false
              const sendLiveFrame = (deltaObject, finishReason = null) => {
                if (!streamStarted || streamClosed) {
                  pendingEvents.push({ deltaObject, finishReason })
                  return
                }
                streamController.enqueue(encodeStreamFrame(deltaObject, finishReason))
              }
              const sendLiveDelta = (deltaText) => {
                if (!deltaText) return
                sendLiveFrame({ content: deltaText })
                if (!firstEventSettled) {
                  firstEventSettled = true
                  firstEventResolve()
                }
              }
              const sendLiveReasoning = (reasoningDelta) => {
                if (!thinkingRequested || !reasoningDelta) return
                sendLiveFrame({ reasoning_content: reasoningDelta })
                if (!firstEventSettled) {
                  firstEventSettled = true
                  firstEventResolve()
                }
              }
              const agentTask = agentRuntime.run({
                executeTurn,
                messages: turnMessages,
                context: turnContext,
                onDelta: sendLiveDelta,
                onReasoning: sendLiveReasoning,
                onModel: (realModel) => { if (realModel) streamModel = realModel },
                signal: abortController.signal,
              })
              const firstOutcome = await Promise.race([
                firstEvent.then(() => ({ type: "event" })),
                agentTask.then(
                  (agentOutcome) => ({ type: "done", agentOutcome }),
                  (agentError) => ({ type: "error", agentError }),
                ),
              ])
              if (firstOutcome.type === "error") return errorResponse(firstOutcome.agentError)
              if (firstOutcome.type === "done") {
                const turnResult = firstOutcome.agentOutcome.turnResult
                if (turnResult.error) return buildFinalResponse(turnResult)
                if (turnResult.card && !String(turnResult.text || "").trim()) return buildFinalResponse(turnResult)
                const visibleReasoning = thinkingRequested ? String(turnResult.reasoning || "") : ""
                if (!String(turnResult.text || "").trim() && !visibleReasoning.trim()) {
                  return jsonError(502, "上游返回空正文：这轮没有生成内容，也没有报错。请再试一次。", CODES.emptyContent, undefined, KEPT_HEADER)
                }
                return finalSseResponse(turnResult)
              }

              const finishLiveStream = (agentOutcome) => {
                if (streamClosed) return
                const turnResult = agentOutcome.turnResult
                const visibleReasoning = thinkingRequested ? String(turnResult.reasoning || "") : ""
                if (turnResult.error || (turnResult.card && !String(turnResult.text || "").trim()) || (!String(turnResult.text || "").trim() && !visibleReasoning.trim())) {
                  const message = turnResult.error || (turnResult.card ? "上游把这句话当成了功能请求，返回了推荐卡片。" : "上游返回空正文：这轮没有生成内容。")
                  streamController.enqueue(textEncoder.encode(`data: ${JSON.stringify({ error: { message: String(message), code: turnResult.code || CODES.emptyContent } })}\n\n`))
                  streamController.enqueue(encodeStreamFrame({}, "error"))
                  streamController.enqueue(textEncoder.encode("data: [DONE]\n\n"))
                  streamController.close()
                  streamClosed = true
                  return
                }
                const remainingText = String(turnResult.text || "").slice(String(turnResult.visibleText || "").length)
                if (remainingText) streamController.enqueue(encodeStreamFrame({ content: remainingText }))
                streamController.enqueue(encodeStreamFrame({}, turnResult.code === "upstream_truncated" ? "length" : "stop"))
                streamController.enqueue(textEncoder.encode("data: [DONE]\n\n"))
                streamController.close()
                streamClosed = true
              }
              const failLiveStream = (agentError) => {
                if (streamClosed) return
                streamController.enqueue(textEncoder.encode(`data: ${JSON.stringify({ error: { message: String(agentError?.message || agentError), code: CODES.upstreamError } })}\n\n`))
                streamController.enqueue(encodeStreamFrame({}, "error"))
                streamController.enqueue(textEncoder.encode("data: [DONE]\n\n"))
                streamController.close()
                streamClosed = true
              }
              const stream = new ReadableStream({
                start(controller) {
                  streamController = controller
                  streamStarted = true
                  controller.enqueue(encodeStreamFrame({ role: "assistant", content: "" }))
                  for (const pendingEvent of pendingEvents) {
                    controller.enqueue(encodeStreamFrame(pendingEvent.deltaObject, pendingEvent.finishReason))
                  }
                  pendingEvents.length = 0
                  agentTask.then(finishLiveStream, failLiveStream)
                },
                cancel() {
                  abortController.abort()
                },
              })
              return new Response(stream, { status: 200, headers: streamHeaders })
            } catch (errorObject) {
              return errorResponse(errorObject)
            } finally {
              releaseOuterAbort()
            }
          },
        }
      },

      async usage(getAuth, { signal } = {}) {
        const credentialState = await credentialFromHost(getAuth)
        if (!credentialState.ok) {
          const failureText = await credentialState.response.text().catch(() => "")
          let failureMessage = ""
          try {
            failureMessage = JSON.parse(failureText)?.error?.message || ""
          } catch {}
          return { error: failureMessage || "灵犀令牌不可用，请重新登录", signIn: credentialState.missing ? "expired" : "kept" }
        }
        const activeCredential = credentialState.credential
        const usageCacheKey = activeCredential.authorization
        const cachedUsage = usageReports.get(usageCacheKey)
        if (cachedUsage && Date.now() - cachedUsage.at < (cachedUsage.failed ? 5000 : 60000)) return cachedUsage.report
        const expired = await expiredForReal(activeCredential, signal)
        const until = activeCredential.expiresAt || undefined

        let tokenWindow = null
        let benefitAuthDead = false
        try {
          const userId = await ensureUserId({ authorization: activeCredential.authorization, signal })
          const tokenBenefit = await readTokenBenefit({ authorization: activeCredential.authorization, userId, signal })
          if (tokenBenefit.granted > 0) {
            const knownUsed = Number.isFinite(tokenBenefit.used)
            tokenWindow = {
              name: "Token",
              ...(knownUsed
                ? {
                    used: Math.min(100, Math.round((tokenBenefit.used / tokenBenefit.granted) * 10000) / 100),
                    amount: tokenBenefit.used,
                  }
                : {}),
              limit: tokenBenefit.granted,
              unit: "Token",
              display: `剩余 ${formatTokens(tokenBenefit.balance)}`,
            }
          }
        } catch (benefitError) {
          const benefitStatus = Number(benefitError?.status) || 0
          if (benefitStatus === 401 || benefitStatus === 406) benefitAuthDead = true
          else if (benefitStatus === 429 || benefitStatus >= 500) {
            const transientReport = {
              error: String(benefitError?.message || "额度接口暂时不可用"),
              signIn: "kept",
              windows: [],
            }
            rememberUsage(usageCacheKey, transientReport, true)
            return transientReport
          }
        }

        const usageReport = {
          plan: PROVIDER_NAME,
          user: accountLabel(activeCredential) || undefined,
          until,
          renew: "off",
          signIn: expired || benefitAuthDead ? "expired" : "kept",
          windows: tokenWindow ? [tokenWindow] : [{ name: "Token", aside: true, display: "未读到 Token 额度：以云盘 App 为准" }],
        }
        if (usageReport.signIn === "kept" && tokenWindow) rememberUsage(usageCacheKey, usageReport, false)
        return usageReport
      },
    },

    provider: {
      id: PROVIDER,

      async models(_provider, { auth } = {}) {
        const credentialState = credentialOf(auth)
        if (!credentialState.ok) return fallbackCatalog("未登录：显示内置模型清单")
        if (await expiredForReal(credentialState.credential)) {
          throw Object.assign(new Error("灵犀令牌已过期：重新登录云盘，粘一条新的 Basic 令牌"), { signIn: "expired" })
        }
        try {
          const models = await accountModels({ authorization: credentialState.credential.authorization })
          const catalog = fromAccountConfig({ models })
          return Object.keys(catalog).length ? catalog : fallbackCatalog("账号模型清单为空：显示内置模型清单")
        } catch (catalogError) {
          return fallbackCatalog(`账号模型清单读取失败：${String(catalogError?.message || catalogError)}`)
        }
      },
    },
    tool: hostTools,
  }
}
