#!/bin/sh
# Runs as agent: expose the read-only skills to both CLIs and to frennn, then run the command.
# /skills holds frencrew's own and /skills-user the user's for this sandbox. Of two with one name,
# frencrew's is used. A link to a skill that is no longer given is removed; other links are not ours.
set -e
for home in "$HOME/.claude/skills" "$HOME/.codex/skills" "$HOME/.frennn/skills"; do
  mkdir -p "$home"
  for link in "$home"/*; do
    [ -L "$link" ] && [ ! -e "$link" ] || continue
    case "$(readlink "$link")" in /skills/* | /skills-user/*) rm -f "$link" ;; esac
  done
  for skill in /skills-user/*/ /skills/*/; do
    [ -d "$skill" ] || continue
    ln -sfn "${skill%/}" "$home/$(basename "$skill")"
  done
done
exec "$@"
