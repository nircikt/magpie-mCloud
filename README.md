# magpie-mCloud

Magpie provider for China Mobile Cloud Disk Lingxi. Sign in with the app QR code, SMS, browser session, or a pasted token. Provider id: `mcloud`. No MCP tools.

Install (authoritative spec):

```powershell
magpie plugin add github:nircikt/magpie-mCloud#3bf49a8683be0c39ffd4d920a6fbfe87bf58a96a
magpie provider on mcloud
```

Log in with `magpie plugin login mcloud`. Pick **App QR** if the slider fails. Verify with `magpie plugin list`, `magpie providers`, `magpie provider test mcloud`, and `magpie models`.

Set `MCLOUD_THINKING=1` for thinking and `MCLOUD_WEB_SEARCH=1` for web search. Both default off.

Development: `node --test && node tools/check.mjs`
