# frencrew: Tech stack

Status: v1.0 · 2026-11-14 · Requirements: [PRD.md](PRD.md)

## Stack

| Layer | Choice |
|---|---|
| Language | TypeScript (server and UI) |
| Runtime | Node 24 LTS (minimum 22.16) |
| Server | Hono + `ws` + zod |
| CLI bridge | ACP → `@agentclientprotocol/claude-agent-acp` and `@agentclientprotocol/codex-acp`, which run inside the sandbox |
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
                 ├─ /workspace (repo clone)
                 └─ /skills (read-only)
```

- **Chat:** the server talks ACP over `docker exec -i`. Streamed updates become timeline items, which are saved in SQLite and pushed to the browser.
- **Terminal:** `docker exec -it` runs tmux with `claude --resume` (with the thread's `--permission-mode`) or `codex resume`, streamed to xterm.js.
- **Code in and out:** only through `git bundle` files. The host never runs git inside the sandbox's folder.
- **Network, Open:** iptables rules set by the root entrypoint block the LAN and the host. The agent runs as a non-root user, so it can't change them.
- **Network, Offline:** the sandbox sits on an internal Docker network. Its only way out is a proxy that allows the provider's hostnames.

## Sandbox image
- Built locally on first run, so it matches the machine's CPU (arm64 or amd64).
- Contents: `node:24-bookworm-slim` plus git, tmux, iptables, ripgrep, and pinned versions of Claude Code, Codex and both ACP adapters (about 1.7 GB).
- One `claude` binary serves chat and Terminal (`CLAUDE_CODE_EXECUTABLE`). Codex follows the version `codex-acp` pins.
- Non-root user `agent`. Settings → "Update CLIs" rebuilds the image.

## Data
- `~/.frencrew/frencrew.db`: tables projects, threads, events, automations.
- `~/.frencrew/secrets`: free-provider keys (`chmod 600`).
- Docker volumes: one workspace and one home per thread, plus one login volume each for Claude and Codex. A thread's home gets a copy of the login at start, and frencrew copies it back when it changes.

## Prerequisites
- Node 24 and pnpm.
- Docker (Linux), or Colima (macOS: `brew install colima docker`).

## Fallback
If ACP fails a spike for one CLI, that CLI uses its native interface instead (the Agent SDK or `codex app-server`). Nothing else changes.
