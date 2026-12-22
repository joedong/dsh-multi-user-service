import { networkInterfaces } from 'node:os';
import { isIP } from 'node:net';
import { TUNNEL_INTERFACE, localAddresses } from './local-addresses.mjs';

const privateV4 = address => {
  if (isIP(address) !== 4) return false;
  const [a, b] = address.split('.').map(Number);
  return a === 10 || a === 192 && b === 168 || a === 172 && b >= 16 && b <= 31;
};

export const isWildcardHost = host =>
  host === '0.0.0.0' || host === '::' || host === '[::]' || host === '[::0]';
export const isAddressHost = host => {
  if (typeof host !== 'string' || host === '') return false;
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  return isIP(bare) !== 0;
};

/** Each installation resolves its own entry. An explicit origin remains the
 * operator's authority; no deployment-specific address is shipped in the plugin. */
export function memberEntry({ ownerOrigin, memberOrigin, interfaces = networkInterfaces() }) {
  if (memberOrigin) {
    try {
      if (!isWildcardHost(new URL(memberOrigin).hostname)) return memberOrigin;
    } catch { /* an unparsable override falls through to detection */ }
  }
  const owner = new URL(ownerOrigin);
  const candidates = Object.entries(interfaces).flatMap(([name, rows]) =>
    (rows ?? [])
      .filter(row => !row.internal && privateV4(row.address) && row.address !== owner.hostname)
      .map(row => ({ name, address: row.address })));
  const candidate = candidates.find(row => !TUNNEL_INTERFACE.test(row.name)) ?? candidates[0];
  const hostname = candidate?.address ?? (owner.hostname === 'localhost' ? '127.0.0.1' : 'localhost');
  return `${owner.protocol}//${hostname}${owner.port ? ':' + owner.port : ''}`;
}

/** Every LAN-reachable member entry of this host, most usable first.
 *
 * The owner keeps a single advertised address, but the member carrier accepts
 * requests addressed to any of the host's own IPv4 addresses, so a member on
 * any local subnet (or VPN) reaches the service. A fixed operator override
 * stays authoritative and is the only entry in that case. */
export function memberEntries({ ownerOrigin, memberOrigin, interfaces = networkInterfaces() } = {}) {
  const owner = new URL(ownerOrigin);
  if (memberOrigin) {
    try {
      const override = new URL(memberOrigin);
      if (!isWildcardHost(override.hostname)) return [override.origin];
    } catch { /* an unparsable override falls through to detection */ }
  }
  const seen = new Set();
  const rows = [];
  for (const row of localAddresses({ interfaces })) {
    if (row.internal || row.address === owner.hostname) continue;
    if (row.scope === 'loopback') continue;
    if (seen.has(row.address)) continue;
    seen.add(row.address);
    rows.push(row);
  }
  // An ordinary private interface is the most useful entry; a VPN or tunnel
  // address stays available but never displaces it.
  rows.sort((a, b) => Number(a.tunnel) - Number(b.tunnel) || Number(a.scope !== 'private') - Number(b.scope !== 'private') || a.address.localeCompare(b.address, 'en', { numeric: true }));
  return rows.map(row => `${owner.protocol}//${row.address}${owner.port ? ':' + owner.port : ''}`);
}
