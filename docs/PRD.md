# frencrew: PRD

**frencrew is your local harness control: pick the model you want, and Claude Code or Codex runs it in a sandbox.**

Status: draft v0.6 · 2026-11-14 · Stack: [TECH-STACK.md](TECH-STACK.md)

## What it is

- **The goal: working in frencrew is like running Claude Code or Codex yourself, except that nothing they do can harm your machine.** Same CLIs, same models, same tools, your skills. The differences are the ones the sandbox exists for:
  - it works on a copy of your repo, and its work comes back only as a branch you ask for;
  - it sees committed files, not `.env` or anything else git ignores;
  - it cannot reach your home folder, your SSH keys, your LAN or other conversations;
  - it cannot push, as it has no remote and no credentials of yours.

- A personal web app on your laptop, used at `localhost`. The MVP targets **Linux**. macOS comes later, so nothing may be Linux-host-specific.
- **You pick a model; the model picks the CLI:**
  - Claude → **Claude Code**
  - OpenAI or free models → **Codex**
- **Every agent runs in its own sandbox,** one container per thread. Never on the host or in your real repos.
- **Code reaches your repo only as a branch you create after review.**
- **Two spaces:**
  - **Projects**: coding on a git repo
  - **Assistant**: general tasks, no repo
- **Not an agent harness.** Claude Code and Codex are the harnesses; frencrew never calls a model itself.

**Not in the MVP:** cloud deployment, multiple users or logins, phone access, paid APIs, our own agent loop, an IDE, running agents on the host.

## UI

```
┌──────────────┬──────────────────────────────────────┬────────────────┐
│ 📥 Inbox  3  │ Fix login bug · Opus · [Chat|Terminal]│ [Diff] [Files] │
│ 📁 PROJECTS  │  you: fix the login redirect loop     │  src/auth.ts   │
│  frencrew ●2 │  ▸ Edited src/auth.ts  +12 −3         │  - if (user)   │
│ 💬 ASSISTANT │  ▸ Ran pnpm test ✓                    │  + if (session)│
│ ⏰ AUTOMATIONS│  ┌ Run `rm -rf dist`? Allow │ Deny ┐  │ [Bring to repo]│
│ ⚙ Settings   │ [Opus ▾][High ▾][Auto ▾]      Send   │                │
└──────────────┴──────────────────────────────────────┴────────────────┘
```

- **Sidebar:** Inbox, Board, Projects, Assistant, Automations, Settings. Each thread shows its status (Working, Needs you, Done, Failed) and whether it's unread.
- **Home:** start a conversation, and answer what the waiting ones ask (a question or an approval) without opening them.
- **Board:** every thread in a column per status, with a filter by project. Read-only: a thread's status is the agent's doing.
- **Thread:** messages, collapsible tool cards and approval cards.
- **Composer:** model picker (grouped Claude / OpenAI / Free), reasoning level, access mode.
- **View switch:** Chat or Terminal (the real CLI).
- **Right panel:** Diff (with line comments) and Files.
- Dark and light themes.

## Features (MVP)

**Threads**
1. Register a local git repo as a project, or a folder that holds several: each repo found in it (up to three folders down) is cloned at its place in the workspace, on a branch you pick. Files of the folder that are in no repo are not copied. A repo on GitHub (or any git host) can be a project without a folder of yours: frencrew keeps its own clone, fetches it before each message, and pushes the branch you bring back. Git on the host does that with your sign-in, which never enters a sandbox.
2. A Projects thread clones a branch you pick into its sandbox. Uncommitted and untracked files (such as `.env`) are never included. When the branch gets new commits in your repo, the clone gets them before the thread's next message: an untouched clone moves along, and one with work in it gets them as `origin/<branch>`.
3. An Assistant thread starts with an empty workspace.
4. The model picker chooses the CLI. After the first message, only models for that CLI are shown.
5. Answers stream in as they're written.
6. Messages sent while the agent is busy wait in a queue.
7. Stop, then resume. Threads survive restarts.
8. Attach files, which are copied into the sandbox.
9. Delete a thread together with its sandbox.

**Approvals**
10. **Ask first:** Allow, Always allow or Deny for each action. **Auto:** Claude asks only for what it judges risky. **Full access:** no prompts, but still inside the sandbox. Codex threads are Full access only, because Codex can't ask before actions inside the sandbox ([S3](SPIKES.md#s3-codex-approvals)).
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
| Browser | Off · Local only (apps running in the sandbox) · Any website | Local only, or what you choose in Settings |
| Approvals | Ask first (Claude only) · Auto (Claude only) · Full access | Auto (Claude), Full access (Codex) |

Threads never see each other's files. They see each other's conversation only inside one project, as read-only transcripts; automation runs and Assistant threads see none and show none.

**Shared transcripts:** the threads of a project each find the others in `/conversations`, one Markdown file per thread: your messages, the agent's answers and one line per tool call. A turn starts by naming the ones that changed since the last. Always on, and no AI summary.

**Automations**
14. An automation is a message plus a model, its settings, days and a time. Each run is a new thread.
15. Missed runs are skipped. Each automation has an On/Off switch and a Run now button. All automations share a cap of 20 runs a day.
16. Results land in the Inbox. Runs with nothing to report archive themselves.

**Notifications**
17. A browser notification when a thread needs you, finishes or fails.

**Free models**
18. Free models run through Codex only: OpenRouter `:free` and the ChatGPT Free plan. Local Ollama comes later, because the sandbox blocks the host.

**Skills**
19. frencrew's own skills live in `skills/<name>/SKILL.md`, and one copy works for both CLIs.
20. They are mounted read-only into every sandbox. There is no marketplace.
21. Built-in skill `report`: an automation run says whether it found something.

**Terminal view**
22. Runs the real `claude` or `codex` terminal UI in the sandbox, resuming the same session.
23. Only one side drives a session at a time. Switching waits until the agent is idle.
24. While the terminal is open, frencrew pauses tracking for that thread. The chat shows a "Terminal session" marker, and the Diff still shows every change.

**GitHub in the Inbox**
25. With the GitHub plugin, the Inbox also lists the open pull requests that ask for your review and the open issues assigned to you, read at most every two minutes. **Start a conversation** opens the form of the project whose repo it is, with the message written and a pull request's branch picked. Nothing is sent until you send it.

**Plan usage**
26. The sidebar shows how much of your Claude and ChatGPT plans is left: per CLI the limit closest to running out, and on a click every limit with when it resets. Each CLI reports it itself, with no model turn ([S9](SPIKES.md#s9-plan-usage)).

**Browser**
27. A tool you add in Settings. The agent opens pages, clicks, types and takes screenshots. Only the browser is limited by its setting: with Network open, the agent can still fetch a website itself.
28. It starts signed out everywhere, and never gets your Claude, ChatGPT or GitHub login.
29. **Browser** in a conversation shows it live, and you can use it too. Where you sign in, the agent can act as you; the sign-in is deleted with the conversation.

## Rules

**Terms of service (never broken)**
- Only official, unmodified CLIs, reached through their documented interfaces via ACP adapters.
- frencrew never logs you in and never reads your tokens. You sign in to each CLI yourself.
- How much of a plan is left comes from the CLI's own usage report (`/usage`, `/status`), asked for over ACP. frencrew reads no token and calls no usage endpoint for it.
- Claude Code never runs non-Claude models. Free models go through Codex.
- Customization only through official channels: skills, `CLAUDE.md`, `AGENTS.md`, MCP.
- Personal, ordinary use. No hosted mode, and automations are capped.
- The repo is private. If it ever goes public, each person runs it themselves with their own login. Hosting it for other people would need API keys and Anthropic's Commercial Terms.
- Re-check the terms before each release.

**Sandbox**
- Every AI call runs in a sandbox. There is no "run on host" option: it wouldn't save memory and it would break isolation.
- A project is cloned into the sandbox, never mounted. A mounted repo would let an agent's mistake delete work you have not committed, read files git ignores (`.env`), and write git hooks or config that later run on the host. Instructions to the agent lower the odds of that and cannot rule it out; a copy can.
- One container per thread. It stops after 10 minutes idle. At most 3 run at once: a new one takes the place of an idle one, and waits only when all 3 are working.
- Only these are mounted: the thread's workspace, the thread's CLI session data, the CLI login file, the skills (read-only) and, in a project, the transcripts of that project's threads (read-only). Never your home folder, `~/.ssh`, the Docker socket or other workspaces.
- The browser runs in a container of its own that shares only the sandbox's network: no workspace, no logins, no home folder. What it remembers is in a volume of its own, deleted with the conversation. Chromium's own sandbox is off, as it needs rights no container of ours has. Firewall rules for the browser's user keep it to its setting, and the agent cannot start another Chromium from the image.
- Runs as a non-root user. A sandbox may use up to half of Docker's memory and CPUs (at least 2 GB and 2 CPUs) and 4096 processes, so builds and test runs behave as they do outside it.
- The image starts with git, Node with npm and yarn, ripgrep, curl and the GitHub CLI. Everything else is a tool you add in Settings: Python, a C toolchain, jq, zip, pnpm, uv, mise, or any language mise installs (`go`, `rust@1.83`, `java@21`). It is installed into the image, for every conversation. Nothing can be installed system-wide at run time; with mise or uv added, an agent can still install a version for itself, into its own home folder.
- Every added tool is a layer of its own. Settings shows what the image weighs, what each part of it weighs (the parts add up to the total), and how often agents ran each tool, and uninstalls a tool by rebuilding the image without it.

**Credentials**
- Claude and ChatGPT logins: you sign in through the official CLI, run inside a sandbox. The login is stored in a private Docker volume, and frencrew never reads it.
- Free-provider API keys: kept in `~/.frencrew/secrets` (`chmod 600`) and passed only to the process that needs them.
- GitHub (a plugin, optional): you sign in through GitHub's own CLI, run inside a sandbox, and the login is stored in a Docker volume of its own that no conversation's sandbox is given. frencrew reads its token only to hand it to git on the host for one clone, fetch or push, and to ask GitHub from the host which pull requests and issues wait for you, and keeps it in memory. Without the plugin, git on the host signs in as it does for you.
- Never stored in the database, logs or browser.

**Performance (same as the bare CLI)**
- First token: at most 100 ms slower. Streaming: at most 50 ms extra delay. Tool execution: at most 5% slower. Terminal keystrokes: at most 20 ms delay.
- The CLI stays alive between messages. A sandbox starts when you send a message.

**Other**
- The server listens only on `127.0.0.1`, and every request needs a local token.
- Claude Code, Codex and their adapters are installed in the sandbox image at default versions. Settings can check for updates, install them, and roll back one update at a time.
- One command to start. Data goes in SQLite at `~/.frencrew/`. $0 beyond the subscriptions.

## Roadmap

| Phase | Contents |
|---|---|
| M0 | Spikes S1–S7, bootstrap, sandbox image, sign-in, skills mount |
| M1 | Claude chat, thread lifecycle, approvals, access settings, Projects, Terminal view |
| M2 | Codex, Diff, Bring to my repo |
| M3 | Automations, Inbox, notifications |
| M4 | Free models |
| Later | macOS (Colima) testing, local Ollama models, plain-chat mode for free models (only if S4 fails), a runner container without credentials, phone access, Best-of-N, OS keychain |

## Spikes

| ID | Question |
|---|---|
| S1 | Claude Code via ACP in a container: streaming, approvals, resume, latency |
| S2 | Can sandboxes share one login file? Does token refresh still work? |
| S3 | Do Codex approvals still fire inside a container? |
| S4 | Do free models work through Codex, including tool calls and the request limits? |
| S5 | Memory use and startup time on Linux |
| S6 | Does one `SKILL.md` load in both CLIs? |
| S7 | Can a session hand off from Chat to Terminal and back? |

## Sources
- Anthropic: [legal](https://code.claude.com/docs/en/legal-and-compliance) · [SDK with your plan](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) · [LLM gateway](https://code.claude.com/docs/en/llm-gateway) · [authentication](https://code.claude.com/docs/en/authentication)
- OpenAI: [app-server](https://learn.chatgpt.com/docs/app-server) · [automations](https://developers.openai.com/codex/app/automations) · [pricing](https://developers.openai.com/codex/pricing)
- Survey: [T3 Code](https://github.com/pingdotgg/t3code) · [Paseo](https://paseo.sh/) · [Happy](https://happy.engineering/docs/welcome) · [Grok Bot](https://www.datacamp.com/blog/grok-bot) · [OpenClaw security](https://adversa.ai/blog/openclaw-security-101-vulnerabilities-hardening-2026/)
