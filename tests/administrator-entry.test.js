import test from 'node:test';
import assert from 'node:assert/strict';
import { mountAdministratorEntry } from '../carrier/administrator-entry.mjs';

function eventContext() {
  const listeners = new Map();
  return {
    listeners,
    on(event, handler, options = {}) {
      const list = listeners.get(event) ?? [];
      if (options.prepend) list.unshift(handler); else list.push(handler);
      listeners.set(event, list);
      return () => { const index = list.indexOf(handler); if (index >= 0) list.splice(index, 1); };
    },
  };
}

test('public root redirects every account to one service entry without relaying credentials; native owner auth stays separate', async () => {
  let ownerCalls = 0;
  const ctx = eventContext();
  const server = {
    getOrigin: () => 'http://127.0.0.1:59080',
    async fallback(_req, res) { ownerCalls++; res.writeHead(401, {}); res.end('native owner authentication required'); },
  };
  const auth = { trust(headers) { if (headers.host !== '192.168.1.7:59080') throw Object.assign(new Error('denied'), { code: 'HOST_DENIED' }); } };
  const dispose = mountAdministratorEntry(server, auth, ctx);
  assert.deepEqual([...ctx.listeners.keys()].sort(), ['webserver/authorize', 'webserver/request']);
  const authorize = ctx.listeners.get('webserver/authorize')[0];
  const requestHandler = ctx.listeners.get('webserver/request')[0];
  const request = async (headers, method = 'GET', url = '/') => {
    const result = {};
    const next = async () => {
      await server.fallback({ headers, method, url }, { writeHead(status, values) { result.status = status; result.headers = values; }, end(body) { result.body = body; } });
    };
    await requestHandler({ headers, method, url }, { writeHead(status, values) { result.status = status; result.headers = values; }, end(body) { result.body = body; } }, next);
    return result;
  };
  assert.deepEqual(authorize({ url: new URL('http://192.168.1.7:59080/lan/'), headers: new Headers({ host: '192.168.1.7:59080' }) }, 'anonymous'), { kind: 'allow' });
  assert.equal(authorize({ url: new URL('http://192.168.1.7:59080/lan/auth'), headers: new Headers({ host: '192.168.1.7:59080' }) }, 'anonymous').kind, 'allow');
  assert.equal(authorize({ url: new URL('http://192.168.1.7:59080/lan/'), headers: new Headers({ host: '192.168.1.7:59080' }) }, 'owner'), undefined);
  assert.equal(authorize({ url: new URL('http://192.168.1.7:59080/api/session/list'), headers: new Headers({ host: '192.168.1.7:59080' }) }, 'anonymous'), undefined);
  assert.equal(authorize({ url: new URL('http://untrusted.example:59080/lan/'), headers: new Headers({ host: 'untrusted.example:59080' }) }, 'anonymous'), undefined);
  const guest = await request({ host: '192.168.1.7:59080', origin: 'https://external.example', 'sec-fetch-site': 'cross-site' }, 'GET', '/?token=not-a-credential-exchange');
  assert.equal(guest.status, 302); assert.equal(guest.headers.location, '/lan/');
  assert.equal(guest.body, undefined); assert.equal(guest.headers['set-cookie'], undefined);
  assert.equal((await request({ host: '192.168.1.7:59080' }, 'POST')).status, 405);
  const head = await request({ host: '192.168.1.7:59080' }, 'HEAD'); assert.equal(head.status, 302); assert.equal(head.body, undefined);
  assert.equal((await request({ host: 'untrusted.example:59080' })).status, 401);
  assert.equal((await request({ host: '127.0.0.1:59080' })).status, 401); assert.equal(ownerCalls, 2);
  const passthrough = await request({ host: '192.168.1.7:59080' }, 'GET', '/api/lan-workspace');
  assert.equal(passthrough.status, 401); assert.equal(ownerCalls, 3);
  dispose();
  assert.equal([...ctx.listeners.values()].reduce((count, list) => count + list.length, 0), 0);
});
