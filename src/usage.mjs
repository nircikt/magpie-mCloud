import { postJson, resolveFetch } from "./api.mjs"

export function benefitBase() {
  return (process.env.MCLOUD_BENEFIT_BASE || "https://ypqy.mcloud.139.com").replace(/\/+$/, "")
}

export function formatTokens(tokenCount) {
  if (tokenCount === null || tokenCount === undefined) return "--"
  if (typeof tokenCount !== "number" && typeof tokenCount !== "string") return "--"
  if (typeof tokenCount === "string" && !tokenCount.trim()) return "--"
  const numericValue = Number(tokenCount)
  if (!Number.isFinite(numericValue)) return "--"
  const signPrefix = numericValue < 0 ? "-" : ""
  const magnitude = Math.abs(numericValue)
  if (magnitude >= 1e8) {
    const hundredMillionUnits = magnitude / 1e8
    return `${signPrefix}${hundredMillionUnits > 9999 ? "9999+" : Math.round(hundredMillionUnits * 10) / 10}亿`
  }
  if (magnitude >= 1e4) return `${signPrefix}${Math.round(Math.min(magnitude / 1e4, 9999.9) * 10) / 10}万`
  return String(Math.round(numericValue))
}

export const TOKEN_BENEFIT_NO = "RHR135"

function finiteBenefitNumber(rawValue) {
  if (typeof rawValue !== "number" && typeof rawValue !== "string") return undefined
  if (typeof rawValue === "string" && !rawValue.trim()) return undefined
  const numericValue = Number(rawValue)
  return Number.isFinite(numericValue) ? numericValue : undefined
}

export async function readTokenBenefit({ authorization, userId, fetchImpl = resolveFetch(), signal }) {
  const benefitResponse = await postJson(`${benefitBase()}/isbo2/openApi/queryAvailableBenefitV2`, {
    authorization,
    body: { account: { userDomainId: userId }, benefitNo: TOKEN_BENEFIT_NO },
    version: "v1",
    fetchImpl,
    signal,
  })

  const benefitItems = Array.isArray(benefitResponse?.data?.userAvailableBenefitList)
    ? benefitResponse.data.userAvailableBenefitList
    : Array.isArray(benefitResponse?.userAvailableBenefitList)
      ? benefitResponse.userAvailableBenefitList
      : []
  const matchingBenefit = benefitItems.find(
    (benefitItem) => String(benefitItem?.benefitNo || benefitItem?.benefitCode || "") === TOKEN_BENEFIT_NO,
  )
  if (!matchingBenefit) throw new Error("权益接口没返回 RHR135 这一项")

  const grantedValue = finiteBenefitNumber(matchingBenefit.benefitValue)
  const granted = grantedValue !== undefined && grantedValue > 0 ? grantedValue : 0
  const reportedUsed = finiteBenefitNumber(matchingBenefit.benefitUsed)
  const used = reportedUsed !== undefined && reportedUsed >= 0 ? reportedUsed : undefined
  const reportedBalance = finiteBenefitNumber(matchingBenefit.benefitBalance)
  const balance = reportedBalance !== undefined && reportedBalance >= 0 ? reportedBalance : undefined
  return {
    granted,
    used,
    balance: balance ?? (used === undefined ? undefined : Math.max(0, granted - used)),
    source: "queryAvailableBenefitV2",
  }
}
