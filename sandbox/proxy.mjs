// Offline mode's only way out: an HTTPS proxy that connects to the listed hosts and nothing else.
// Usage: proxy.mjs <port> <host>...
import http from 'node:http';
import net from 'node:net';

const [port, ...hosts] = process.argv.slice(2);
const server = http.createServer((_, res) => res.writeHead(403).end());
server.on('connect', (req, client, head) => {
  // Without a listener, one client hanging up mid-answer would end the proxy for everyone.
  client.on('error', () => {});
  const [host, to] = (req.url ?? '').split(':');
  if (to !== '443' || !hosts.includes(host)) return client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  const upstream = net.connect(443, host, () => {
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  });
  upstream.on('error', () => client.destroy());
  client.on('close', () => upstream.destroy());
});
server.listen(Number(port), '0.0.0.0');
