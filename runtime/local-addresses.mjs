import { networkInterfaces } from 'node:os';
import { isIP } from 'node:net';

/** Tunnel and container interfaces carry addresses that never route to this
 * host from a LAN peer. They stay out of the advertised member entries, but
 * they are still reported so an operator can see what this machine owns. */
export const TUNNEL_INTERFACE = /^(?:docker|veth|br-|virbr|tun|utun|tap|wg|tailscale|zt|ppp|awdl|llw|bridge)/i;

/** RFC1918 private ranges. A public address assigned to a local interface is
 * never advertised as a member entry: it is not a LAN peer path. */
export function classifyAddress(address) {
  if (typeof address !== 'string' || isIP(address) !== 4) return 'other';
  if (address.startsWith('127.')) return 'loopback';
  const [a, b] = address.split('.').map(Number);
  if (a === 10 || a === 192 && b === 168 || a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 169 && b === 254) return 'link-local';
  return 'public';
}

/** Every IPv4 address this machine owns, with the interface it came from. */
export function localAddresses({ interfaces = networkInterfaces() } = {}) {
  const rows = [];
  for (const [name, entries] of Object.entries(interfaces ?? {})) {
    for (const entry of entries ?? []) {
      const family = entry.family === 'IPv4' || entry.family === 4 ? 'IPv4' : entry.family;
      if (family !== 'IPv4') continue;
      if (typeof entry.address !== 'string' || isIP(entry.address) !== 4) continue;
      rows.push({
        interface: name,
        address: entry.address,
        cidr: typeof entry.cidr === 'string' ? entry.cidr : null,
        scope: classifyAddress(entry.address),
        internal: Boolean(entry.internal),
        tunnel: TUNNEL_INTERFACE.test(name),
      });
    }
  }
  return rows.sort((a, b) => a.address.localeCompare(b.address, 'en', { numeric: true }));
}

/** Addresses a LAN peer can reach: private, not loopback, not the host's own
 * owner entry. Tunnel addresses stay included so a VPN peer is served too. */
export function lanAddresses(options = {}) {
  const seen = new Set();
  const rows = [];
  for (const row of localAddresses(options)) {
    if (row.internal || row.scope !== 'private') continue;
    if (seen.has(row.address)) continue;
    seen.add(row.address);
    rows.push(row);
  }
  return rows;
}
