export const CONTRACT_SECTION_PATTERN = /\/\/ ---- [A-Za-z][A-Za-z0-9 ,'\-]{3,60}-{3,}/g

function cleanedSection(rawSection) {
  return rawSection
    .replace(/[^\x20-\x7e\n]/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
}

export function extractContractText(binaryBuffer) {
  const binaryText = Buffer.from(binaryBuffer).toString("latin1")
  const markerPattern = new RegExp(CONTRACT_SECTION_PATTERN.source, "g")
  const markerPositions = []
  for (const markerMatch of binaryText.matchAll(markerPattern)) markerPositions.push(markerMatch.index)
  if (!markerPositions.length) return ""
  const sections = []
  for (let markerIndex = 0; markerIndex < markerPositions.length; markerIndex++) {
    const start = markerPositions[markerIndex]
    const nextStart = markerPositions[markerIndex + 1] ?? start + 30000
    const end = Math.min(nextStart, start + 30000, binaryText.length)
    sections.push(cleanedSection(binaryText.slice(start, end)))
  }
  return sections.join("\n\n")
}

export function contractLineSet(contractText) {
  return new Set(String(contractText || "").split(/\r?\n/).map((lineText) => lineText.trimEnd()).filter(Boolean))
}

export function diffContractTexts(previousText, currentText) {
  const previousLines = contractLineSet(previousText)
  const currentLines = contractLineSet(currentText)
  return {
    added: [...currentLines].filter((lineText) => !previousLines.has(lineText)),
    removed: [...previousLines].filter((lineText) => !currentLines.has(lineText)),
    currentLineCount: currentLines.size,
  }
}
