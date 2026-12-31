FROM node:24-bookworm-slim

# `: part=<name>` and `: tool=<id>` name a layer, so Settings can say what each one weighs.
RUN : part=core && apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates curl file gh git iptables less procps ripgrep tini tmux \
  && rm -rf /var/lib/apt/lists/*

# What an agent reaches for on a developer's own machine: nothing can be installed system-wide once
# the sandbox runs, as its root filesystem is read-only and it has no root.
# One layer for each tool, so each can be weighed, and left out: Settings builds with its ARG at 0.
# src/server/tools.ts names them.
ARG TOOL_PYTHON=1
RUN : tool=python && [ "$TOOL_PYTHON" != 1 ] || { apt-get update \
  && apt-get install -y --no-install-recommends python3 python3-pip python3-venv python-is-python3 \
  && rm -rf /var/lib/apt/lists/*; }
ARG TOOL_BUILD=1
RUN : tool=build && [ "$TOOL_BUILD" != 1 ] || { apt-get update \
  && apt-get install -y --no-install-recommends build-essential \
  && rm -rf /var/lib/apt/lists/*; }
ARG TOOL_JQ=1
RUN : tool=jq && [ "$TOOL_JQ" != 1 ] || { apt-get update \
  && apt-get install -y --no-install-recommends jq \
  && rm -rf /var/lib/apt/lists/*; }
ARG TOOL_ZIP=1
RUN : tool=zip && [ "$TOOL_ZIP" != 1 ] || { apt-get update \
  && apt-get install -y --no-install-recommends unzip zip \
  && rm -rf /var/lib/apt/lists/*; }
ARG TOOL_PNPM=1
RUN : tool=pnpm && [ "$TOOL_PNPM" != 1 ] || { npm install -g pnpm@10 && npm cache clean --force; }
# Version managers: with one, an agent installs the Node, Python or Go version a project asks for
# into its own home folder, which needs no root.
ARG TOOL_MISE=1
ARG MISE=2026.12.22
RUN : tool=mise && [ "$TOOL_MISE" != 1 ] || { arch=$(dpkg --print-architecture | sed s/amd64/x64/) \
  && curl -fsSL -o /usr/local/bin/mise \
    "https://github.com/jdx/mise/releases/download/v${MISE}/mise-v${MISE}-linux-${arch}" \
  && chmod 755 /usr/local/bin/mise; }
ARG TOOL_UV=1
ARG UV=0.14.0
RUN : tool=uv && [ "$TOOL_UV" != 1 ] || { curl -fsSL \
    "https://github.com/astral-sh/uv/releases/download/${UV}/uv-$(uname -m)-unknown-linux-gnu.tar.gz" \
  | tar -xz -C /usr/local/bin --strip-components=1; }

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

COPY entrypoint.sh firewall.sh proxy.mjs /usr/local/bin/
RUN chmod 755 /usr/local/bin/entrypoint.sh /usr/local/bin/firewall.sh

USER agent
# Where mise and uv put what they install for the agent.
ENV PATH=/home/agent/.local/share/mise/shims:/home/agent/.local/bin:$PATH
WORKDIR /workspace
ENV CLAUDE_CODE_EXECUTABLE=/usr/local/bin/claude
ENTRYPOINT ["tini", "--", "entrypoint.sh"]
CMD ["sleep", "infinity"]
