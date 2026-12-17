export function pluginListEntry(pluginListText, needle) {
  const lines = String(pluginListText || "").split(/\r?\n/)
  const entryIndex = lines.findIndex((lineText) => lineText.includes(needle) && !lineText.includes("keepalive"))
  if (entryIndex < 0) return null
  const entryLine = lines[entryIndex].trim().replace(/^>\s*/, "")
  const stateMatch = entryLine.match(/^(.*?)(?:\s+\(([^)]*)\))?\s+(on|off)\s*$/)
  const specText = stateMatch ? stateMatch[1].trim() : entryLine
  const packageText = stateMatch?.[2] || ""
  return {
    entryLine,
    specText,
    packageText,
    version: (packageText.match(/(\d+\.\d+\.\d+)/) || [])[1] || "",
    enabled: stateMatch?.[3] === "on",
  }
}

export function providerRow(providerText, providerId) {
  const escapedProviderId = providerId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const providerPattern = new RegExp(`\\b${escapedProviderId}\\b`)
  return String(providerText || "")
    .split(/\r?\n/)
    .find((lineText) => providerPattern.test(lineText) && /signed in|switched off|ready|no account/i.test(lineText))
    ?.trim() || ""
}
