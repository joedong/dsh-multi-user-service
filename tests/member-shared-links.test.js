import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listMemberWorkspaces } from '../carrier/workspaces.mjs';
import { memberAccessPolicy, memberPathDenial, memberSessionCwd } from '../carrier/access.mjs';
import { listSharedLinks, removeSharedLinks, sharedLinkName, sharedLinkPath, syncSharedLink } from '../runtime/shared-links.mjs';
import { MemberSessions } from '../carrier/auth.mjs';
import { LanService, MemoryStore } from '../core/service.js';

const USER = 'usr_' + 'a'.repeat(32);

async function roots(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'lan-shared-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home'), shared = join(base, 'shared');
  await mkdir(home, { mode: 0o700 });
  await mkdir(shared, { mode: 0o700 });
  await writeFile(join(shared, 'note.txt'), 'SHARED');
  return { base, home, shared };
}

test('an authorized shared directory becomes a link inside the member home', async t => {
  const f = await roots(t);
  const link = sharedLinkPath(f.home, f.shared);
  assert.equal(await syncSharedLink({ home: f.home, path: f.shared }), 'created');
  const links = await listSharedLinks(f.home);
  assert.deepEqual(links.map(row => row.link), [link]);
  assert.equal(links[0].target, f.shared);
  // A second sync is idempotent.
  assert.equal(await syncSharedLink({ home: f.home, path: f.shared }), 'unchanged');
});

test('a revoked grant loses its link and a vanished source loses its link', async t => {
  const f = await roots(t);
  await syncSharedLink({ home: f.home, path: f.shared });
  assert.deepEqual(await removeSharedLinks(f.home), [sharedLinkPath(f.home, f.shared)]);
  assert.deepEqual(await listSharedLinks(f.home), []);
  // The source directory disappears: the link must not stay as an empty project.
  await syncSharedLink({ home: f.home, path: f.shared });
  await rm(f.shared, { recursive: true, force: true });
  assert.equal(await syncSharedLink({ home: f.home, path: f.shared }), 'removed');
  assert.deepEqual(await listSharedLinks(f.home), []);
});

test('the workspace list publishes a granted shared directory beside the own projects', async t => {
  const f = await roots(t);
  await mkdir(join(f.home, 'workspace'));
  await syncSharedLink({ home: f.home, path: f.shared });
  const rows = await listMemberWorkspaces({ home: f.home, userId: USER, sharedDirectories: [{ path: f.shared, mode: 'read-write' }] });
  const shared = rows.find(row => row.shared === f.shared);
  assert.ok(shared, 'the granted shared directory is published');
  assert.equal(shared.title, 'shared');
  assert.equal(shared.mode, 'read-write');
  assert.equal(shared.path, sharedLinkPath(f.home, f.shared));
  // The link is not also listed as an ordinary project.
  assert.equal(rows.filter(row => row.path === sharedLinkPath(f.home, f.shared)).length, 1);
});

test('a shared directory without a grant is not published as a workspace', async t => {
  const f = await roots(t);
  await mkdir(join(f.home, 'workspace'));
  const rows = await listMemberWorkspaces({ home: f.home, userId: USER, sharedDirectories: [] });
  assert.deepEqual(rows.map(row => row.title), ['我的工作区']);
});

test('only a granted shared link may be requested as a session directory', () => {
  const root = '/srv/members/' + USER;
  const granted = { link: root + '/' + sharedLinkName('/srv/share/chat'), target: '/srv/share/chat', mode: 'read-write' };
  const decided = memberSessionCwd({ memberRoot: root, requested: granted.link, sharedLinks: [granted] });
  assert.equal(decided.cwd, granted.link);
  assert.equal(decided.projectId, sharedLinkName('/srv/share/chat'));
  assert.equal(decided.shared, '/srv/share/chat');
  // A name that only looks like a shared link is denied.
  assert.equal(memberSessionCwd({ memberRoot: root, requested: root + '/shared-evil', sharedLinks: [granted] }), null);
  // A path outside the member root is denied.
  assert.equal(memberSessionCwd({ memberRoot: root, requested: '/etc/passwd', sharedLinks: [granted] }), null);
  // An ordinary project keeps working.
  assert.equal(memberSessionCwd({ memberRoot: root, requested: root + '/workspace', sharedLinks: [granted] }).projectId, 'workspace');
});

test('a member sign-in hands the account to the link sync', async () => {
  const TOKEN = 'a'.repeat(43), CSRF = 'b'.repeat(43);
  const user = { id: USER, role: 'member', disabled: false };
  const core = { async execute(args) {
    if (args.action === 'login' || args.action === 'redeem') return { token: TOKEN, csrf: CSRF, user };
    if (args.action === 'me') return { user };
    throw new Error('unsupported');
  } };
  const seen = [];
  const sessions = new MemberSessions({ core, origin: 'http://192.168.1.5:59844', ownerOrigin: 'http://127.0.0.1:59844',
    onLogin: async (caller, account) => { seen.push(account?.id ?? null); } });
  await sessions.login('login', { username: 'member', password: 'synthetic password' });
  assert.deepEqual(seen, [USER], 'the sign-in hook receives the account so the links can be synced');
});

test('a revoked grant stops the execution boundary from entering the shared directory', async t => {
  const f = await roots(t);
  const home = join(f.base, 'home');
  await mkdir(join(home, 'workspace'));
  await syncSharedLink({ home, path: f.shared });
  // The shared directory is granted: a session may run inside it.
  const granted = [{ path: f.shared, mode: 'read-write' }];
  const inside = await memberPathDenial({ name: 'read', arguments: { file_path: join(f.shared, 'note.txt') } }, f.shared, { realpath, sharedDirectories: granted, memberRoot: join(home, 'workspace') });
  assert.equal(inside, undefined, 'a granted shared directory is readable');
  // The grant is revoked: the same request is denied.
  const revoked = await memberPathDenial({ name: 'read', arguments: { file_path: join(f.shared, 'note.txt') } }, f.shared, { realpath, sharedDirectories: [], memberRoot: join(home, 'workspace') });
  assert.ok(revoked, 'a revoked shared directory is denied');
});

test('a read-only shared directory never grants write access', async t => {
  const f = await roots(t);
  const readOnly = [{ path: f.shared, mode: 'read-only' }];
  const read = await memberPathDenial({ name: 'read', arguments: { file_path: join(f.shared, 'note.txt') } }, f.shared, { realpath, sharedDirectories: readOnly, memberRoot: join(f.base, 'home', 'workspace') });
  assert.equal(read, undefined);
  const write = await memberPathDenial({ name: 'write', arguments: { file_path: join(f.shared, 'new.txt') } }, f.shared, { realpath, sharedDirectories: readOnly, memberRoot: join(f.base, 'home', 'workspace') });
  assert.ok(write, 'a read-only grant stays read-only even as the session directory');
});

test('an administrator grant reaches the member as a link and a published workspace', async t => {
  const { MemberCapabilities } = await import('../carrier/capabilities.mjs');
  const f = await roots(t);
  const homeCapability = { allow: () => true };
  const core = new LanService({ store: new MemoryStore(), hostCapability: homeCapability });
  await core.start();
  t.after(() => core.close());
  const password = 'synthetic shared grant verification';
  const admin = await core.execute({ action: 'bootstrap', username: 'fixture-admin', displayName: 'Fixture', password }, { ownerBootstrap: true, audience: 'owner' });
  const created = await core.execute({ action: 'admin.createUser', username: 'member1', displayName: 'Member', password,
    access: { sharedDirectories: [{ path: f.shared, mode: 'read-write' }] } }, { token: admin.token, csrf: admin.csrf, audience: 'owner' });
  const memberId = created.user.id;

  // The grant resolves to the shared directory for this member.
  const capabilities = new MemberCapabilities({ core, hostCapability: homeCapability,
    ownership: { privateRoots: () => [], isMemberCwd: () => false }, ctx: {}, origins: { plugin: () => undefined }, protectedRoots: [], readonlyRoots: [] });
  const directories = capabilities.directories(memberId);
  assert.deepEqual(directories, [{ path: f.shared, mode: 'read-write' }]);

  // The link is created inside the member home and the workspace is published.
  const memberHome = join(f.base, 'home');
  await syncSharedLink({ home: memberHome, path: f.shared });
  const rows = await listMemberWorkspaces({ home: memberHome, userId: memberId, sharedDirectories: directories });
  const published = rows.find(row => row.shared === f.shared);
  assert.ok(published, 'the granted directory is published to the member');
  assert.equal(published.mode, 'read-write');
  assert.equal(published.path, sharedLinkPath(memberHome, f.shared));
});

test('only the granted shared directories become member workspaces, never the skill resources', async t => {
  const { MemberCapabilities } = await import('../carrier/capabilities.mjs');
  const f = await roots(t);
  await mkdir(join(f.base, 'skills', 'demo-skill'), { recursive: true });
  const skillDir = await realpath(join(f.base, 'skills', 'demo-skill'));
  const homeCapability = { allow: () => true };
  const core = new LanService({ store: new MemoryStore(), hostCapability: homeCapability });
  await core.start();
  t.after(() => core.close());
  const password = 'synthetic granted directory verification';
  const admin = await core.execute({ action: 'bootstrap', username: 'fixture-admin', displayName: 'Fixture', password }, { ownerBootstrap: true, audience: 'owner' });
  const created = await core.execute({ action: 'admin.createUser', username: 'member1', displayName: 'Member', password,
    access: { sharedDirectories: [{ path: f.shared, mode: 'read-write' }] } }, { token: admin.token, csrf: admin.csrf, audience: 'owner' });
  const memberId = created.user.id;
  const capabilities = new MemberCapabilities({ core, hostCapability: homeCapability,
    ownership: { privateRoots: () => [], isMemberCwd: () => false }, ctx: {}, origins: { plugin: () => undefined }, protectedRoots: [], readonlyRoots: [] });
  // The granted directory is a member project.
  assert.deepEqual(capabilities.grantedDirectories(memberId), [{ path: f.shared, mode: 'read-write' }]);
  // A skill resource directory is an input of the skill, not a member project.
  const registry = { revision: 1 };
  capabilities.skillResources.set(registry, new Map([[memberId, { revision: 1, paths: new Map([['demo-skill', skillDir]]) }]]));
  assert.equal(capabilities.grantedDirectories(memberId).some(row => row.path === skillDir), false,
    'a skill resource directory is never published as a member workspace');
  assert.equal(capabilities.directories(memberId).some(row => row.path === skillDir), true,
    'the execution boundary still resolves the skill resource');
});

test('the access policy lets a member start a session in their own workspace only', () => {
  const policy = memberAccessPolicy({ sessionIdsOf: () => [], ownerOf: () => undefined }, () => true, () => [], () => ['ws_own', 'ws_shared']);
  const bindings = policy.bindings({ kind: 'lan-member', userId: 'usr_' + 'a'.repeat(32) });
  const workspace = bindings.find(row => row.resource?.kind === 'workspace');
  assert.ok(workspace, 'the member policy binds the workspace resource');
  assert.deepEqual(workspace.role.actions, ['session/create', 'workspace/insertBefore']);
  assert.deepEqual(workspace.condition({ resource: { kind: 'workspace', id: 'ws_own' } }), { kind: 'allow' });
  assert.deepEqual(workspace.condition({ resource: { kind: 'workspace', id: 'ws_shared' } }), { kind: 'allow' });
  assert.deepEqual(workspace.condition({ resource: { kind: 'workspace', id: 'ws_foreign' } }), { kind: 'deny', reason: 'member-resource-not-owned' });
});

test('a member without any workspace gets no workspace binding', () => {
  const policy = memberAccessPolicy({ sessionIdsOf: () => [], ownerOf: () => undefined }, () => true, () => [], () => []);
  const bindings = policy.bindings({ kind: 'lan-member', userId: 'usr_' + 'a'.repeat(32) });
  assert.equal(bindings.some(row => row.resource?.kind === 'workspace'), false);
});
