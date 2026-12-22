import net from 'node:net';
import { localAddresses } from '../runtime/local-addresses.mjs';

/** Forward the member ingress from every LAN address of this host to the
 * loopback DSH listener.
 *
 * Usage: node ops/relay.mjs [port] [host...]
 *
 * With no host argument the relay listens on every non-loopback IPv4 address
 * this machine owns, so a member on the wired LAN, on Wi-Fi or on a VPN
 * network reaches the service through the address that routes to them. The
 * DSH server itself keeps listening on 127.0.0.1 only; the member carrier
 * still authenticates the request host against the host's own addresses. */
const [portArgument, ...hostArguments] = process.argv.slice(2);
const port = Number(portArgument);
if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  console.error('LAN relay: a valid port is required');
  process.exit(1);
}

const hosts = hostArguments.length ? hostArguments : localAddresses()
  .filter(row => !row.internal && row.scope !== 'loopback')
  .map(row => row.address);

if (!hosts.length) {
  console.error('LAN relay: no LAN address is available');
  process.exit(1);
}

const forward = (client, targetPort) => {
  const upstream = net.connect(targetPort, '127.0.0.1');
  const close = () => { client.destroy(); upstream.destroy(); };
  client.on('error', close); upstream.on('error', close);
  client.pipe(upstream); upstream.pipe(client);
};

const servers = [];
let failures = 0;
for (const host of hosts) {
  const server = net.createServer(client => forward(client, port));
  server.on('error', error => { console.error(`LAN relay: ${host} ${error.code}`); });
  server.listen(port, host, () => console.log(`LAN relay: http://${host}:${port}/`));
  servers.push(server);
}

const shutdown = () => { for (const server of servers) server.close(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
