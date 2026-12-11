const sharedState = (globalThis.__magpieMcloudLoginHandoff ??= { current: null, nextTicket: 1 })

const sharedTicketFloor = (Number(sharedState.current?.ticket) || 0) + 1
if (!Number.isFinite(sharedState.nextTicket) || sharedState.nextTicket < sharedTicketFloor) {
  sharedState.nextTicket = Math.max(sharedTicketFloor, 1000)
}

export function registerLoginFlow({ name, stop }) {
  const previousFlow = sharedState.current
  const ticket = sharedState.nextTicket
  sharedState.nextTicket += 1
  sharedState.current = { name, ticket, stop: typeof stop === "function" ? stop : () => {} }
  return previousFlow
}

export function currentLoginTicket(name) {
  const currentFlow = sharedState.current
  return currentFlow && currentFlow.name === name ? currentFlow.ticket : 0
}

export function adoptLoginFlow(name, ticket, stop) {
  const currentFlow = sharedState.current
  if (!currentFlow || currentFlow.name !== name || currentFlow.ticket !== ticket) return false
  if (typeof stop === "function") currentFlow.stop = stop
  return true
}

export function releaseLoginFlow(name, ticket) {
  const currentFlow = sharedState.current
  if (!currentFlow || currentFlow.name !== name) return false
  if (typeof ticket !== "number" || currentFlow.ticket !== ticket) return false
  sharedState.current = null
  return true
}

export function handOffLoginFlow(name, stop) {
  const previousFlow = registerLoginFlow({ name, stop })
  const ticket = sharedState.current.ticket
  if (previousFlow) {
    try {
      previousFlow.stop()
    } catch {}
  }
  return ticket
}
