# frencrew

Harness control on your own machine. You pick a model, and its agent runs in a sandbox.

See [docs/PRD.md](docs/PRD.md) for what it does and [docs/TECH-STACK.md](docs/TECH-STACK.md) for how it's built.

## Run

You need Node 22.16 or newer (24 LTS recommended), pnpm and Docker.

```bash
pnpm install
pnpm start        # builds the UI and serves it on 127.0.0.1:7420
```

It opens in your browser, logged in. On a computer without a desktop, open the login link printed in the terminal instead. The link sets a cookie that every request needs.

Data is kept in `~/.frencrew/`, readable only by you.

## Develop

```bash
pnpm dev          # UI with hot reload on :5173, server on :7420, data in ~/.frencrew-dev
pnpm test         # Vitest
pnpm typecheck
pnpm check        # Biome lint + format check (pnpm format to fix)
pnpm db:generate  # new migration after changing src/server/schema.ts
```

Migrations run automatically when the server starts.
