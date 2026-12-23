FROM node:24-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git iptables procps ripgrep tini tmux \
  && rm -rf /var/lib/apt/lists/*

# Versions verified by the spikes (docs/SPIKES.md). Codex matches what codex-acp pins.
RUN npm install -g \
    @anthropic-ai/claude-code@2.1.337 \
    @openai/codex@0.172.0 \
    @agentclientprotocol/claude-agent-acp@0.115.0 \
    @agentclientprotocol/codex-acp@2.13.0 \
  && npm cache clean --force

RUN useradd --create-home --uid 1001 agent && mkdir /workspace && chown agent:agent /workspace

COPY entrypoint.sh firewall.sh proxy.mjs /usr/local/bin/
# frennn, frencrew's own harness. Node runs its TypeScript as it is.
COPY harness /opt/frennn
RUN chmod 755 /usr/local/bin/entrypoint.sh /usr/local/bin/firewall.sh

USER agent
WORKDIR /workspace
ENV CLAUDE_CODE_EXECUTABLE=/usr/local/bin/claude
ENTRYPOINT ["tini", "--", "entrypoint.sh"]
CMD ["sleep", "infinity"]
