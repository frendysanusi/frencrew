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
- **Network, Open:** a short-lived helper container joins the sandbox's network and sets iptables rules that block the LAN, the host and outside DNS. The sandbox itself runs as `agent` with every capability dropped, so it can't change them.
- **Network, Offline:** the sandbox sits on an internal Docker network. Its only way out is a proxy that allows the provider's hostnames.
- **Browser:** headless Chromium in a second container on the sandbox's network. It starts when something first connects to it, and until then takes about 10 MB. The agent drives it over `localhost` with Playwright's MCP server. The live view is a script in the browser's container, run with `docker exec`: pictures come out, clicks and keys go in, and no port is opened.

## Sandbox image
- Built locally on first run, so it matches the machine's CPU (arm64 or amd64).
- Contents: `node:24-bookworm-slim` plus git, tmux, iptables, ripgrep, and pinned versions of Claude Code, Codex and both ACP adapters (about 1.7 GB).
- One `claude` binary serves chat and Terminal (`CLAUDE_CODE_EXECUTABLE`). Codex follows the version `codex-acp` pins.
- Non-root user `agent`, read-only root, 1 GiB memory, 2 CPUs.
- Tagged by a hash of `sandbox/`. Changing a pin in a PR rebuilds it on the next start, and old tags are removed.

## Data
- `~/.frencrew/frencrew.db`: tables projects, threads, events, automations.
- `~/.frencrew/secrets`: free-provider keys (`chmod 600`).
- Docker volumes: one workspace and one home per thread, plus one login volume shared by Claude and Codex. A thread's home gets a copy of the login at start, and frencrew copies it back when it changes.

## Prerequisites
- Node 24 and pnpm.
- Docker (Linux), or Colima (macOS: `brew install colima docker`).

## Fallback
If ACP fails a spike for one CLI, that CLI uses its native interface instead (the Agent SDK or `codex app-server`). Nothing else changes.
