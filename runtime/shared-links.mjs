import { lstat, mkdir, readdir, readlink, realpath, rm, symlink } from 'node:fs/promises';
import { posix } from 'node:path';
import { SHARED_LINK_PREFIX } from '../carrier/access.mjs';

/** Links that expose an administrator-granted shared directory inside a
 * member home.
 *
 * A member never sees the Host workspace registry, and a shared directory
 * lives outside the member's own account root. The member home is the only
 * place a member session may run, so an authorized shared directory is
 * published as a symbolic link inside that home: the member opens it like any
 * other project, and the link resolves to the real server directory.
 *
 * The link is a projection, not a copy. It never widens access: the seatbelt
 * or landlock profile still grants exactly the directories the administrator
 * authorized, and the mode of each link mirrors the grant it represents. */

const LINK_PREFIX = SHARED_LINK_PREFIX;

/* The link name is a plain segment: it must pass the project-segment rule so
 * the member can open it like any other project, and it must not collide with
 * the platform home directories that are never projects. */

/** A stable, collision-free link name for one shared directory. */
export function sharedLinkName(path) {
  const base = posix.basename(path).replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[.-]+/, '') || 'shared';
  return LINK_PREFIX + base;
}

/** The project id a shared link carries inside the member home. The link name
 * is already a plain segment, so the project id is the same string. */
export function sharedProjectId(path) {
  return sharedLinkName(path);
}

/** The link path for a shared directory inside one member home. */
export function sharedLinkPath(home, sharedPath) {
  return posix.join(home, sharedLinkName(sharedPath));
}

/** Read the target of a link, or null when it is not a link. */
export async function readLinkTarget(path) {
  try {
    const info = await lstat(path);
    if (!info.isSymbolicLink()) return null;
    return await readlink(path);
  } catch { return null; }
}

/** Create or refresh one shared-directory link.
 *
 * The link always points at the directory the administrator granted, so a
 * renamed or re-created source is picked up on the next sync. A link whose
 * target no longer exists is removed instead: a dangling link would open as
 * an empty project and hide the fact that the grant is gone.
 *
 * @returns 'created', 'refreshed', 'removed' or 'unchanged'. */
export async function syncSharedLink({ home, path }) {
  const link = sharedLinkPath(home, path);
  const target = await readLinkTarget(link);
  if (target !== null && target !== path) {
    // The link was repointed by something else: replace it with the granted path.
    await rm(link, { force: true });
  }
  let exists = false;
  try {
    const info = await lstat(path);
    exists = info.isDirectory();
  } catch { exists = false; }
  if (!exists) {
    if (target === null) return 'unchanged';
    await rm(link, { force: true });
    return 'removed';
  }
  if (target === path) return 'unchanged';
  await symlink(path, link, 'dir');
  return target === null ? 'created' : 'refreshed';
}

/** Remove every shared-directory link from a member home.
 *
 * Called when the administrator revokes the grant, so the member no longer
 * sees a project that points at a directory they may not read. */
export async function removeSharedLinks(home, { keep = [] } = {}) {
  const retained = new Set(keep);
  let names;
  try { names = await readdir(home, { withFileTypes: true }); } catch { return []; }
  const removed = [];
  for (const entry of names) {
    if (!entry.isSymbolicLink() || !entry.name.startsWith(LINK_PREFIX)) continue;
    const link = posix.join(home, entry.name);
    if (retained.has(link)) continue;
    await rm(link, { force: true });
    removed.push(link);
  }
  return removed;
}

/** The shared-directory links currently present in a member home. */
export async function listSharedLinks(home) {
  let names;
  try { names = await readdir(home, { withFileTypes: true }); } catch { return []; }
  const rows = [];
  for (const entry of names) {
    if (!entry.isSymbolicLink() || !entry.name.startsWith(LINK_PREFIX)) continue;
    const link = posix.join(home, entry.name);
    const target = await readLinkTarget(link);
    if (target === null) continue;
    rows.push({ link, name: entry.name, target });
  }
  return rows;
}

/** The real directory a shared link resolves to, or null when it does not
 * resolve to an existing directory. */
export async function resolveSharedLink(link) {
  try {
    const resolved = await realpath(link);
    const info = await lstat(resolved);
    return info.isDirectory() ? resolved : null;
  } catch { return null; }
}

export { LINK_PREFIX };
