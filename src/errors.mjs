import { isDefinitiveAuthRejection } from "./api.mjs"
import { AUTH_CODE, MODEL_UNAVAILABLE_CODE, OVER_LIMIT_CODE } from "./protocol.mjs"

export const CODES = Object.freeze({
  signInRequired: "sign_in_required",
  sessionExpired: "session_expired",
  invalidRequest: "invalid_request",
  contextLengthExceeded: "context_length_exceeded",
  modelNotFound: "model_not_found",
  forbidden: "forbidden",
  rateLimited: "rate_limited",
  insufficientQuota: "insufficient_quota",
  upstreamError: "upstream_error",
  upstreamUnavailable: "upstream_unavailable",
  upstreamTimeout: "upstream_timeout",
  upstreamTruncated: "upstream_truncated",
  emptyContent: "empty_content",
  requestCancelled: "request_cancelled",
  notImplemented: "not_implemented",
  internalError: "internal_error",
})

const UPSTREAM = Object.freeze({
  auth: AUTH_CODE,
  model: MODEL_UNAVAILABLE_CODE,
  overLimit: OVER_LIMIT_CODE,
})

const OVER_LIMIT_TEXT = /超.{0,4}最大字符限制|超过.{0,4}字符限制|文本输入内容已超|exceed.{0,24}(max|maximum).{0,24}(char|length|token)/i
const MODEL_TEXT = /模型.{0,12}(不存在|不可用|未开通|不支持|无权)|model.{0,12}(not found|unavailable|not supported)|白名单/i
const IMAGE_TEXT = /图片格式不支持|图片.{0,6}(不支持|无法处理|过小|太小|分辨率.{0,6}(过小|太低|过低))|分辨率.{0,6}(过小|太低|过低)|unsupported image/i
const CARD_TEXT = /功能推荐卡片|推荐以下功能|为您推荐|为你推荐/
const QUOTA_TEXT = /(额度|权益|token).{0,10}(不足|用完|耗尽|已用尽|已耗尽)|insufficient.{0,12}(quota|credit|balance)|quota.{0,12}(exceeded|exhausted)|余额不足/i
const NETWORK_TEXT = /fetch failed|ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|network|socket hang up|other side closed/i

export const KEPT_HEADER = Object.freeze({ "X-Magpie-Sign-In": "kept" })

const RETRY_AFTER_CAP_SECONDS = 60
const RETRY_AFTER_DEFAULT_SECONDS = 20

export function retryAfterSeconds(headerValue) {
  const rawText = String(headerValue ?? "").trim()
  if (!rawText) return RETRY_AFTER_DEFAULT_SECONDS
  if (/^\d+(\.\d+)?$/.test(rawText)) {
    const numericSeconds = Number(rawText)
    return Number.isFinite(numericSeconds) ? Math.min(Math.max(0, Math.ceil(numericSeconds)), RETRY_AFTER_CAP_SECONDS) : RETRY_AFTER_DEFAULT_SECONDS
  }
  if (/[A-Za-z]{3}/.test(rawText)) {
    const dateMs = Date.parse(rawText)
    if (Number.isFinite(dateMs)) {
      const deltaSeconds = Math.ceil((dateMs - Date.now()) / 1000)
      return Math.min(Math.max(0, deltaSeconds), RETRY_AFTER_CAP_SECONDS)
    }
  }
  return RETRY_AFTER_DEFAULT_SECONDS
}

function errorBody({ message, code, type, status }) {
  return { error: { message: String(message || ""), type, code, status } }
}

const errorTypeFor = (status) =>
  status === 401
    ? "authentication_error"
    : status === 403
      ? "permission_error"
      : status === 404
        ? "model_not_found"
        : status === 429
          ? "rate_limited"
          : status === 499
            ? "request_cancelled"
            : status === 501
              ? "not_implemented"
              : status >= 500
                ? "upstream_error"
                : "invalid_request_error"

export function jsonError(status, message, code, type, extraHeaders) {
  return new Response(JSON.stringify(errorBody({ message, code, type: type || errorTypeFor(status), status })), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...(extraHeaders || {}) },
  })
}

function isTimeout(err, message) {
  return err?.name === "TimeoutError" || /timeout|timed out/i.test(message)
}

function isAbort(err, message) {
  if (isTimeout(err, message)) return false
  return err?.name === "AbortError" || err?.code === "ABORT_ERR" || /the operation was aborted|request cancelled/i.test(message)
}

export function errorResponse(err) {
  const httpStatus = Number(err?.status) || 0
  const message = String(err?.message ?? err ?? "")
  const errorCode = String(err?.code ?? "")

  if (isAbort(err, message)) {
    return jsonError(499, message || "请求已取消", CODES.requestCancelled, "request_cancelled", KEPT_HEADER)
  }
  if (isTimeout(err, message)) {
    return jsonError(504, message || "上游响应超时：稍后再试", CODES.upstreamTimeout, "upstream_timeout", KEPT_HEADER)
  }
  if (isDefinitiveAuthRejection({ status: httpStatus, code: errorCode, message })) {
    return jsonError(
      401,
      message || "云盘不认这个令牌（鉴权失败）：重新登录云盘，粘一条新的 Basic 令牌",
      CODES.sessionExpired,
      "authentication_error",
    )
  }
  if (errorCode === UPSTREAM.overLimit || OVER_LIMIT_TEXT.test(message)) {
    return jsonError(
      400,
      `${message || "输入太长了"}（单轮上限是账号级动态值，插件已自动缩预算重试过；缩短历史或换一段更短的内容）`,
      CODES.contextLengthExceeded,
      undefined,
      KEPT_HEADER,
    )
  }
  if (httpStatus === 403) return jsonError(403, message || "当前账号无权使用这个模型", CODES.forbidden, "permission_error", KEPT_HEADER)
  if (errorCode === UPSTREAM.model || MODEL_TEXT.test(message)) {
    return jsonError(404, message || "这个模型当前账号用不了：换一个模型再试", CODES.modelNotFound, "model_not_found", KEPT_HEADER)
  }
  if (CARD_TEXT.test(message)) {
    return jsonError(400, message, CODES.invalidRequest, undefined, KEPT_HEADER)
  }
  if (IMAGE_TEXT.test(message)) {
    return jsonError(400, message || "这张图片上游处理不了：换一张再试", CODES.invalidRequest, undefined, KEPT_HEADER)
  }
  if (QUOTA_TEXT.test(message)) {
    return jsonError(
      429,
      `${message}（余额不足：本月 Token 额度已用尽，等待重置或换账号）`,
      CODES.insufficientQuota,
      "insufficient_quota",
      { "Retry-After": "60", ...KEPT_HEADER },
    )
  }
  if (httpStatus === 402) return jsonError(402, message, CODES.insufficientQuota, "insufficient_quota", KEPT_HEADER)
  if (httpStatus === 413) return jsonError(413, message || "请求体过大", CODES.invalidRequest, undefined, KEPT_HEADER)
  if (httpStatus === 429) {
    const retryAfter = String(retryAfterSeconds(err?.retryAfter))
    return jsonError(429, message || "上游限流：稍后再试或换一个账号", CODES.rateLimited, "rate_limited", { "Retry-After": retryAfter, ...KEPT_HEADER })
  }
  if (httpStatus === 501) return jsonError(501, message, CODES.notImplemented, "not_implemented", KEPT_HEADER)
  if (httpStatus === 503) return jsonError(503, message, CODES.upstreamUnavailable, undefined, KEPT_HEADER)
  if (httpStatus === 504) return jsonError(504, message, CODES.upstreamTimeout, undefined, KEPT_HEADER)
  if (httpStatus === 400) return jsonError(400, message, CODES.invalidRequest, undefined, KEPT_HEADER)
  if (NETWORK_TEXT.test(message)) {
    return jsonError(503, message || "上游网络不通：稍后再试", CODES.upstreamUnavailable, undefined, KEPT_HEADER)
  }
  if (errorCode === "upstream_truncated")
    return jsonError(502, message || "上游提前断开：回答没有收尾。再发一次即可。", CODES.upstreamTruncated, "upstream_error", KEPT_HEADER)
  if (httpStatus >= 500) return jsonError(httpStatus, message || "上游出错了", CODES.upstreamError, undefined, KEPT_HEADER)
  return jsonError(httpStatus >= 400 ? httpStatus : 502, message, CODES.upstreamError, undefined, KEPT_HEADER)
}

export const signInRequired = (message) => jsonError(401, message, CODES.signInRequired, "authentication_error")
export const notImplemented = (what) =>
  jsonError(501, `暂不支持 ${what}：本插件只提供 /chat/completions 与 /models`, CODES.notImplemented, "not_implemented", KEPT_HEADER)
