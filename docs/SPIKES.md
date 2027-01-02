# Spike results

Throwaway checks of the risky parts, run 2026-12-06 on Linux (Docker 29.1.3, 8 CPUs, 9 GB RAM) with Claude Code 2.1.337, Codex 0.172.0, `@agentclientprotocol/claude-agent-acp` 0.115.0 and `@agentclientprotocol/codex-acp` 2.13.0. Every run used PR 2's hardening flags: read-only root, `--cap-drop ALL`, `no-new-privileges`, PID limit.

| Spike | Question | Result | Fallback chosen |
|---|---|---|---|
| S1 | Claude via ACP in a container | **Pass** | — |
| S2 | One login shared by many sandboxes | **Fallback** | Copy the login in at start, copy it back when it changes |
| S3 | Codex approvals in a container | **Fail** | Codex threads run Full access only |
| S4 | Free models through Codex | Deferred to before PR 12 | — |
| S5 | Memory and cold start | **Pass** | Cap stays 3, memory limit 1 GB |
| S6 | One `SKILL.md` for both CLIs | **Pass** | — |
| S7 | Chat ⇄ Terminal handoff | **Pass** | — |
| S8 | Network hosts and Offline mode | **Fallback** | Offline goes through a hostname-allowlist proxy |
| S9 | How much of a plan is left, without reading a token | **Pass** | — |

## S1: Claude via ACP
- Streams token by token: about 46 chunks per answer, with the same text the CLI wrote, 10 of 10 runs.
- In `default` mode, a write asks first (Allow once, Always, Reject). Allow runs it, and Reject blocks it.
- `session/close`, then a new process and `session/resume`: the session remembers the earlier turns.
- Overhead from CLI output to the host, through the adapter and `docker exec`, over 10 warm runs:

| | median | p95 | max | budget |
|---|---|---|---|---|
| First token | 1 ms | 4 ms | 4 ms | 100 ms |
| Per chunk (461) | 1 ms | 3 ms | 15 ms | 50 ms |

- New sessions start in `auto` mode, so "Ask first" must set `default`.
- In `default` mode Claude still runs read-only commands such as `echo` without asking.
- Claude's question tool is offered only when the client declares `elicitation.form`. Questions arrive as `elicitation/create`, and a withdrawn request as `$/cancel_request`.
- The adapter sends the account's email and organization over ACP. Never log or store them.

## S2: Sharing the login
- Claude writes `.credentials.json` atomically (temp file + rename, no symlink following), and it reloads the file when its mtime changes. So a single shared file (bind mount or symlink) breaks or silently forks on the first refresh.
- Sharing the whole config folder would share sessions between threads, which the PRD forbids.
- Copy-in works: three sandboxes ran at once from copies of one login.
- No refresh happened during the spike, since Claude reported a login expiry four weeks out.
- Seen on 2026-12-07: a sandbox renewed the login within a day, and the renewal ended the old one. A copy that is thrown away without being copied back leaves every other copy unable to sign in. So the copy-back runs after each turn and before a throwaway sandbox is removed.
- **Chosen:** each sandbox gets a copy of the login at start. frencrew watches the copy's mtime (never its contents) and copies it back to the login volume when it changes. Every new start gets the newest login.
- Watch: the first real refresh in daily use. If refresh tokens rotate, a long-running sandbox could still use a stale one; it then shows "sign in again".

## S3: Codex approvals
| Codex mode | Asks first? | Actions run? |
|---|---|---|
| `read-only`, `workspace-write`, `agent` | No | No: every command fails, because Codex's own sandbox (bubblewrap) can't create a user namespace in Docker |
| full access | No, never | Yes, even when frencrew would answer Deny |

- Codex 0.172 has only two approval policies: `on-request` (the model decides) and `never`. `untrusted` is gone.
- Making bubblewrap work needs seccomp and AppArmor turned off for the sandbox, which guts the isolation. Rejected.
- `codex app-server` directly is the same engine with the same policies, so it doesn't help.
- **Decided (2026-12-06):** Codex threads run Full access only, still inside the sandbox, so the Files and Network settings still apply. "Ask first" is for Claude threads only.

## S5: Memory and cold start
| | container up | session ready | idle | peak (tool run) | terminal UI open |
|---|---|---|---|---|---|
| Claude | 0.35 s | 3.9 s | 229 MiB | 338 MiB | 317 MiB |
| Codex | 0.7 s | 2.8 s | 152 MiB | 225 MiB | 222 MiB |

- Three Claude sandboxes running tools at once: peaks of 336, 336 and 323 MiB. The host's free memory went from 4.98 GB to 4.17 GB.
- The cap of 3 fits. A 1 GB memory limit per sandbox leaves three times the measured peak as headroom.
- The image is 1.7 GB.

## S6: Skills
- One `SKILL.md` on a read-only `/skills` mount, symlinked into `~/.claude/skills/` and `~/.codex/skills/`.
- Both CLIs list it as a command and answered with the code word that only the skill held. No copying needed.

## S7: Chat ⇄ Terminal
- Claude and Codex: an ACP turn, then the real terminal UI in tmux showed it and added a turn, then ACP `session/resume` saw that turn.
- One `claude` binary serves both: `CLAUDE_CODE_EXECUTABLE=/usr/local/bin/claude`. Codex uses the version `codex-acp` pins.
- Launch the terminal with the thread's settings: `claude --resume <id> --permission-mode default` for Ask first (the terminal UI also defaults to `auto`).
- Codex: put `check_for_update_on_startup = false` at the top level of `config.toml`, or the terminal opens on an update prompt.
- Claude asks "trust this folder?" once per workspace in the terminal UI.
- As built (Claude): the terminal is a tmux session in a fresh sandbox for the thread, shown over a WebSocket. The chat adapter is not running while it is open, and the next chat message resumes the session.
- Each thread has its own home, so Claude's first-run screens (theme, security notes, trust this folder) show once per thread.
- Codex keeps a shared `codex app-server` daemon and allows one writer per session. The terminal must quit cleanly (`/quit`) before chat resumes; a killed terminal leaves the session locked until the daemon restarts.

## S8: Network
- Hosts used: `api.anthropic.com`, `mcp-proxy.anthropic.com`, `platform.claude.com` (token refresh) for Claude; `chatgpt.com`, `auth.openai.com` (token refresh) for Codex. Claude also sends telemetry to Datadog.
- Anthropic's hosts sit in its own block (`160.79.104.0/21`). OpenAI's sit on shared Cloudflare addresses, so an IP allowlist for Codex would let in much of the web.
- **Offline (chosen fallback):** the sandbox sits on an `--internal` Docker network, and its only way out is a proxy that allows those hostnames. Both CLIs worked through it, and other sites and direct connections were blocked. It needs no `NET_ADMIN`.
- **Offline as built:** one shared proxy container per frencrew instance, and the same root helper as Open mode limits each offline sandbox to the proxy's address, so sandboxes on the internal network can't reach each other or the host.
- **Open:** iptables rules from the root entrypoint. Before them, the sandbox reached the host's SSH (via the gateway and the LAN address) and another container. After them, all three were blocked and the internet still worked. As `agent`, `iptables -F` fails.
- DNS goes through `127.0.0.11` on a user-defined network.

## S9: Plan usage
Run 2027-01-01 in a throwaway sandbox with the hardening flags, on Claude Code 2.1.337, `claude-agent-acp` 0.115.0, Codex 0.172.0 and `codex-acp` 2.13.0.

- Claude: the prompt `/usage` over ACP is answered by the adapter with the plan's limits as text: `**5-hour limit** — **2%** · Resets Jan 1, 1:30 PM UTC`, then weekly and per model. The percentage is what is used. 0 tokens, session ready in 3.1 s, answer in 0.8 s. Sending `/usage` as a prompt is in the Agent SDK docs.
- Codex: the prompt `/status` is answered with `**codex 1d limit:** 100% left (resets 08:56 on Jan 2)`. The percentage is what is left. No model turn, session ready in 4.6 s, answer in 2.6 s.
- Codex's answer also holds the account's email. Only the limit lines are read, and the text is never stored, logged or sent to the browser.
- Times are in the sandbox's clock (UTC) and carry no year.
- The Claude sandbox renewed the login during the spike, so the copy-back after the probe ([S2](#s2-sharing-the-login)) is required.
- Rejected: reading the OAuth token and calling the usage endpoint, which breaks "never reads your tokens", and the status line, which only the terminal UI has.
- As built: one throwaway sandbox per signed-in CLI, with no workspace, outside the three places conversations have. The answer is kept for 5 minutes, and a CLI that has not answered in 30 seconds is given up on.
