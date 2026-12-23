# frencrew: Tech stack

Status: v1.1 · 2026-12-23 · Requirements: [PRD.md](PRD.md)

## Stack

| Layer | Choice |
|---|---|
| Language | TypeScript (server and UI) |
| Runtime | Node 24 LTS (minimum 22.16) |
| Server | Hono + `ws` + zod |
| CLI bridge | ACP → `@agentclientprotocol/claude-agent-acp`, `@agentclientprotocol/codex-acp` and frennn (frencrew's own, `sandbox/harness`), which run inside the sandbox |
| Sandboxes | dockerode → Docker (Linux) or Colima (macOS) |
| Database | SQLite (better-sqlite3 + Drizzle) |
| UI | React + Vite, Tailwind + shadcn/ui, zustand, TanStack Router |
| Chat, diff, terminal | Streamdown · @pierre/diffs · xterm.js |
| Tooling | pnpm (a single package) · Vitest · Biome |

**Not used:** Effect, Electron, node-pty, Next.js, PostgreSQL, Redis.

## How it fits

```
Browser ──HTTP + WebSocket──▶ frencrew server (Node, 127.0.0.1)
                                │  docker exec
                                ▼
                 one container per thread
                 ├─ claude-agent-acp → claude
                 ├─ codex-acp → codex
                 ├─ frennn → your providers
                 ├─ /workspace (repo clone)
                 └─ /skills (read-only)
```

- **Chat:** the server talks ACP over `docker exec -i`. Streamed updates become timeline items, which are saved in SQLite and pushed to the browser.
- **Terminal:** `docker exec -it` runs tmux with `claude --resume` (with the thread's `--permission-mode`) or `codex resume`, streamed to xterm.js.
- **Code in and out:** only through `git bundle` files. The host never runs git inside the sandbox's folder.
- **Network, Open:** a short-lived helper container joins the sandbox's network and sets iptables rules that block the LAN, the host and outside DNS. The sandbox itself runs as `agent` with every capability dropped, so it can't change them.
- **Network, Offline:** the sandbox sits on an internal Docker network. Its only way out is a proxy that allows the hostnames of Claude, Codex and the providers you added.
- **frennn:** the server hands it the providers and their keys over ACP when it starts, and it keeps them in memory. The server itself never calls a provider.
- **Skills:** the sandbox links them into `~/.claude/skills`, `~/.codex/skills` and `~/.frennn/skills`. frennn tells the model their names and what each is for, and the model loads one with frennn's `skill` tool.

## Sandbox image
- Built locally on first run, so it matches the machine's CPU (arm64 or amd64).
- Contents: `node:24-bookworm-slim` plus git, tmux, iptables, ripgrep, and pinned versions of Claude Code, Codex and both ACP adapters (about 1.7 GB), and frennn, which Node runs as TypeScript.
- One `claude` binary serves chat and Terminal (`CLAUDE_CODE_EXECUTABLE`). Codex follows the version `codex-acp` pins.
- Non-root user `agent`, read-only root, 1 GiB memory, 2 CPUs.
- Tagged by a hash of `sandbox/`. Changing a pin in a PR rebuilds it on the next start, and old tags are removed.

## Data
- `~/.frencrew/frencrew.db`: tables projects, threads, events, automations.
- `~/.frencrew/providers.json`: frennn's providers, in the shape of OpenCode's config, without keys.
- `~/.frencrew/secrets`: their keys (`chmod 600`).
- Docker volumes: one workspace and one home per thread, plus one login volume shared by Claude and Codex. A thread's home gets a copy of the login at start, and frencrew copies it back when it changes.

## Prerequisites
- Node 24 and pnpm.
- Docker (Linux), or Colima (macOS: `brew install colima docker`).

## Fallback
If ACP fails a spike for one CLI, that CLI uses its native interface instead (the Agent SDK or `codex app-server`). Nothing else changes.
