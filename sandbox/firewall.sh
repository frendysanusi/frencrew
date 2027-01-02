#!/bin/sh
# Run by a short-lived helper (root, NET_ADMIN) inside the sandbox's network namespace.
# Usage: firewall.sh open <gateway-ip> <browser>
#        firewall.sh offline <proxy-ip> <proxy-port> <browser>
# <browser>: `any` lets the browser go where the agent may. Anything else keeps it on localhost.
set -e
mode=$1
for browser; do :; done
# The user the browser runs as. It shares this network from a container of its own.
uid=1002

# Docker's resolver is on loopback, and a name that is looked up leaves the sandbox.
[ "$browser" = any ] || iptables -A OUTPUT -m owner --uid-owner $uid -d 127.0.0.11 -j REJECT
iptables -A OUTPUT -o lo -j ACCEPT
[ "$browser" = any ] || iptables -A OUTPUT -m owner --uid-owner $uid -j REJECT
iptables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
iptables -A OUTPUT -d 127.0.0.11 -j ACCEPT
if [ "$mode" = offline ]; then
  # Nothing leaves except to the proxy, which decides where that may go.
  iptables -A OUTPUT -p tcp -d "$2" --dport "$3" -j ACCEPT
  iptables -A OUTPUT -j REJECT
else
  iptables -A OUTPUT -p udp --dport 53 -j REJECT
  iptables -A OUTPUT -p tcp --dport 53 -j REJECT
  iptables -A OUTPUT -d "$2" -j REJECT
  for net in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16; do
    iptables -A OUTPUT -d "$net" -j REJECT
  done
fi

ip6tables -A OUTPUT -o lo -j ACCEPT
ip6tables -A OUTPUT -j REJECT
