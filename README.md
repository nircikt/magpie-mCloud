# magpie-mCloud

Magpie provider for China Mobile Cloud Disk Lingxi. Sign in with the app QR code, SMS, browser session, or a pasted token. Provider id: `mcloud`.

Local agent tools run inside the plugin. The model calls a tool with `<tool_call>`, the plugin executes it on this computer, feeds the result back into the conversation, and returns only the final answer. Tools include file read/write/patch/list, shell command execution, GitHub read/write, and controlled browser access.

## Capability boundary

| Item | Status |
|---|---|
| Chat | Non-stream and stream |
| Streaming | Starts after a short safety window. Tool turns stay buffered until the tool result returns |
| Thinking | Separate `reasoning_content`; only sent when the request enables thinking and the model supports it |
| Attachments | Images and documents upload through the signed-in cloud disk before the turn |
| Local files | Read, write, patch, and list with absolute paths or the configured working directory |
| Commands | Local shell command execution with a timeout and cancellation |
| Browser | Controlled Chrome or Edge window through CDP |
| GitHub | Read and write one file with the local `gh` login |
| Context | Per-model input budget, old-prefix summary, oversized-message truncation, current-task anchor |
| Tools to the client | No. Tool calls stay inside the plugin; the client receives normal text, and the host does not list the internal tools |

The plugin does not promise every model in a remote catalogue. It shows the models that the signed-in account can use. The upstream can change model names, context limits, and feature switches without a plugin release.

## Verified behaviour

- Four sign-in paths are present: App QR, SMS, browser capture, and pasted token.
- The real account catalogue and usage card come from the upstream.
- The streaming response separates final text from thinking text.
- A non-thinking request drops upstream reasoning frames.
- Tool markers, DSML calls, unclosed calls, and malformed calls have parser tests.
- The context path has tests for long dialogues, summaries, and oversized tool results.

## Known limits

- The upstream protocol is not public. New frame shapes can appear without notice.
- Tool execution uses the permissions of the Magpie process. Treat the plugin as a local agent with that permission level.
- The GitHub tool writes through the local `gh` account. It does not create a separate credential.
- Browser control needs a compatible local Chrome or Edge. Headless servers without a desktop session are not supported.
- The plugin cannot recover a model answer that the upstream never sends.

Install (authoritative spec):

```powershell
magpie plugin add github:nircikt/magpie-mCloud
magpie provider on mcloud
```

Log in with `magpie plugin login mcloud`. Pick **App QR** if the slider fails. Verify with `magpie plugin list`, `magpie providers`, `magpie provider test mcloud`, and `magpie models`.

Set `MCLOUD_THINKING=1` for thinking and `MCLOUD_WEB_SEARCH=1` for web search. Both default off.

Development:

```powershell
node --test
node tools/check.mjs
node tools/contract-diff.mjs "D:\magpie\magpie.exe"
node tools/verify-release.mjs .
```
