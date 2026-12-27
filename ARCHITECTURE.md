# Wolfras Agent: design (Phase 0)

Status: **waiting for your OK**. Nothing below is built unless the "Have now" table says so.

## 1. Goal and honest limit

An agent that plans, codes, tests, reviews and ships software from inside a sandbox, using your local model or an API model.

A 4B or 9B model on a laptop CPU will not finish large projects alone. It can do small, clearly defined tasks, slowly, with mistakes. The system is built so large projects are cut into small tasks, every task is tested and reviewed, and hard tasks can go to an API model.

## 2. What I inspected

### Have now (this repository)

| Part | State |
| --- | --- |
| Server (Fastify), chat UI, API keys, approvals | Works in tests with a fake model |
| Model server: llama.cpp b13683, router mode | Never run by me on your PC |
| External OpenAI-compatible APIs | Tested with a fake provider |
| File, search, web, browser and shell tools | Tested on Linux, not on Windows |
| Sandbox: Alpine in WSL (non-root), Windows Sandbox, QuickJS | **Never run on your PC** |
| Task list, helper agent, plan mode, notes, skills | Basic. No saved task file, reviewer or loop detection |

The current sandbox does not meet your new rules: no root inside, no resource limits, no logging proxy, and it can reach your local network. It will be replaced.

### Hardware (not verified)

You believe: Dell Vostro 3400, 11th-gen i7, 12 GB RAM, HDD. From your earlier output: C: had 1.7 GB free, F: 25 GB, E: (flash) 26 GB. Your CPU also ran at 98-100 C once. Long agent runs keep it at full load, so clean the cooling first.

Run this and send me the result:

```powershell
Get-CimInstance Win32_ComputerSystem | Format-List Model,TotalPhysicalMemory
Get-CimInstance Win32_Processor | Format-List Name,VirtualizationFirmwareEnabled
Get-PhysicalDisk | Format-Table FriendlyName,MediaType,BusType,Size
Get-Volume | Format-Table DriveLetter,SizeRemaining
wsl --status
```

### Memory budget (estimates, to be measured)

| Part | 4B model | 9B model |
| --- | --- | --- |
| Windows | 4 GB | 4 GB |
| Model and context | 3.5 GB | 7 GB |
| Sandbox (limit) | 3 GB | 3 GB |
| Total | 10.5 GB | 14 GB |

So the agent should use the **4B** model, or an API model. The 9B does not fit beside the sandbox in 12 GB.

## 3. Design

```
Windows host
  llama-server            127.0.0.1 only
  Wolfras server          agent loop, approvals, logs, dashboard, model keys
      | runs commands with `docker exec`
  WSL2 distro "wolfras-box" (Docker Engine, no Windows drives)
      agent container     Debian, root, CPU/RAM/disk limits, only /workspace
      browser + whisper   Playwright, ffmpeg (same image)
      | internal network: no other way out
      proxy container     mitmproxy: blocks, logs, asks
                              -> public internet
```

The agent loop runs **outside** the sandbox. So model keys, approvals and logs cannot be changed by anything inside it.

### Model layer
- One OpenAI-compatible client. `config.yaml` names a `default` model and a `hard` model (local or API). A task moves to `hard` after 2 failed reviews, only if you allowed it.
- Fixed token budget per part of the prompt. Old turns become a summary. Tool output is cut, and the full copy is saved to a file.
- Every tool call is checked against a schema. Bad output gets the error back, up to 3 tries. llama.cpp grammar constraints are used where possible.

### Agent loop
`plan -> act -> test -> review -> fix`, saved after each step in `workspace/.wolfras/`:
- `tasks.json`: tasks, status, tries, acceptance check
- `memory.md`: decisions and facts that survive restarts
- `events.jsonl`: every model call, tool call and approval

A task is done only when its tests pass **and** a reviewer (fresh context, sees only the task, diff and test output) accepts it. It stops and asks you on: the same call 3 times, the same test error 3 times, no file change in 8 steps, or a step or time limit.

### Tools
Terminal, files, code search, git, web search, page reading, downloads, Playwright, pip/npm/apt, test runner, linter, `analyze_video` (ffmpeg frames plus Whisper `base`). Frames are only useful to a model that reads images.

### Network and safety
- The proxy resolves every name itself and refuses loopback, private, link-local, metadata (169.254.169.254) and other non-public addresses, on each redirect too. A firewall rule blocks all direct traffic.
- It logs every request. `GET` and `HEAD` pass. Other methods wait for your approval in the dashboard. This covers form posts, logins and pushes from the terminal as well as from the browser.
- No credentials exist inside the sandbox. `git push` and publishing run outside it, only after you approve.
- The container has root but no `--privileged`, no Docker socket and no host folders except the workspace.
- `stop-all.bat` kills the agent, containers and model server.

Limits you should know: a container in WSL is weaker than a separate machine. A `GET` request can still carry data out in its address. Tools that refuse the proxy's certificate will fail. Package installs that need `POST` will ask you.

### Dashboard
A page in the current web app: task list, current step, live actions, log search, approve/deny, pause and stop.

## 4. Milestones

Each one ends with tests, results shown to you, and a git commit.

| # | Milestone | Done when |
| --- | --- | --- |
| 1 | Sandbox | Setup script builds it; limits and workspace-only mount proven by tests |
| 2 | Proxy | Public sites work; private, metadata and redirect attacks are blocked; log and approval work |
| 3 | Model layer | Config switch, context budget, summaries, validation and retry |
| 4 | Core tools | Terminal, files, search, git, tests, lint in the container; old tools moved over |
| 5 | Agent loop | Task file, resume after restart, reviewer, loop detection |
| 6 | Web tools | Search, reading, downloads, Playwright |
| 7 | Video | `analyze_video` on a sample reel |
| 8 | Dashboard | Current task, actions, logs, approve, stop |
| 9 | Proof on your PC | A real small project built end to end with your model; speed and RAM measured; README |

I can test Linux parts here. I cannot test WSL or your hardware, so milestones 1, 2 and 9 need you to run them and send me the output.

## 5. Decisions for you

1. **Disk.** Put the sandbox on F: (my suggestion: it is the internal disk, with 25 GB free) or on the flash disk (portable, much slower, about 26 GB free).
2. **Hard tasks.** Do you have an API key to use as the `hard` model, or local only?
3. **Approvals.** I assumed your line "private network ranges and cloud metadata addresses" means **block** them. Is that right?

Build on Wolfras AI, not a new project: the server, models, approvals and UI are reused.
