import { fetchUserId } from "./api.mjs"
import { findBrowser, startLoginWindow } from "./cdp-login.mjs"
import { maskPhone, normalizeCredential } from "./credential.mjs"
import { adoptLoginFlow, handOffLoginFlow, releaseLoginFlow } from "./login-handoff.mjs"

const QR_SELECTOR = "div.qr-show.computer-view"
const QR_POLL_TIMEOUT_MS = 240_000
const PANEL_READY_TIMEOUT_MS = 25_000
const AUTHORIZATION_KEY = "authorization"
const BROWSER_MISSING_TEXT = "没找到 Chrome/Edge：装一个，或用 MCLOUD_BROWSER_EXE 指定路径"
const BROWSER_DISABLED_TEXT = "扫码登录被环境变量 MCLOUD_DISABLE_CDP 关掉了。删掉这个环境变量再试。"

export function qrNoticeText() {
  return "插件已切到扫码登录。\n用「中国移动云盘」App 扫这个二维码，并在手机上点确认。\n这条登录路不需要滑块，也不需要短信验证码。"
}

export function qrInstructionsText() {
  return (
    "点「继续」后插件会打开专用登录窗口，并切到扫码：用「中国移动云盘」App 扫窗口里的二维码，手机上点确认。" +
    "扫码登录没有滑块和短信验证码。登录成功后插件会关闭这个窗口。"
  )
}

function qrWindowUnavailable(instructionsText) {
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

export function createQrLoginMethod({
  openWindow = startLoginWindow,
  verifyCredential = async (authorizationText) => ({ ok: true, userId: await fetchUserId({ authorization: authorizationText }) }),
  findBrowserExecutable = findBrowser,
  wait = (milliseconds) => new Promise((resolveWait) => setTimeout(resolveWait, milliseconds)),
  panelReadyTimeoutMs = PANEL_READY_TIMEOUT_MS,
} = {}) {
  return {
    type: "oauth",
    label: "App 扫码登录（免验证码）",
    placeholder: "用中国移动云盘 App 扫码确认，不弹滑块、不发短信",

    async authorize() {
      if (process.env.MCLOUD_DISABLE_CDP === "1") return qrWindowUnavailable(BROWSER_DISABLED_TEXT)
      if (!findBrowserExecutable(process.env)) return qrWindowUnavailable(BROWSER_MISSING_TEXT)

      return {
        url: "",
        opened: true,
        method: "auto",
        instructions: qrInstructionsText(),
        async callback({ signal } = {}) {
          let loginWindow
          const flowTicket = handOffLoginFlow("qr", () => loginWindow?.stop())
          try {
            loginWindow = await openWindow()
          } catch (launchError) {
            releaseLoginFlow("qr", flowTicket)
            const launchMessage = String(launchError?.message || launchError)
            return { type: "failed", error: `登录窗口没打开。${launchMessage}` }
          }
          if (!adoptLoginFlow("qr", flowTicket, () => loginWindow.stop())) {
            if (!loginWindow.reusedBrowser) {
              try {
                loginWindow.stop()
              } catch {}
            }
            return { type: "failed", error: "这条扫码登录已被后开的登录方式接管：重新点一次登录即可" }
          }
          try {
            const panelDeadline = Date.now() + panelReadyTimeoutMs
            for (;;) {
              if (loginWindow.exited === true) return { type: "failed", error: "登录窗口已关闭：登录没完成，重新点一次登录即可" }
              const panel = await loginWindow.readPanel().catch(() => null)
              if (panel && (panel.phoneInputs > 0 || panel.loginButton > 0)) break
              if (signal?.aborted) return { type: "failed", error: "登录已取消" }
              if (Date.now() > panelDeadline) {
                return { type: "failed", error: "登录页没加载出登录面板：登录窗口里检查网络后重试" }
              }
              await wait(1200)
            }
            const clickedCount = await loginWindow.clickSelector(QR_SELECTOR).catch(() => 0)
            if (!clickedCount) {
              return { type: "failed", error: "登录页没找到扫码入口：在登录窗口里手动点右上角的二维码图标，再点一次这个登录" }
            }
            await loginWindow.showNotice(qrNoticeText()).catch(() => null)
            const captured = await loginWindow.waitForCredential({ timeoutMs: QR_POLL_TIMEOUT_MS, verify: verifyCredential, signal })
            if (!captured.ok) return { type: "failed", error: `${captured.reason}。请重新点登录再扫一次。` }
            const maskedAccount = maskPhone(captured.account) || "移动云盘"
            const credentialExpiresAt = normalizeCredential(captured[AUTHORIZATION_KEY]).credential?.expiresAt || null
            const successRecord = {
              type: "success",
              key: captured[AUTHORIZATION_KEY],
              accountId: maskedAccount,
              ...(credentialExpiresAt ? { expires: credentialExpiresAt } : {}),
              metadata: { kind: "mcloud-qr", phone: maskedAccount, ...(captured.unverified ? { unverified: true } : {}) },
            }
            if (captured.userId) successRecord.uid = captured.userId
            return successRecord
          } finally {
            loginWindow.stop()
            releaseLoginFlow("qr", flowTicket)
          }
        },
      }
    },
  }
}