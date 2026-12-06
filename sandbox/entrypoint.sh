#!/bin/sh
# Runs as agent: expose the read-only skills to both CLIs, then run the command.
set -e
mkdir -p "$HOME/.claude/skills" "$HOME/.codex/skills"
for skill in /skills/*/; do
  [ -d "$skill" ] || continue
  name=$(basename "$skill")
  ln -sfn "/skills/$name" "$HOME/.claude/skills/$name"
  ln -sfn "/skills/$name" "$HOME/.codex/skills/$name"
done
exec "$@"
