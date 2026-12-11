const sharedState = (globalThis.__magpieMcloudLoginHandoff ??= { current: null })

export function registerLoginFlow({ name, stop }) {
  const previousFlow = sharedState.current
  sharedState.current = { name, stop: typeof stop === "function" ? stop : () => {} }
  return previousFlow
}

export function releaseLoginFlow(name) {
  if (sharedState.current?.name === name) sharedState.current = null
}

export function handOffLoginFlow(name, stop) {
  const previousFlow = registerLoginFlow({ name, stop })
  if (previousFlow && previousFlow.name !== name) {
    try {
      previousFlow.stop()
    } catch {}
    return previousFlow.name
  }
  return ""
}
