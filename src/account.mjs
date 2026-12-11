import { UpstreamError, fetchUserId, getAccountConfig, resolveFetch, switchModel } from "./api.mjs"

const CACHE_TTL_MS = 5 * 60_000
const HIGHEST_CACHE_ENTRIES = 200

const sharedState = (globalThis.__magpieMcloudAccountState ??= {
  userIdCache: new Map(),
  configCache: new Map(),
  lastModelType: new Map(),
  accountQueues: new Map(),
  activeReaders: new Map(),
  readerWaiters: new Map(),
  configInflight: new Map(),
  configFailures: new Map(),
  userIdInflight: new Map(),
})
const userIdCache = sharedState.userIdCache
const configCache = sharedState.configCache
const lastModelType = sharedState.lastModelType

const cacheKeyOf = (authorization) => String(authorization || "")

function storeCacheRecord(cacheMap, cacheKey, cacheValue) {
  if (!cacheMap.has(cacheKey) && cacheMap.size >= HIGHEST_CACHE_ENTRIES) {
    const oldestKey = cacheMap.keys().next().value
    if (oldestKey !== undefined) cacheMap.delete(oldestKey)
  }
  cacheMap.set(cacheKey, { cachedAt: Date.now(), value: cacheValue })
}

function recallCacheRecord(cacheMap, cacheKey) {
  const cacheRecord = cacheMap.get(cacheKey)
  if (!cacheRecord) return undefined
  if (Date.now() - cacheRecord.cachedAt >= CACHE_TTL_MS) {
    cacheMap.delete(cacheKey)
    return undefined
  }
  return cacheRecord.value
}

export function primeUserId(authorization, userId) {
  if (!authorization || !userId) return
  storeCacheRecord(userIdCache, cacheKeyOf(authorization), String(userId))
}

export async function ensureUserId({ authorization, fetchImpl = resolveFetch(), signal } = {}) {
  const cacheKey = cacheKeyOf(authorization)
  const cachedUserId = recallCacheRecord(userIdCache, cacheKey)
  if (cachedUserId !== undefined) return cachedUserId
  const pendingUserId = sharedState.userIdInflight.get(cacheKey)
  if (pendingUserId) return withCallerSignal(pendingUserId, signal)
  const userIdTask = (async () => {
    const userId = await fetchUserId({ authorization, fetchImpl })
    storeCacheRecord(userIdCache, cacheKey, userId)
    return userId
  })()
  sharedState.userIdInflight.set(cacheKey, userIdTask)
  const forgetUserIdInflight = () => {
    if (sharedState.userIdInflight.get(cacheKey) === userIdTask) sharedState.userIdInflight.delete(cacheKey)
  }
  userIdTask.then(forgetUserIdInflight, forgetUserIdInflight)
  return withCallerSignal(userIdTask, signal)
}

export async function ensureModel({ authorization, modelType, fetchImpl = resolveFetch(), signal } = {}) {
  if (!modelType) return
  const cacheKey = cacheKeyOf(authorization)
  if (recallCacheRecord(lastModelType, cacheKey) === modelType) return
  try {
    const userId = await ensureUserId({ authorization, fetchImpl, signal })
    await switchModel({ authorization, userId, modelType, fetchImpl, signal })
  } catch (switchError) {
    lastModelType.delete(cacheKey)
    throw switchError
  }
  storeCacheRecord(lastModelType, cacheKey, modelType)
}

export function withCallerSignal(sharedTask, signal) {
  if (!signal) return sharedTask
  if (signal.aborted) {
    const abortedError = new Error("请求已取消")
    abortedError.name = "AbortError"
    return Promise.reject(abortedError)
  }
  return new Promise((resolveTask, rejectTask) => {
    const onCallerAbort = () => {
      const abortedError = new Error("请求已取消")
      abortedError.name = "AbortError"
      rejectTask(abortedError)
    }
    signal.addEventListener("abort", onCallerAbort, { once: true })
    sharedTask.then(
      (taskValue) => {
        signal.removeEventListener("abort", onCallerAbort)
        resolveTask(taskValue)
      },
      (taskError) => {
        signal.removeEventListener("abort", onCallerAbort)
        rejectTask(taskError)
      },
    )
  })
}

export async function accountModels({ authorization, fetchImpl = resolveFetch(), signal } = {}) {
  const cacheKey = cacheKeyOf(authorization)
  const cachedModels = recallCacheRecord(configCache, cacheKey)
  if (cachedModels) return cachedModels
  if (signal?.aborted) {
    const cancelledError = new Error("请求已取消")
    cancelledError.name = "AbortError"
    throw cancelledError
  }
  const failureRecord = sharedState.configFailures.get(cacheKey)
  if (failureRecord && Date.now() - failureRecord.failedAt < 30_000) throw failureRecord.error
  const pendingConfig = sharedState.configInflight.get(cacheKey)
  if (pendingConfig) return withCallerSignal(pendingConfig, signal)

  const configTask = (async () => {
    const userId = await ensureUserId({ authorization, fetchImpl })
    const accountConfig = await getAccountConfig({ authorization, userId, fetchImpl })
    const rawModelList = Array.isArray(accountConfig?.modelList) ? accountConfig.modelList : []
    const models = rawModelList
      .map((modelItem) => ({
        code: String(modelItem.modelType || modelItem.code || "").trim(),
        name: String(modelItem.description || modelItem.name || "").trim(),
        thinking: modelItem.enableSetThinking !== false,
        search: modelItem.enableNetworkSearch !== false,
        inputLimit: Number(modelItem.maxInputLength) || 0,
      }))
      .filter((modelItem) => modelItem.code)

    if (!models.length) throw new UpstreamError("账号没有可用模型（权益可能没开通）", { status: 502 })

    storeCacheRecord(configCache, cacheKey, models)
    return models
  })().catch((configError) => {
    if (configError?.name === "AbortError" || configError?.code === "ABORT_ERR") throw configError
    if (!sharedState.configFailures.has(cacheKey) && sharedState.configFailures.size >= HIGHEST_CACHE_ENTRIES) {
      const oldestFailureKey = sharedState.configFailures.keys().next().value
      if (oldestFailureKey !== undefined) sharedState.configFailures.delete(oldestFailureKey)
    }
    sharedState.configFailures.set(cacheKey, { failedAt: Date.now(), error: configError })
    throw configError
  })
  sharedState.configInflight.set(cacheKey, configTask)
  const forgetInflight = () => {
    if (sharedState.configInflight.get(cacheKey) === configTask) sharedState.configInflight.delete(cacheKey)
  }
  configTask.then(forgetInflight, forgetInflight)
  return withCallerSignal(configTask, signal)
}

export async function resolveModelType({ authorization, modelId, fetchImpl = resolveFetch(), signal } = {}) {
  if (!modelId) return ""
  const models = await accountModels({ authorization, fetchImpl, signal })
  const matchingModel = models.find((modelItem) => modelItem.code === modelId) || models.find((modelItem) => modelItem.name === modelId)
  return matchingModel ? matchingModel.code : ""
}

export function cachedModelInputLimit({ authorization, modelType }) {
  if (!modelType) return 0
  const cacheRecord = configCache.get(cacheKeyOf(authorization))
  const cachedModels = cacheRecord?.value
  if (!Array.isArray(cachedModels)) return 0
  const matchingModel = cachedModels.find((modelItem) => modelItem.code === modelType)
  return matchingModel && matchingModel.inputLimit > 0 ? matchingModel.inputLimit : 0
}

const accountQueues = sharedState.accountQueues

export function modelSwitchNeeded({ authorization, modelType }) {
  if (!modelType) return false
  return recallCacheRecord(lastModelType, cacheKeyOf(authorization)) !== modelType
}

export function accountQueueBusy(authorization) {
  return accountQueues.has(cacheKeyOf(authorization))
}

const activeReaders = sharedState.activeReaders
const readerWaiters = sharedState.readerWaiters

export function beginSameModelTurn(authorization) {
  const queueKey = cacheKeyOf(authorization)
  activeReaders.set(queueKey, (activeReaders.get(queueKey) || 0) + 1)
}

export function endSameModelTurn(authorization) {
  const queueKey = cacheKeyOf(authorization)
  const remainingReaders = (activeReaders.get(queueKey) || 0) - 1
  if (remainingReaders > 0) {
    activeReaders.set(queueKey, remainingReaders)
    return
  }
  activeReaders.delete(queueKey)
  const waiters = readerWaiters.get(queueKey) || []
  readerWaiters.delete(queueKey)
  for (const resolveDrained of waiters) resolveDrained()
}

function waitForReadersDrained(authorization, signal) {
  const queueKey = cacheKeyOf(authorization)
  if (!activeReaders.get(queueKey)) return Promise.resolve()
  const drainPromise = new Promise((resolveDrained) => {
    const waiters = readerWaiters.get(queueKey) || []
    waiters.push(resolveDrained)
    readerWaiters.set(queueKey, waiters)
  })
  if (!signal) return drainPromise
  return new Promise((resolveWait, rejectWait) => {
    const onDrainAbort = () => rejectWait(Object.assign(new Error("请求已取消"), { name: "AbortError" }))
    if (signal.aborted) return onDrainAbort()
    signal.addEventListener("abort", onDrainAbort, { once: true })
    drainPromise.then(
      () => {
        signal.removeEventListener("abort", onDrainAbort)
        resolveWait()
      },
      () => {
        signal.removeEventListener("abort", onDrainAbort)
        resolveWait()
      },
    )
  })
}

export function runAccountExclusive(authorization, task, signal) {
  const queueKey = cacheKeyOf(authorization)
  const previousTask = accountQueues.get(queueKey) || Promise.resolve()
  const cancelledError = () => Object.assign(new Error("请求已取消"), { name: "AbortError" })
  const previousSettled = previousTask.then(
    () => {},
    () => {},
  )
  const waitForPrevious = () => {
    if (!signal) return previousSettled
    return new Promise((resolveWait, rejectWait) => {
      const onAbort = () => rejectWait(cancelledError())
      if (signal.aborted) return onAbort()
      signal.addEventListener("abort", onAbort, { once: true })
      previousSettled.then(() => {
        signal.removeEventListener("abort", onAbort)
        resolveWait()
      })
    })
  }
  const guardedTask = async () => {
    if (signal?.aborted) throw cancelledError()
    await waitForReadersDrained(authorization, signal)
    if (signal?.aborted) throw cancelledError()
    return task()
  }
  const nextTask = waitForPrevious().then(guardedTask, guardedTask)
  const settledTask = previousSettled.then(() =>
    nextTask.then(
      () => {},
      () => {},
    ),
  )
  accountQueues.set(queueKey, settledTask)
  settledTask.then(() => {
    if (accountQueues.get(queueKey) === settledTask) accountQueues.delete(queueKey)
  })
  return nextTask
}
