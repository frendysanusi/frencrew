FROM node:24-bookworm-slim

# `: part=<name>` and `: tool=<id>` name a layer, so Settings can say what each one weighs.
RUN : part=core && apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates curl file gh git iptables less procps ripgrep tini tmux \
  && rm -rf /var/lib/apt/lists/*

# The tools the user added in Settings go here, one layer each, so each can be weighed and taken
# out again. src/server/tools.ts writes the lines. Nothing can be installed system-wide once a
# sandbox runs, as its root filesystem is read-only and it has no root.
# @tools

# Codex and its adapter are the versions the spikes verified (docs/SPIKES.md), and Codex matches what
# codex-acp pins. Claude Code lists its models itself, so a new model needs a newer pin here, with the
# adapter release built for it.
# The default versions. Settings can update them.
ARG CLAUDE_CODE=2.1.358
ARG CLAUDE_ACP=0.120.1
ARG CODEX=0.172.0
ARG CODEX_ACP=2.13.0
RUN : part=clis && npm install -g \
    @anthropic-ai/claude-code@${CLAUDE_CODE} \
    @openai/codex@${CODEX} \
    @agentclientprotocol/claude-agent-acp@${CLAUDE_ACP} \
    @agentclientprotocol/codex-acp@${CODEX_ACP} \
  && npm cache clean --force

RUN useradd --create-home --uid 1001 agent && mkdir /workspace && chown agent:agent /workspace

COPY entrypoint.sh firewall.sh proxy.mjs browser.mjs view.mjs /usr/local/bin/
RUN chmod 755 /usr/local/bin/entrypoint.sh /usr/local/bin/firewall.sh

USER agent
# Where mise and uv put what an agent installs for itself.
ENV PATH=/home/agent/.local/share/mise/shims:/home/agent/.local/bin:$PATH
WORKDIR /workspace
ENV CLAUDE_CODE_EXECUTABLE=/usr/local/bin/claude
ENTRYPOINT ["tini", "--", "entrypoint.sh"]
CMD ["sleep", "infinity"]
