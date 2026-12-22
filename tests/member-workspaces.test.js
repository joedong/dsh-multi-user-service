import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listMemberWorkspaces, isReservedHomeChild } from '../carrier/workspaces.mjs';

const USER = 'usr_' + 'a'.repeat(32);

async function home() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'lan-workspaces-')));
  await mkdir(join(root, USER), { mode: 0o700 });
  return join(root, USER);
}

test('a member home holds only real project directories', async t => {
  const path = await home();
  t.after(() => rm(path, { recursive: true, force: true }));
  for (const name of ['workspace', 'project-alpha', 'my.project', 'a_b']) await mkdir(join(path, name));
  const rows = await listMemberWorkspaces({ home: path, userId: USER });
  assert.deepEqual(rows.map(row => row.title).sort(), ['a_b', 'my.project', 'project-alpha', '我的工作区'].sort());
  assert.equal(rows.find(row => row.path.endsWith('/workspace')).title, '我的工作区');
});

test('toolchain home directories are never published as workspaces', async t => {
  const path = await home();
  t.after(() => rm(path, { recursive: true, force: true }));
  await mkdir(join(path, 'workspace'));
  // A macOS toolchain creates these under the sandbox HOME; a Unix one may
  // create a nested "Users/<name>" tree. Neither is a member project.
  await mkdir(join(path, 'Library', 'Caches', 'com.apple.python'), { recursive: true });
  await mkdir(join(path, 'Users', 'joe', 'Library', 'Caches'), { recursive: true });
  await mkdir(join(path, 'Applications'), { recursive: true });
  await mkdir(join(path, '.cache'), { recursive: true });
  await mkdir(join(path, 'real-project'));
  const rows = await listMemberWorkspaces({ home: path, userId: USER });
  assert.deepEqual(rows.map(row => row.title).sort(), ['real-project', '我的工作区'].sort());
  const paths = rows.map(row => row.path);
  assert.equal(paths.some(row => row.includes('/Library')), false);
  assert.equal(paths.some(row => row.includes('/Users/')), false);
});

test('the reserved home children are exactly the platform conventions', () => {
  for (const name of ['Library', 'Users', 'Applications', 'Desktop', 'Documents', 'Downloads', 'Public', 'bin', 'etc', 'var', 'tmp']) {
    assert.equal(isReservedHomeChild(name), true, name);
  }
  // A dot directory is never a project segment either.
  for (const name of ['.ssh', '.config', '.cache', '.local', '.anything']) assert.equal(isReservedHomeChild(name), true, name);
  // Real project names stay allowed.
  for (const name of ['workspace', 'project-alpha', 'LibraryNotes', 'Userscript', 'binary', 'template', 'Users2']) {
    assert.equal(isReservedHomeChild(name), false, name);
  }
});

test('a member title never resurrects a reserved directory as a workspace', async t => {
  const path = await home();
  t.after(() => rm(path, { recursive: true, force: true }));
  await mkdir(join(path, 'workspace'));
  await mkdir(join(path, 'Library'));
  await writeFile(join(path, '.lan-workspaces.json'), JSON.stringify({ Library: { title: '我的库' } }));
  const rows = await listMemberWorkspaces({ home: path, userId: USER });
  assert.deepEqual(rows.map(row => row.title), ['我的工作区']);
});
