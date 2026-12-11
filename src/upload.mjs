import crypto from "node:crypto"

import { UpstreamError, positiveMs, postJson, resolveFetch } from "./api.mjs"

export function uploadTimeoutMs() {
  return positiveMs(process.env.MCLOUD_UPLOAD_TIMEOUT_MS, 60_000)
}

const MAX_REMOTE_ATTACHMENT_BYTES = 20 * 1024 * 1024

function delayWithSignal(milliseconds, signal) {
  return new Promise((resolveDelay, rejectDelay) => {
    const abortError = () => {
      const cancelledError = new Error("请求已取消")
      cancelledError.name = "AbortError"
      return cancelledError
    }
    if (signal?.aborted) {
      rejectDelay(abortError())
      return
    }
    const delayHandle = setTimeout(() => {
      signal?.removeEventListener("abort", onDelayAbort)
      resolveDelay()
    }, milliseconds)
    const onDelayAbort = () => {
      clearTimeout(delayHandle)
      rejectDelay(abortError())
    }
    signal?.addEventListener("abort", onDelayAbort, { once: true })
  })
}

async function withOneRetry(operation, { signal, retryWhen } = {}) {
  const isRetryable =
    retryWhen ||
    ((failureError) => {
      const failureStatus = Number(failureError?.status) || 0
      return failureStatus === 0 || failureStatus >= 500
    })
  try {
    return await operation()
  } catch (firstError) {
    if (signal?.aborted || firstError?.name === "AbortError") throw firstError
    if (!isRetryable(firstError)) throw firstError
    await delayWithSignal(400, signal)
    if (signal?.aborted) throw firstError
    return operation()
  }
}

const createIsSafeToRetry = (failureError) => {
  if (failureError?.code === "upstream_timeout") return false
  const failureStatus = Number(failureError?.status) || 0
  return failureStatus === 0 || failureStatus >= 500
}

export async function remoteUrlToBuffer(url, { fetchImpl = resolveFetch(), signal } = {}) {
  const urlText = String(url || "")
  if (!/^https?:\/\//i.test(urlText)) return null
  const timeoutController = new AbortController()
  const timeoutHandle = setTimeout(() => timeoutController.abort(), uploadTimeoutMs())
  const onOuterAbort = () => timeoutController.abort()
  if (signal?.aborted) timeoutController.abort()
  else signal?.addEventListener("abort", onOuterAbort, { once: true })
  try {
    const remoteResponse = await fetchImpl(urlText, { signal: timeoutController.signal })
    if (!remoteResponse.ok) {
      remoteResponse.body?.cancel?.().catch(() => {})
      const downloadStatus = remoteResponse.status >= 400 && remoteResponse.status < 500 ? 400 : 502
      throw new UpstreamError(`附件链接下载失败：HTTP ${remoteResponse.status}`, { status: downloadStatus })
    }
    const declaredLength = Number(remoteResponse.headers.get("content-length") || 0)
    if (declaredLength > MAX_REMOTE_ATTACHMENT_BYTES) {
      remoteResponse.body?.cancel?.().catch(() => {})
      throw new UpstreamError("附件超过 20MB：换一个小一点的文件", { status: 400 })
    }
    const remoteBytes = await readBodyCapped(remoteResponse, MAX_REMOTE_ATTACHMENT_BYTES)
    if (!remoteBytes.length) throw new UpstreamError("附件链接下载到的文件是空的", { status: 400 })
    const contentType = String(remoteResponse.headers.get("content-type") || "").split(";")[0].trim()
    return { buffer: Buffer.from(remoteBytes), mime: contentType || "application/octet-stream" }
  } catch (downloadError) {
    if (timeoutController.signal.aborted && !signal?.aborted) {
      throw new UpstreamError(`附件链接下载超时（${uploadTimeoutMs()} 毫秒）`, { status: 504, code: "upstream_timeout" })
    }
    throw downloadError
  } finally {
    clearTimeout(timeoutHandle)
    signal?.removeEventListener("abort", onOuterAbort)
  }
}

async function readBodyCapped(remoteResponse, byteLimit) {
  const oversizeError = () => new UpstreamError("附件超过 20MB：换一个小一点的文件", { status: 400 })
  if (typeof remoteResponse.body?.getReader !== "function") {
    const wholeBytes = new Uint8Array(await remoteResponse.arrayBuffer())
    if (wholeBytes.length > byteLimit) throw oversizeError()
    return wholeBytes
  }
  const bodyReader = remoteResponse.body.getReader()
  const receivedChunks = []
  let totalLength = 0
  for (;;) {
    const readResult = await bodyReader.read()
    if (readResult.done) break
    const chunkBytes = readResult.value
    totalLength += chunkBytes.length
    if (totalLength > byteLimit) {
      await bodyReader.cancel().catch(() => {})
      throw oversizeError()
    }
    receivedChunks.push(chunkBytes)
  }
  const joinedBytes = new Uint8Array(totalLength)
  let writeOffset = 0
  for (const chunkBytes of receivedChunks) {
    joinedBytes.set(chunkBytes, writeOffset)
    writeOffset += chunkBytes.length
  }
  return joinedBytes
}

export function personalBase() {
  return (process.env.MCLOUD_PERSONAL_BASE || "https://personal-kd-njs.yun.139.com").replace(/\/+$/, "")
}

export const CHAT_FOLDER = "/AI空间/AI助手/对话文件"

export const ATTACH = Object.freeze({ image: 3, document: 5 })

const uploadedFileCache = (globalThis.__magpieMcloudUploadCache ??= new Map())
const inflightUploads = (globalThis.__magpieMcloudUploadInflight ??= new Map())
const UPLOAD_CACHE_TTL_MS = 6 * 60 * 60 * 1000
const UPLOAD_CACHE_MAX_ENTRIES = 200

function uploadCacheKeyOf(authorization, contentHash, fileName) {
  const account = crypto.createHash("sha256").update(String(authorization ?? "")).digest("hex").slice(0, 16)
  return `${account}:${contentHash}:${String(fileName ?? "")}`
}

function rememberUploadedFile(cacheKey, uploadRecord) {
  if (uploadedFileCache.size >= UPLOAD_CACHE_MAX_ENTRIES) {
    const oldestEntry = [...uploadedFileCache.entries()].sort(
      (leftEntry, rightEntry) => leftEntry[1].storedAt - rightEntry[1].storedAt,
    )[0]
    if (oldestEntry) uploadedFileCache.delete(oldestEntry[0])
  }
  uploadedFileCache.set(cacheKey, { ...uploadRecord, storedAt: Date.now() })
}

function recallUploadedFile(cacheKey) {
  const cachedUpload = uploadedFileCache.get(cacheKey)
  if (!cachedUpload) return null
  if (Date.now() - cachedUpload.storedAt > UPLOAD_CACHE_TTL_MS) {
    uploadedFileCache.delete(cacheKey)
    return null
  }
  return cachedUpload
}

const MIME_EXTENSIONS = Object.freeze({
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/bmp": ".bmp",
  "application/pdf": ".pdf",
})

export function contentFingerprintOf(fileBuffer) {
  return crypto.createHash("sha256").update(fileBuffer).digest("hex")
}

export function uploadName(fileBuffer, originalName = "", mime = "") {
  const contentHash = contentFingerprintOf(fileBuffer).slice(0, 12)
  const extensionMatch = /\.([A-Za-z0-9]{1,8})$/.exec(originalName)
  const extension = extensionMatch ? `.${extensionMatch[1].toLowerCase()}` : MIME_EXTENSIONS[String(mime).split(";")[0].trim()] || ""
  return `ai_${contentHash}${extension}`
}

export async function uploadToCloud({
  authorization,
  buffer: fileBuffer,
  name,
  mime = "application/octet-stream",
  parentPath = CHAT_FOLDER,
  fetchImpl = resolveFetch(),
  signal,
} = {}) {
  if (!fileBuffer || !fileBuffer.length) throw new UpstreamError("要上传的文件是空的", { status: 400 })
  const fileSize = fileBuffer.length
  const contentHash = contentFingerprintOf(fileBuffer)
  const fileName = name || uploadName(fileBuffer, "")
  const cacheKey = uploadCacheKeyOf(authorization, contentHash, fileName)

  const cachedUpload = recallUploadedFile(cacheKey)
  if (cachedUpload) return { fileId: cachedUpload.fileId, name: cachedUpload.name, size: fileSize, rapid: true }

  const pendingUpload = inflightUploads.get(cacheKey)
  if (pendingUpload) return pendingUpload

  const uploadTask = (async () => {
    const createResponse = await withOneRetry(
      () =>
        postJson(`${personalBase()}/hcy/file/create`, {
          authorization,
          version: "v1",
          fetchImpl,
          signal,
          body: {
            fileRenameMode: "auto_rename",
            contentType: mime,
            type: "file",
            name: fileName,
            size: fileSize,
            contentHashAlgorithm: "sha256",
            contentHash,
            parallelUpload: false,
            partInfos: [{ parallelHashCtx: { partOffset: 0 }, partNumber: 1, partSize: fileSize }],
            parentPath,
          },
        }),
      { signal, retryWhen: createIsSafeToRetry },
    )
    const createData = createResponse.data || {}
    let fileId = String(createData.fileId || "")
    let uploadId = String(createData.uploadId || "")
    const uploadParts = Array.isArray(createData.partInfos) ? createData.partInfos : []
    const rapidUpload = !!createData.rapidUpload || !!createData.exist

    if (!rapidUpload) {
      const uploadPart = uploadParts.find((candidatePart) => candidatePart && (candidatePart.uploadUrl || candidatePart.url)) || {}
      const uploadUrl = String(uploadPart.uploadUrl || uploadPart.url || "")
      if (!uploadUrl) throw new Error("上传接口没给 uploadUrl（既不是秒传也没有分片地址）")
      if (!uploadId) uploadId = String(uploadPart.uploadId || createData.uploadId || "")
      const putContentOnce = async () => {
        const putController = new AbortController()
        const putTimer = setTimeout(() => putController.abort(), uploadTimeoutMs())
        const onPutOuterAbort = () => putController.abort()
        if (signal?.aborted) putController.abort()
        else signal?.addEventListener("abort", onPutOuterAbort, { once: true })
        try {
          const putResponse = await fetchImpl(uploadUrl, {
            method: "PUT",
            headers: { "content-type": mime },
            body: fileBuffer,
            signal: putController.signal,
          })
          if (!putResponse.ok) {
            const putErrorText = await putResponse.text().catch(() => "")
            throw new UpstreamError(`文件内容上传失败：HTTP ${putResponse.status} ${putErrorText.slice(0, 120)}`, {
              status: putResponse.status,
              body: putErrorText.slice(0, 2000),
            })
          }
        } catch (putError) {
          if (putController.signal.aborted && !signal?.aborted) {
            throw new UpstreamError(`文件内容上传超时（${uploadTimeoutMs()} 毫秒）`, { status: 504, code: "upstream_timeout" })
          }
          throw putError
        } finally {
          clearTimeout(putTimer)
          signal?.removeEventListener("abort", onPutOuterAbort)
        }
      }
      await withOneRetry(putContentOnce, { signal })
      if (!fileId) fileId = String(uploadPart.fileId || "")
    }

    if (!fileId) throw new Error("上传接口没给 fileId")

    if (!rapidUpload) {
      await withOneRetry(
        () =>
          postJson(`${personalBase()}/hcy/file/complete`, {
            authorization,
            version: "v1",
            fetchImpl,
            signal,
            body: { fileId, uploadId, contentHash, contentHashAlgorithm: "sha256", size: fileSize },
          }),
        { signal },
      )
    }

    const uploadResult = { fileId, name: fileName, size: fileSize, rapid: rapidUpload }
    rememberUploadedFile(cacheKey, { fileId, name: fileName })
    return uploadResult
  })()
  inflightUploads.set(cacheKey, uploadTask)
  const forgetInflightUpload = () => {
    if (inflightUploads.get(cacheKey) === uploadTask) inflightUploads.delete(cacheKey)
  }
  uploadTask.then(forgetInflightUpload, forgetInflightUpload)
  return uploadTask
}

export function dataUrlToBuffer(url) {
  const urlText = String(url || "")
  const dataUrlMatch = /^data:([^,]*),([\s\S]*)$/.exec(urlText)
  if (!dataUrlMatch) return null
  const headerSegments = dataUrlMatch[1].split(";")
  const mime = headerSegments[0].trim() || "application/octet-stream"
  const isBase64Payload = headerSegments.slice(1).some((segment) => segment.trim().toLowerCase() === "base64")
  const payloadText = dataUrlMatch[2]
  const maxPayloadChars = Math.ceil((MAX_REMOTE_ATTACHMENT_BYTES * 4) / 3) + 16
  const compactPayload = payloadText.replace(/\s+/g, "")
  if (compactPayload.length > maxPayloadChars) {
    throw new UpstreamError("附件超过 20MB：换一个小一点的文件", { status: 400 })
  }
  const decodedPayload = isBase64Payload && compactPayload.includes("%") ? decodeURIComponentSafe(compactPayload) : compactPayload
  if (isBase64Payload && !/^[A-Za-z0-9+/]*={0,2}$/.test(decodedPayload)) {
    throw new UpstreamError("附件 data URL 的 base64 编码不合法：里面有不认识的字符", { status: 400 })
  }
  const buffer = isBase64Payload
    ? Buffer.from(decodedPayload, "base64")
    : Buffer.from(decodeURIComponentSafe(payloadText), "utf8")
  if (!buffer.length) return null
  if (isBase64Payload) {
    const paddingCount = (decodedPayload.match(/=*$/) || [""])[0].length
    const expectedBytes = Math.floor((decodedPayload.length * 3) / 4) - paddingCount
    if (buffer.length !== expectedBytes) {
      throw new UpstreamError("附件 data URL 的 base64 长度和内容对不上：文件可能被截断", { status: 400 })
    }
  }
  if (buffer.length > MAX_REMOTE_ATTACHMENT_BYTES) {
    throw new UpstreamError("附件超过 20MB：换一个小一点的文件", { status: 400 })
  }
  return { buffer, mime }
}

function decodeURIComponentSafe(payloadText) {
  try {
    return decodeURIComponent(payloadText)
  } catch {
    throw new UpstreamError("附件 data URL 的百分号编码不合法", { status: 400 })
  }
}

export function imageUrlOf(messagePart) {
  if (!messagePart) return ""
  if (typeof messagePart.image_url === "string") return messagePart.image_url
  if (messagePart.image_url && typeof messagePart.image_url.url === "string") return messagePart.image_url.url
  if (typeof messagePart.url === "string") return messagePart.url
  if (messagePart.source?.type === "base64" && messagePart.source?.data) {
    return `data:${messagePart.source.media_type || "image/png"};base64,${messagePart.source.data}`
  }
  return ""
}
