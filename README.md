# magpie-mCloud

Magpie provider for China Mobile Cloud Disk Lingxi. Sign in with the app QR code, SMS, browser session, or a pasted token. Provider id: `mcloud`.

Local agent tools run inside the plugin. The model calls a tool with `<tool_call>`, the plugin executes it on this computer, feeds the result back into the conversation, and returns only the final answer. Tools include file read/write/patch/list, shell command execution, GitHub read/write, and controlled browser access.

Install (authoritative spec):

```powershell
magpie plugin add github:nircikt/magpie-mCloud
magpie provider on mcloud
```

Log in with `magpie plugin login mcloud`. Pick **App QR** if the slider fails. Verify with `magpie plugin list`, `magpie providers`, `magpie provider test mcloud`, and `magpie models`.

Set `MCLOUD_THINKING=1` for thinking and `MCLOUD_WEB_SEARCH=1` for web search. Both default off.

Development: `node --test && node tools/check.mjs`
