# frencrew: PRD

**frencrew is your local harness control: pick the model you want, and Claude Code, Codex or frennn runs it in a sandbox.**

Status: draft v0.7 · 2026-12-23 · Stack: [TECH-STACK.md](TECH-STACK.md)

## What it is

- A personal web app on your laptop, used at `localhost`. The MVP targets **Linux**. macOS comes later, so nothing may be Linux-host-specific.
- **You pick a model; the model picks the harness:**
  - Claude → **Claude Code**
  - OpenAI → **Codex**
  - Models from any other provider, free ones included → **frennn**, frencrew's own harness
- **Every agent runs in its own sandbox,** one container per thread. Never on the host or in your real repos.
- **Code reaches your repo only as a branch you create after review.**
- **Two spaces:**
  - **Projects**: coding on a git repo
  - **Assistant**: general tasks, no repo
- **The server never calls a model.** Claude Code, Codex and frennn are the harnesses, and each runs inside the sandbox. frennn is frencrew's own: a small agent loop for the models the two CLIs don't run.

**Not in the MVP:** cloud deployment, multiple users or logins, phone access, paid APIs, an IDE, running agents on the host.

## UI

```
┌──────────────┬──────────────────────────────────────┬────────────────┐
│ 📥 Inbox  3  │ Fix login bug · Opus · [Chat|Terminal]│ [Diff] [Files] │
│ 📁 PROJECTS  │  you: fix the login redirect loop     │  src/auth.ts   │
│  frencrew ●2 │  ▸ Edited src/auth.ts  +12 −3         │  - if (user)   │
│ 💬 ASSISTANT │  ▸ Ran pnpm test ✓                    │  + if (session)│
│ ⏰ AUTOMATIONS│  ┌ Run `rm -rf dist`? Allow │ Deny ┐  │ [Bring to repo]│
│ ⚙ Settings   │ [Opus ▾][High ▾][Ask first ▾] Send   │                │
└──────────────┴──────────────────────────────────────┴────────────────┘
```

- **Sidebar:** Inbox, Projects, Assistant, Automations, Settings. Each thread shows its status (Working, Needs you, Done, Failed) and whether it's unread.
- **Thread:** messages, collapsible tool cards and approval cards.
- **Composer:** model picker (grouped Claude / OpenAI / frennn), reasoning level, access mode.
- **View switch:** Chat or Terminal (the real CLI).
- **Right panel:** Diff (with line comments) and Files.
- Dark and light themes.

## Features (MVP)

**Threads**
1. Register a local git repo as a project.
2. A Projects thread clones a branch you pick into its sandbox. Uncommitted and untracked files (such as `.env`) are never included.
3. An Assistant thread starts with an empty workspace.
4. The model picker chooses the harness. After the first message, only models for that harness are shown.
5. Answers stream in as they're written.
6. Messages sent while the agent is busy wait in a queue.
7. Stop, then resume. Threads survive restarts.
8. Attach files, which are copied into the sandbox.
9. Delete a thread together with its sandbox.

**Approvals**
10. **Ask first:** Allow, Always allow or Deny for each action. **Auto:** Claude asks only for what it judges risky. **Full access:** no prompts, but still inside the sandbox. Codex threads are Full access only, because Codex can't ask before actions inside the sandbox ([S3](SPIKES.md#s3-codex-approvals)). frennn threads have Ask first and Full access.
11. The agent's questions appear as answer cards.

**Diff and Bring back**
12. The diff shows changes since the thread started. Line comments are sent back to the agent.
13. **Bring to my repo** is manual, and nothing is created by default.
    - frencrew suggests a branch name and a commit message, and you can change both. Nothing is created until you confirm.
    - An existing branch is never overwritten.
    - Your checked-out branch and files are never touched.

**Access settings (per thread, enforced by the sandbox)**

| Setting | Options | Default |
|---|---|---|
| Files | Read-only · Read-write | Read-write |
| Network | Open (LAN and host blocked) · Offline | Open |
| Approvals | Ask first (Claude, frennn) · Auto (Claude only) · Full access | Ask first (Claude, frennn), Full access (Codex) |

Threads never see each other's files or sessions.

**Automations**
14. An automation is a message plus a model, its settings, days and a time. Each run is a new thread.
15. Missed runs are skipped. Each automation has an On/Off switch and a Run now button. All automations share a cap of 20 runs a day.
16. Results land in the Inbox. Runs with nothing to report archive themselves.

**Notifications**
17. A browser notification when a thread needs you, finishes or fails.

**frennn: other models**
18. Models from any OpenAI-compatible provider run through frennn, starting with OpenRouter `:free`. Local Ollama comes later, because the sandbox blocks the host.
    - You add a provider in Settings: a base URL, a key and its models. They are kept in `~/.frencrew/providers.json`, in the shape of OpenCode's config.
    - frennn reads, searches and changes files and runs commands in the workspace. It asks before it writes or runs.
    - A conversation resumes after its sandbox stops, like the CLIs' do.
    - It tells you in the conversation when a provider refuses or its request limit is reached.

**Skills**
19. frencrew's own skills live in `skills/<name>/SKILL.md`, and one copy works for every harness.
20. They are mounted read-only into every sandbox. There is no marketplace.
21. Built-in skill `report`: an automation run says whether it found something.

**Terminal view**
22. Runs the real `claude` or `codex` terminal UI in the sandbox, resuming the same session. frennn has no terminal UI.
23. Only one side drives a session at a time. Switching waits until the agent is idle.
24. While the terminal is open, frencrew pauses tracking for that thread. The chat shows a "Terminal session" marker, and the Diff still shows every change.

## Rules

**Terms of service (never broken)**
- Claude and ChatGPT are reached only through their official, unmodified CLIs, by their documented interfaces via ACP adapters.
- frennn never uses a Claude or ChatGPT login. It calls only the providers whose key you added.
- frencrew never logs you in and never reads your tokens. You sign in to each CLI yourself.
- Claude Code never runs non-Claude models. Other models go through frennn.
- Customization only through official channels: skills, `CLAUDE.md`, `AGENTS.md`, MCP.
- Personal, ordinary use. No hosted mode, and automations are capped.
- The repo is private. If it ever goes public, each person runs it themselves with their own login. Hosting it for other people would need API keys and Anthropic's Commercial Terms.
- Re-check the terms before each release.

**Sandbox**
- Every AI call runs in a sandbox. There is no "run on host" option: it wouldn't save memory and it would break isolation.
- One container per thread. It stops after 10 minutes idle. At most 3 run at once: a new one takes the place of an idle one, and waits only when all 3 are working.
- Only these are mounted: the thread's workspace, the thread's CLI session data, the CLI login file and the skills (read-only). Never your home folder, `~/.ssh`, the Docker socket or other workspaces.
- Runs as a non-root user with CPU and memory limits.

**Credentials**
- Claude and ChatGPT logins: you sign in through the official CLI, run inside a sandbox. The login is stored in a private Docker volume, and frencrew never reads it.
- Provider API keys for frennn: kept in `~/.frencrew/secrets` (`chmod 600`) and passed only to the process that needs them.
- Never stored in the database, logs or browser.

**Performance (same as the bare CLI)**
- First token: at most 100 ms slower. Streaming: at most 50 ms extra delay. Tool execution: at most 5% slower. Terminal keystrokes: at most 20 ms delay.
- The CLI stays alive between messages. A sandbox starts when you send a message.

**Other**
- The server listens only on `127.0.0.1`, and every request needs a local token.
- One command to start. Data goes in SQLite at `~/.frencrew/`. $0 beyond the subscriptions.

## Roadmap

| Phase | Contents |
|---|---|
| M0 | Spikes S1–S7, bootstrap, sandbox image, sign-in, skills mount |
| M1 | Claude chat, thread lifecycle, approvals, access settings, Projects, Terminal view |
| M2 | Codex, Diff, Bring to my repo |
| M3 | Automations, Inbox, notifications |
| M4 | frennn: our own harness, providers and keys, other models |
| Later | macOS (Colima) testing, local Ollama models, frennn extras (compacting long conversations, MCP, a terminal UI), a runner container without credentials, phone access, Kanban view, Best-of-N, OS keychain |

## Spikes

| ID | Question |
|---|---|
| S1 | Claude Code via ACP in a container: streaming, approvals, resume, latency |
| S2 | Can sandboxes share one login file? Does token refresh still work? |
| S3 | Do Codex approvals still fire inside a container? |
| S4 | Do free models hold up in frennn: tool calls, and what happens at the request limit? |
| S5 | Memory use and startup time on Linux |
| S6 | Does one `SKILL.md` load in both CLIs? |
| S7 | Can a session hand off from Chat to Terminal and back? |

## Sources
- Anthropic: [legal](https://code.claude.com/docs/en/legal-and-compliance) · [SDK with your plan](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) · [LLM gateway](https://code.claude.com/docs/en/llm-gateway) · [authentication](https://code.claude.com/docs/en/authentication)
- OpenAI: [app-server](https://learn.chatgpt.com/docs/app-server) · [automations](https://developers.openai.com/codex/app/automations) · [pricing](https://developers.openai.com/codex/pricing)
- Survey: [T3 Code](https://github.com/pingdotgg/t3code) · [Paseo](https://paseo.sh/) · [Happy](https://happy.engineering/docs/welcome) · [Grok Bot](https://www.datacamp.com/blog/grok-bot) · [OpenClaw security](https://adversa.ai/blog/openclaw-security-101-vulnerabilities-hardening-2026/)
