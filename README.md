# Wolfras AI

A web chat app and a small backend for a local model served by llama.cpp.

```
browser  ->  Fastify backend (the only public part)  ->  llama-server on 127.0.0.1
```

## Portable (flash disk, Windows)

1. Once, on a PC with Node.js 22+ and internet: run `install-to-flash.bat` and give it the drive letter. The disk must be NTFS or exFAT (NTFS for the Linux sandbox).
2. On any Windows PC, open **Start Wolfras AI** on the disk. The app opens by itself, already signed in.

Everything is in `WolfrasAI\` on the disk: app, Node, engine, models, chats, keys and files. The computer provides the processor, RAM, internet, Edge and, if you allowed it, PowerShell.

**Models.** Put any `.gguf` file in `models\`; pick it from the menu by the message box. A model that reads images goes in its own subfolder together with its `mmproj…gguf` file. Other formats (such as safetensors) must be converted to GGUF first. Ollama, LM Studio and online APIs are added under Settings → Models → External APIs.

**Engine.** `wolfras.bat` runs every tool in the engine (`wolfras help`). The engine is [llama.cpp](https://github.com/ggml-org/llama.cpp) (MIT); its licence files stay in `engine\`. The admin key can also call `/v1/embeddings`, `/v1/rerank`, `/tokenize` and `/detokenize`.

Run it only on computers you are allowed to use.

`start-in-windows-sandbox.bat` runs everything inside Windows Sandbox, with internet. It needs Windows Pro, Enterprise or Education.

## The desktop app

Two copies, one for each place. Both need Node.js 22+ and internet on the PC that builds them.

- **On your computer:** run `install-to-pc.bat`, choose a folder on your SSD, then open **Wolfras AI** from the desktop. Models can stay where they are or be copied in.
- **On a flash disk:** run `install-to-flash.bat`, then open **Start Wolfras AI** on the flash disk on any Windows computer.

`WolfrasAI.exe` has its own window, starts the engine and server, and stops them when you close it. It is not code-signed, so Windows may warn the first time. To update, run `git pull` and the same installer again: chats, keys, models and settings stay.

The two copies do not sync chats or API keys. Chats made in the older Edge window stay there; `start-wolfras.bat` still opens it.

## Many chats at once

Start a new chat while others are still answering. Each chat keeps its own model and gets its own workspace, under `wolfras-workspaces` in your default folder (asked on first start on each computer). Pick another folder for any chat with the folder button; a copy of the chat is kept in its folder, in `wolfras-chats`. Outside APIs answer side by side. The offline model answers one chat at a time.

There is no limit on tool calls in a reply. **Stop** ends one chat, **Stop all** ends everything. Watch this with a paid API key.

## Bypass permissions

**Mode: Bypass permissions** runs every command, file change and request without asking, including as root. From the Linux sandbox the AI can then mount your Windows drives, so it has your whole computer. A web page or file it reads could steer it into doing harm. Use **Ask before changing files** unless you accept that.

## Terminal and files

The right panel has a **Terminal** for your own commands (Enter runs, "root" for installing packages; no interactive programs such as `vim`) and **Files**, with a filter and a viewer. In the desktop app, Files can open the folder in Explorer, VS Code or PowerShell.

## Claude on claude.ai using this computer

Claude (also on the Free plan) can read and change files and run commands here, through a small connector you host on your own server. Setup is in [connector/README.md](connector/README.md): start it on the server, fill in **Settings > Claude** in the app, then add `https://YOUR-DOMAIN/mcp` as a custom connector in Claude. The **Claude** tab on the right shows everything Claude does.

## Real terminals (desktop app)

Open the **Terminal** tab and press **+**. You get the shells on this computer: PowerShell, Command Prompt, PowerShell 7 if installed, and every WSL distribution (Ubuntu, Kali and so on). Each tab starts in the chat's folder and stays running while you do other things. Ctrl+C copies selected text, otherwise it interrupts; Ctrl+V pastes. What you type there is not shown to the AI. In a normal web browser the tab keeps the simpler line-by-line terminal.

## Files

The **Files** tab opens files in tabs with line numbers. **Edit**, then **Save** (Ctrl+S). If the file changed on disk after you opened it, saving is refused so nothing is overwritten. **Add to chat** puts `@path` in your message so the AI reads that file. An orange dot marks files the AI changed.

## Your Ubuntu and Kali on the flash disk

1. Install the app on the flash disk (`install-to-flash.bat`).
2. On the computer that has your Ubuntu and Kali, run `copy-wsl-to-flash.bat` and give the folder, for example `E:\WolfrasAI`.
3. On any Windows computer with WSL 2, the app's Terminal tab shows **Ubuntu (on this disk)** and **Kali (on this disk)**. The AI can use them too if you answered yes to shell access.

Know before you use it:

- Your files, passwords, SSH keys and tokens inside those distributions travel on the flash disk. Anyone holding it can read them.
- They are copies. Changes on the flash disk and on your computer do not sync.
- They need free space on the flash disk (the script checks first), and they are slower there than on an SSD.
- The other computer needs WSL 2 installed (`wsl --install`, which needs an administrator once).
- Close the app before unplugging. If Windows says the disk is in use, run `wsl --shutdown`.
- Never run `wsl --unregister wolfras-...`: it deletes the copy.

## Ubuntu and Kali

The AI can run commands in the computer's own WSL Ubuntu and Kali. `setup-wsl.bat` installs them on the drive you choose. Then set `ALLOW_HOST_SHELL=true` in `.env` (the installer asks) and restart.

They are **not sandboxed**: they can read your Windows drives and reach your network, so every command asks first. They live on each computer, not on the flash disk; only the Alpine sandbox travels with it. On a flash disk, WSL mounts the drive for you.

## The app window

The launcher opens Wolfras AI in its own window.

- **Left bar:** new task, chats, tasks, files, terminal, browser, models, tools, light or dark, settings. Hover a button to see its name.
- **Queue:** send a message while a reply runs, or while the model loads, and it goes when its turn comes. The queue is lost if you close the window.
- **Steps:** when the model keeps a task list, it shows above the chat with "Step 2 of 5".
- **Live view:** changed files, commands, pages and every tool call. Read only.
- **Undo changes:** puts back files changed by the file tools since Wolfras started. It cannot undo what a shell command did.
- **Stop all:** stops the reply, clears the queue and ends running commands.
- **Ctrl K:** search commands and chats. **Advanced:** CPU, RAM, disk and speed.

## The offline model starts off

On the flash disk, starting Wolfras AI does not load the model, so it uses no RAM for it. Outside APIs work straight away. To use the model on your disk, turn on **Settings, Models, Use the offline model**, or pick it in the model list. Turn it off to free the memory. A hosted server loads the model as before; set `MODEL_ON_DEMAND=true` to change that.

## Agent tools (admin key)

Web search, page reading, HTTP requests, a separate browser with an empty profile, files in `data/workspace`, and JavaScript in a QuickJS sandbox. Clicking, typing and sending data ask you first. The tools cannot reach this computer or your local network. See Sandboxes for shell commands.

Web pages can contain text that tries to steer the model, so read each approval before you accept it.

## Sandboxes and shell commands

| How you start | Shell the AI gets | What it can reach |
| --- | --- | --- |
| `start-wolfras.bat` after `setup-linux-sandbox.bat` | Linux (bash, Python, Node, git) | The workspace folder and the network |
| `start-wolfras.bat` with `ALLOW_HOST_SHELL=true` | PowerShell on the real computer, no sandbox | Everything you can reach on that computer |
| `start-in-windows-sandbox.bat` | PowerShell | The sandbox, this folder and the internet |

Commands on the real computer always ask first, in every mode. WSL and Windows Sandbox do not combine: WSL does not run inside Windows Sandbox. The Linux sandbox needs WSL2 on the PC and an NTFS flash disk. It can reach your local network, and WSL is not as strong a wall as a separate machine.

The mode menu by the message box: **Ask first** approves every command. **Auto in sandbox** runs sandboxed commands (not root ones) without asking; only use it when the workspace holds nothing private. **Plan only** reads and plans but changes nothing.

## Working in your own folders

Press the **folder button** at the top and paste a full path, such as `D:\projects\mysite`. The AI's file tools and commands then work there; leave it empty to go back to the private workspace. Changes ask first, unless you choose **Auto-edit files**. A whole drive and Wolfras AI's own folder are refused.

## Agent features

- `data/workspace/WOLFRAS.md`: notes the AI reads in every chat (like CLAUDE.md). It can add to it with your approval.
- `data/workspace/skills/<name>/SKILL.md`: instructions it reads for matching tasks.
- A task list, background commands, and helper agents with their own context.
- MCP servers, under Settings → MCP.

## External APIs (admin key)

Settings → Models → External APIs. Any OpenAI-compatible HTTPS API. Keys are stored as plain text in `data/providers.json`: if you lose the flash disk, revoke them at the provider.

Add one from the model picker under the message box ("+ Add API key…") or in Settings, Models. Pick a preset or type any OpenAI-compatible base URL, paste your key, and press **Add provider**. Leave "Models" empty to ask the provider for its list.

Anthropic is reached through its OpenAI-compatible endpoint, which Anthropic describes as meant for testing and comparing rather than production. Sampling settings are not sent to it. An API key is billed separately from a chat subscription.


## Local setup

You need Node.js 22 or newer and a recent [llama.cpp](https://github.com/ggml-org/llama.cpp/releases).

1. Start llama-server. Its default port is not 8080, so set it.

   Router mode (lets the admin download and switch models). Put your `.gguf` files in one folder:

   ```sh
   llama-server --host 127.0.0.1 --port 8080 --models-dir ./models --models-max 1 -c 8192
   ```

   `--models-max 1` matters on a 12 GB machine: the default allows four models in memory.

   Or serve one model only (the Models tab then cannot download or switch):

   ```sh
   llama-server --host 127.0.0.1 --port 8080 -m ./models/your-qwen.gguf -c 8192
   ```

2. Install, build and create your keys, from this folder:

   ```sh
   cp .env.example .env
   npm run setup
   npm run build
   npm run keys -- create admin --admin
   npm run keys -- create friend
   npm start
   ```

3. Open <http://127.0.0.1:3000> and paste a key in Settings, General. Each key is shown once.

```sh
npm run keys -- list
npm run keys -- revoke <id>     # takes effect immediately
```

For development, run `npm run dev` in `server/` and in `web/` (Vite proxies to port 3000).

## Model features

| Feature | Needs |
| --- | --- |
| Thinking levels | A chat template with thinking support |
| Images, PDF as image | A vision model with its `mmproj` file |
| Voice messages, audio files, transcription | A model with audio input |
| Tools and MCP | A chat template with tool support |

Unsupported controls are disabled. Without vision, PDFs are sent as text.

Thinking budgets are Off 0, Low 512, Medium 2048, High 4096 and Max unlimited. Thinking counts
towards `MAX_TOKENS`. To have the model wrap up cleanly when a budget runs out, start llama-server
with `--reasoning-budget-message "Time to answer."`.

## Cloudflare tunnel

Keep `HOST=127.0.0.1` and set `TRUST_PROXY=true` in `.env`. Tunnel port 3000 only, never 8080.

**Use a named tunnel** (needs a domain on Cloudflare):

```sh
cloudflared tunnel login
cloudflared tunnel create wolfras
cloudflared tunnel route dns wolfras chat.example.com
cloudflared tunnel run --url http://127.0.0.1:3000 wolfras
```

**Quick tunnels** (`cloudflared tunnel --url http://127.0.0.1:3000`) need no domain, but Cloudflare
says they do not support server-sent events, so replies will not stream. Use one only for a short test.

Cloudflare closes connections that stay silent for about two minutes. The backend sends keep-alives
for streaming requests. Use `"stream": true` from API clients, especially on a CPU.

## API

OpenAI-compatible. The model name is always `wolfras-ai`.

```sh
curl https://chat.example.com/v1/models -H "Authorization: Bearer $KEY"

curl -N https://chat.example.com/v1/chat/completions \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"model":"wolfras-ai","stream":true,"messages":[{"role":"user","content":"Hello"}]}'
```

```python
from openai import OpenAI
client = OpenAI(base_url="https://chat.example.com/v1", api_key="wai_...")
```

Notes:

- The Wolfras AI instructions are always first. Your system message is added after them.
  This controls what is sent, not what a model will do: a determined user may still talk a model out of it.
- Only known sampling and tool parameters are forwarded. Images and audio must be inline base64.
- Limits (rate, size, max tokens, queue) are set in `.env`.

## Security

- Only key hashes are stored (`data/keys.json`). Keys and messages are never logged.
- MCP URLs must resolve to public addresses, including after DNS lookup. Redirects are refused.
- Model management needs an admin key.
- The JavaScript tool runs in a sandboxed frame with no network and no access to the page.
- Tools run without a confirmation prompt. Add only MCP servers you trust.
- Chats, settings and your API key are stored unencrypted in the browser's IndexedDB.

## Tests

```sh
npm test            # backend and library tests
npm run typecheck
cd web && npm run build && npm run e2e   # browser test, needs Chrome (CHROME_PATH)
```

The tests use a stand-in for llama-server (`server/test/fake-llama.ts`), not a real model.

## Known gaps

- Conversations stay in one browser. Use Settings, Data to move them.
- Import reads Wolfras AI files only, not exports from other apps.
- MCP supports Streamable HTTP servers only (no SSE transport, no OAuth).
- PDFs are limited to the first 20 pages; recordings to 5 minutes.
- Only the admin sees real model names (in the picker and manager). Everyone else sees Wolfras AI.

## While the AI is working

- **Send now** (Enter): the message joins the reply being written. The AI reads it at its next step, after the current text or tool finishes, without stopping.
- **Queue** (Alt+Enter): the message is sent after the reply is finished.

## Browser panel

The Browser tab shows the AI's own browser with an address bar. Pick Edge or Chrome; each keeps its own sign-ins. Sign in there once and it stays signed in. It does not import cookies from your everyday browser, and pages on this computer or your local network are blocked. Sign-ins made on the flash disk may be asked for again on another computer, because Windows locks saved cookies to the account that made them.
