import test from 'node:test';
import assert from 'node:assert/strict';
import { localAddresses, lanAddresses, classifyAddress } from '../runtime/local-addresses.mjs';
import { memberEntries } from '../runtime/member-entry.mjs';

const row = (address, extra = {}) => ({ address, family: 'IPv4', internal: false, cidr: `${address}/24`, ...extra });

test('local address inventory classifies every scope this host may own', () => {
  const rows = localAddresses({ interfaces: {
    lo0: [row('127.0.0.1', { internal: true })],
    en0: [row('192.168.228.60')],
    en1: [row('10.0.0.5')],
    utun5: [row('10.207.0.2')],
    utun4: [row('100.64.0.46')],
    utun0: [{ address: 'fe80::1', family: 'IPv6', internal: false }],
  } });
  const byAddress = Object.fromEntries(rows.map(entry => [entry.address, entry]));
  assert.equal(byAddress['192.168.228.60'].scope, 'private');
  assert.equal(byAddress['10.0.0.5'].scope, 'private');
  assert.equal(byAddress['127.0.0.1'].scope, 'loopback');
  assert.equal(byAddress['10.207.0.2'].tunnel, true);
  assert.equal(byAddress['100.64.0.46'].scope, 'public');
  assert.equal(rows.some(entry => entry.address === 'fe80::1'), false, 'IPv6 is not published as an IPv4 entry');
  assert.equal(classifyAddress('169.254.10.1'), 'link-local');
});

test('LAN inventory skips loopback and keeps one row per address', () => {
  const rows = lanAddresses({ interfaces: {
    lo0: [row('127.0.0.1', { internal: true })],
    en0: [row('192.168.228.60')],
    en1: [row('192.168.228.60')],
  } });
  assert.deepEqual(rows.map(entry => entry.address), ['192.168.228.60']);
});

test('every member entry of this host is published, not only the first one', () => {
  const entries = memberEntries({ ownerOrigin: 'http://127.0.0.1:3080', interfaces: {
    lo0: [row('127.0.0.1', { internal: true })],
    en0: [row('192.168.228.60')],
    utun5: [row('10.207.0.2')],
  } });
  assert.deepEqual(entries, ['http://192.168.228.60:3080', 'http://10.207.0.2:3080']);
});

test('a fixed operator override stays the single published member entry', () => {
  const entries = memberEntries({ ownerOrigin: 'http://127.0.0.1:3080', memberOrigin: 'https://team.example.test', interfaces: {
    en0: [row('192.168.228.60')],
  } });
  assert.deepEqual(entries, ['https://team.example.test']);
});

test('the loopback address is never offered as a member entry', () => {
  const entries = memberEntries({ ownerOrigin: 'http://127.0.0.1:3080', interfaces: {
    lo0: [row('127.0.0.1', { internal: true })],
    en0: [row('192.168.228.60')],
  } });
  assert.equal(entries.some(entry => entry.includes('127.0.0.1')), false);
  assert.deepEqual(entries, ['http://192.168.228.60:3080']);
});

test('the owner hostname is never republished as a member entry', () => {
  const entries = memberEntries({ ownerOrigin: 'http://192.168.228.60:3080', interfaces: {
    en0: [row('192.168.228.60')],
    en1: [row('10.0.0.9')],
  } });
  assert.deepEqual(entries, ['http://10.0.0.9:3080']);
});
