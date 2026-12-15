# magpie-mCloud

Magpie provider for China Mobile Cloud Disk Lingxi. Sign in with the app QR code, SMS, browser session, or a pasted token. Provider id: `mcloud`.

Local agent tools are enabled by default when Magpie exposes plugin options. The plugin provides file read/write/patch/list, shell command execution, GitHub read/write, and controlled browser tools. Set the `local-tools` provider option to `false` to disable the prompt bridge.

Install (authoritative spec):

```powershell
magpie plugin add github:nircikt/magpie-mCloud
magpie provider on mcloud
```

Log in with `magpie plugin login mcloud`. Pick **App QR** if the slider fails. Verify with `magpie plugin list`, `magpie providers`, `magpie provider test mcloud`, and `magpie models`.

Set `MCLOUD_THINKING=1` for thinking and `MCLOUD_WEB_SEARCH=1` for web search. Both default off.

Development: `node --test && node tools/check.mjs`
