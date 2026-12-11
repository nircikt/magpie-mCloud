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

export async function ensureUserId({ authorization, fetchImpl = resolveFetch(), signal } = {}) {
  const cacheKey = cacheKeyOf(authorization)
  const cachedUserId = recallCacheRecord(userIdCache, cacheKey)
  if (cachedUserId !== undefined) return cachedUserId
  const userId = await fetchUserId({ authorization, fetchImpl, signal })
  storeCacheRecord(userIdCache, cacheKey, userId)
  return userId
}

export async function ensureModel({ authorization, modelType, fetchImpl = resolveFetch(), signal } = {}) {
  if (!modelType) return
  const cacheKey = cacheKeyOf(authorization)
  if (recallCacheRecord(lastModelType, cacheKey) === modelType) return
  const userId = await ensureUserId({ authorization, fetchImpl, signal })
  await switchModel({ authorization, userId, modelType, fetchImpl, signal })
  storeCacheRecord(lastModelType, cacheKey, modelType)
}

export async function accountModels({ authorization, fetchImpl = resolveFetch(), signal } = {}) {
  const cacheKey = cacheKeyOf(authorization)
  const cachedModels = recallCacheRecord(configCache, cacheKey)
  if (cachedModels) return cachedModels
  const failureRecord = sharedState.configFailures.get(cacheKey)
  if (failureRecord && Date.now() - failureRecord.failedAt < 30_000) throw failureRecord.error
  const pendingConfig = sharedState.configInflight.get(cacheKey)
  if (pendingConfig) return pendingConfig

  const configTask = (async () => {
    const userId = await ensureUserId({ authorization, fetchImpl, signal })
    const accountConfig = await getAccountConfig({ authorization, userId, fetchImpl, signal })
    const rawModelList = Array.isArray(accountConfig?.modelList) ? accountConfig.modelList : []
    const models = rawModelList
      .map((modelItem) => ({
        code: String(modelItem.modelType || modelItem.code || "").trim(),
        name: String(modelItem.description || modelItem.name || "").trim(),
        thinking: modelItem.enableSetThinking !== false,
        search: modelItem.enableNetworkSearch !== false,
        current: modelItem.defaultMode === 1,
      }))
      .filter((modelItem) => modelItem.code)

    if (!models.length) throw new UpstreamError("账号没有可用模型（权益可能没开通）", { status: 502 })

    const currentModel = models.find((modelItem) => modelItem.current)
    if (currentModel && recallCacheRecord(lastModelType, cacheKey) === undefined) storeCacheRecord(lastModelType, cacheKey, currentModel.code)

    storeCacheRecord(configCache, cacheKey, models)
    return models
  })().catch((configError) => {
    if (!sharedState.configFailures.has(cacheKey) && sharedState.configFailures.size >= HIGHEST_CACHE_ENTRIES) {
      const oldestFailureKey = sharedState.configFailures.keys().next().value
      if (oldestFailureKey !== undefined) sharedState.configFailures.delete(oldestFailureKey)
    }
    sharedState.configFailures.set(cacheKey, { failedAt: Date.now(), error: configError })
    throw configError
  })
  sharedState.configInflight.set(cacheKey, configTask)
  try {
    return await configTask
  } finally {
    sharedState.configInflight.delete(cacheKey)
  }
}

export async function resolveModelType({ authorization, modelId, fetchImpl = resolveFetch(), signal } = {}) {
  if (!modelId) return ""
  const models = await accountModels({ authorization, fetchImpl, signal })
  const matchingModel = models.find((modelItem) => modelItem.code === modelId) || models.find((modelItem) => modelItem.name === modelId)
  return matchingModel ? matchingModel.code : ""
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

function waitForReadersDrained(authorization) {
  const queueKey = cacheKeyOf(authorization)
  if (!activeReaders.get(queueKey)) return Promise.resolve()
  return new Promise((resolveDrained) => {
    const waiters = readerWaiters.get(queueKey) || []
    waiters.push(resolveDrained)
    readerWaiters.set(queueKey, waiters)
  })
}

export function runAccountExclusive(authorization, task) {
  const queueKey = cacheKeyOf(authorization)
  const previousTask = accountQueues.get(queueKey) || Promise.resolve()
  const guardedTask = async () => {
    await waitForReadersDrained(authorization)
    return task()
  }
  const nextTask = previousTask.then(guardedTask, guardedTask)
  const settledTask = nextTask.then(
    () => {},
    () => {},
  )
  accountQueues.set(queueKey, settledTask)
  settledTask.then(() => {
    if (accountQueues.get(queueKey) === settledTask) accountQueues.delete(queueKey)
  })
  return nextTask
}
