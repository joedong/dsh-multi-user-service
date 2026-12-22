import { lstatSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveHostPackage } from './host-package.mjs';
import { resolveSharedDirectories } from './file-ranges.mjs';

const originalOf = value => value[Symbol.for('cordis.original')] ?? value;
const inside = (root, value) => value === root || value.startsWith(root + '/');
const failure = (code, message) => { throw Object.assign(new Error(message), { code, status: 403 }); };
const PUBLIC_RUNTIME = ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc/ld.so.cache', '/etc/ssl/certs', '/etc/ssl/openssl.cnf', '/etc/resolv.conf', '/etc/hosts', '/etc/nsswitch.conf', '/etc/gai.conf', '/dev/urandom', '/dev/random', '/dev/zero'];
const PUBLIC_ENV = /^(?:PATH|LANG|LANGUAGE|LC_[A-Z_]+|TZ|TERM|COLORTERM|SHELL|USER|LOGNAME|HOSTNAME|DSH_SESSION_ID|DSH_PTC_RUNTIME_NODE|ELECTRON_RUN_AS_NODE)$/;
const SCOPED_NATIVE_TOOLS = new Set(['bash', 'pwsh', 'fs', 'fs-search', 'working-directory', 'terminal', 'ask-user', 'subagent', 'subagent-control', 'todo', 'web', 'goal', 'jobs', 'schedule', 'workflow', 'skill'].map(name => '@deepseek-ai/dsh-tool-' + name));
SCOPED_NATIVE_TOOLS.add('@deepseek-ai/dsh-ptc-runtime-node');
// The account plugin exposes read-only status. The independent browser keeps
// its own mount/PID namespace and pipe-only debugger transport.
SCOPED_NATIVE_TOOLS.add('@sunbigfly/dsh-multi-user-service');
SCOPED_NATIVE_TOOLS.add('dsh-browser');

// Shared MCP processes and arbitrary plugin implementations can bypass the
// scoped native filesystem/subprocess services. A grant is not proof of isolation.
export const memberSourceIsolated = source => Boolean(source && !source.mcpServer && SCOPED_NATIVE_TOOLS.has(source.plugin));

/** Paths a macOS member process may read but never write: the OS runtime,
 * system configuration, and the developer toolchain Xcode resolves through
 * `/private/var/select`. These are read-only grants inside the Seatbelt
 * profile; everything else under the host home and /tmp is denied. */
const DARWIN_READONLY = ['/usr', '/bin', '/sbin', '/System', '/Library', '/private/etc', '/private/var/select', '/Applications/Xcode.app', '/opt', '/usr/local', '/dev'];

/** The per-user macOS temporary directory (`/private/var/folders/…/T`), read
 * from confstr so the Seatbelt grant names the same path the kernel resolves.
 * Only the xcrun cache files inside it are granted, never the whole directory. */
function darwinUserTemp() {
  try {
    const result = spawnSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8', timeout: 2000 });
    return result.status === 0 ? result.stdout.trim().replace(/\/+$/, '') : '';
  } catch { return ''; }
}

/** Probe macOS Seatbelt with the exact profile the launch path uses. A host
 * without `sandbox-exec`, or one whose kernel refuses the profile, fails closed. */
function probeSeatbelt(profile) {
  try {
    const result = spawnSync('/usr/bin/sandbox-exec', ['-p', profile, '--', '/usr/bin/true'], { encoding: 'utf8', timeout: 2000 });
    return result.status === 0;
  } catch { return false; }
}

/** Escape a path as an SBPL string literal, then wrap in the expression. */
const sbplString = path => `"${path.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
const subpath = path => `(subpath ${sbplString(path)})`;
const literal = path => `(literal ${sbplString(path)})`;

/** Data grants, not a second executor. Reuse the native enforcement bundled
 * with DSH; native subprocess handles, control pipes, PTYs and cancellation
 * stay intact. Neither a full-access preset nor a direct terminal launch may
 * omit the grant. On Linux the launcher is the bundled Landlock binary; on
 * macOS it is Seatbelt (`sandbox-exec`), which is the platform backend DSH's
 * own local sandbox uses. Both fail closed when no working runner is present. */
export async function createMemberBoundary({ runtimePaths = [], native, platform = process.platform } = {}) {
  let sdk = native, available = false, backend = 'dsh-native-landlock';
  const isDarwin = platform === 'darwin';
  if (isDarwin) {
    backend = 'dsh-native-seatbelt';
    available = false; // confirmed below from the generated profile
  } else {
    try {
      sdk ??= await import(pathToFileURL(resolveHostPackage('@deepseek-ai/node-addon-system/landlock-run')).href);
      available = platform === 'linux' && sdk.probe(sdk.launcherPath(), { timeoutMs: 2000 }) === 'full';
    } catch { /* Missing or incomplete native enforcement never enables execution. */ }
  }
  const prepared = new WeakMap();
  const canonical = value => realpathSync(value);
  const runtimeRoots = [...new Set([...PUBLIC_RUNTIME, process.execPath, ...runtimePaths].flatMap(value => {
    try { return [canonical(value)]; } catch { return []; }
  }))];
  const assertAvailable = () => {
    if (!available) failure('MEMBER_BOUNDARY_UNAVAILABLE', 'Member execution requires a working native directory boundary; execution is disabled on this host.');
  };
  const grantsFor = binding => {
    assertAvailable();
    const home = binding.home;
    if (typeof home !== 'string' || !home.startsWith('/') || canonical(home) !== home || !lstatSync(home).isDirectory()) failure('MEMBER_BOUNDARY_DENIED', 'A canonical private member home is required.');
    const info = lstatSync(home);
    if ((info.mode & 0o777) !== 0o700 || typeof process.getuid === 'function' && info.uid !== process.getuid()) failure('MEMBER_BOUNDARY_DENIED', 'The member home must remain private.');
    // Runtime directories must never contain member data or server secrets.
    if (runtimeRoots.some(root => inside(root, home) || inside(home, root))) failure('MEMBER_BOUNDARY_DENIED', 'Member data overlaps executable runtime files.');
    if (runtimeRoots.some(root => (binding.protectedRoots ?? []).some(secret => inside(root, secret)))) failure('MEMBER_BOUNDARY_DENIED', 'Protected server data overlaps a runtime read grant.');
    const shared = resolveSharedDirectories(binding.sharedDirectories ?? [], { protectedRoots: [home, ...(binding.protectedRoots ?? [])], readonlyRoots: runtimeRoots, strict: true });
    if (shared.some(parent => parent.mode === 'read-write' && shared.some(child => child.mode === 'read-only' && inside(parent.path, child.path)))) failure('MEMBER_BOUNDARY_DENIED', 'A read-only directory cannot be nested in a writable execution grant. Use separate shared directories.');
    const temp = join(home, '.tmp');
    try { mkdirSync(temp, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (!lstatSync(temp).isDirectory() || lstatSync(temp).isSymbolicLink() || canonical(temp) !== temp) failure('MEMBER_BOUNDARY_DENIED', 'The private temporary directory is unsafe.');
    // The sandbox HOME is the member's default project directory, not the
    // account root. A toolchain that follows the platform home conventions
    // (`~/Library`, `~/Users/<name>`) would otherwise create those directories
    // next to the member's real project folders, and the workspace projection
    // would publish them as workspaces that cannot be opened.
    const sandboxHome = join(home, 'workspace');
    try { mkdirSync(sandboxHome, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (!lstatSync(sandboxHome).isDirectory() || lstatSync(sandboxHome).isSymbolicLink() || canonical(sandboxHome) !== sandboxHome) failure('MEMBER_BOUNDARY_DENIED', 'The private sandbox home is unsafe.');
    const cli = (binding.cli?.readOnlyPaths ?? []).map(canonical);
    const managedCli = binding.cli?.bin ? canonical(dirname(binding.cli.bin)) : undefined;
    if (cli.some(root => (binding.protectedRoots ?? []).some(protectedRoot => (inside(root, protectedRoot) || inside(protectedRoot, root))
      && !(managedCli && inside(managedCli, root))))) failure('MEMBER_BOUNDARY_DENIED', 'CLI runtimes cannot expose server state or another account directory.');
    if (cli.some(root => inside(home, root) || inside(root, home))) failure('MEMBER_BOUNDARY_DENIED', 'CLI programs must remain outside writable member directories.');
    if (cli.some(root => shared.some(row => row.mode === 'read-write' && (inside(root, row.path) || inside(row.path, root))))) failure('MEMBER_BOUNDARY_DENIED', 'CLI programs must remain outside writable shared directories.');
    return { home, temp, shared, cli, sandboxHome };
  };
  /** Build the Seatbelt SBPL profile for one member launch: default-allow,
   * then deny all reads and writes outside the authorized grants. The allow
   * rules are evaluated after the deny rules, so each grant re-opens exactly
   * the member's home, its shared directories, CLI runtime paths and the
   * OS/toolchain read-only roots. Runtime files (the Node binary and the DSH
   * installation) are read-only grants: members run code through them but may
   * never modify them. */
  const seatbeltProfile = (roots, mode, extraRead = []) => {
    const readPaths = [...new Set([...runtimeRoots, ...roots.cli, ...extraRead].filter(Boolean))];
    const readGrants = readPaths.map(path => {
      try { return statSync(path).isDirectory() ? subpath(path) : literal(path); } catch { return literal(path); }
    });
    const forms = ['(version 1)', '(allow default)', '(deny file-read*)', '(allow file-read-metadata (subpath "/"))',
      `(allow file-read* ${[literal('/'), ...DARWIN_READONLY.map(subpath), ...readGrants].join(' ')})`,
      `(allow file-read* ${[subpath(roots.home), ...roots.shared.map(row => subpath(row.path))].join(' ')})`,
      '(allow file-read* (regex #"^/private/var/folders/[^/]+/[^/]+/T/xcrun_db[^/]*$"))',
      '(deny file-write*)',
      `(allow file-write* ${[literal('/dev/null'), literal('/dev/tty'), literal('/dev/ptmx'), '(regex #"^/dev/ttys[0-9]+$")'].join(' ')})`];
    if (mode !== 'read-only') {
      forms.push(`(allow file-write* ${[subpath(roots.home), ...roots.shared.filter(row => row.mode === 'read-write').map(row => subpath(row.path))].join(' ')})`);
    }
    return forms.join(' ');
  };
  // The Seatbelt profile is generated per launch, so availability is probed
  // once with a minimal profile: the kernel must accept and enforce it.
  if (isDarwin) {
    available = probeSeatbelt('(version 1) (allow default) (deny file-write*) (allow file-write* (literal "/dev/null"))');
  }
  const confine = (argv, binding, mode = 'workspace-write') => {
    const roots = grantsFor(binding);
    const minimal = values => [...new Set(values)].filter(value => !values.some(parent => parent !== value && inside(parent, value)));
    // A redundant child grant under a writable parent could be swapped for a
    // symlink between validation and launcher startup. Grant only stable roots.
    const readWrite = minimal(['/dev/null', ...(mode === 'read-only' ? [] : [roots.home, ...roots.shared.filter(row => row.mode === 'read-write').map(row => row.path)])]);
    const readOnly = minimal([...runtimeRoots, ...roots.cli, roots.home, ...roots.shared.map(row => row.path)]).filter(path => !readWrite.some(parent => inside(parent, path)));
    let wrapped;
    if (isDarwin) {
      wrapped = ['/usr/bin/sandbox-exec', '-p', seatbeltProfile(roots, mode), '--', ...argv];
    } else {
      wrapped = [sdk.launcherPath(), ...sdk.grantArgs({ readOnly, readWrite }), '--', ...argv];
    }
    prepared.set(wrapped, { userId: binding.userId, home: roots.home, shared: JSON.stringify(roots.shared), cli: JSON.stringify(roots.cli), mode });
    return { argv: wrapped, enforcement: 'full', denialSignatures: ['permission denied', 'operation not permitted'], runnerFailureRules: isDarwin ? [{ fatalSignatures: ['sandbox-exec: '] }] : [{ allowedExitCodes: [sdk.LAUNCHER_FAILURE_EXIT], fatalSignatures: ['landlock-run:'] }] };
  };
  const prepare = (spec, binding, terminal = false) => {
    const roots = grantsFor(binding);
    const cwd = canonical(spec.cwd);
    if (!inside(roots.home, cwd) && !roots.shared.some(row => inside(row.path, cwd))) failure('MEMBER_BOUNDARY_DENIED', 'Execution is outside the personal and authorized shared directories.');
    const saved = prepared.get(spec.argv);
    const reuse = saved?.userId === binding.userId && saved.home === roots.home && saved.shared === JSON.stringify(roots.shared) && saved.cli === JSON.stringify(roots.cli);
    const env = Object.fromEntries(Object.keys(process.env).filter(key => !PUBLIC_ENV.test(key)).map(key => [key, undefined]));
    for (const [key, value] of Object.entries(spec.env ?? {})) {
      if (PUBLIC_ENV.test(key) || key === 'NODE_OPTIONS' && /^--max-old-space-size=\d+$/.test(value ?? '')) env[key] = value;
    }
    Object.assign(env, { HOME: roots.sandboxHome, DSH_HOME: join(roots.home, '.dsh'), TMPDIR: roots.temp, TMP: roots.temp, TEMP: roots.temp, PWD: cwd,
      XDG_CONFIG_HOME: join(roots.sandboxHome, '.config'), XDG_CACHE_HOME: join(roots.sandboxHome, '.cache'), XDG_DATA_HOME: join(roots.sandboxHome, '.local/share'), XDG_STATE_HOME: join(roots.sandboxHome, '.local/state'),
      PATH: [binding.cli?.bin, join(roots.sandboxHome, '.local/bin'), dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(':') });
    return { ...spec, cwd, argv: reuse ? spec.argv : confine(spec.argv, binding).argv, env, ...(terminal ? { shellActivity: false } : {}) };
  };
  return { assertAvailable, confine, prepare, snapshot: () => ({ enforced: true, available, backend, sharedHostToolsBlocked: true }) };
}

/** Wrap every native instance, including Agent-preset-local providers. Calls on
 * the trusted owner path keep the exact native argv, environment and handles.
 */
export function installMemberBoundary(receiver, { boundary, bindingForPolicy, bindingForExecution, prepareBinding, preparedBinding, kind, trusted = true }) {
  const service = originalOf(receiver), restores = [];
  const methods = kind === 'sandbox' ? ['confine'] : ['spawn', 'spawnTerminal'];
  for (const name of methods) {
    const original = service[name], descriptor = Object.getOwnPropertyDescriptor(service, name);
    if (typeof original !== 'function') failure('MEMBER_BOUNDARY_UNAVAILABLE', 'The native execution boundary cannot be installed.');
    const wrapped = kind === 'sandbox' ? function(argv, policy, signal) {
      const binding = bindingForPolicy(policy);
      if (!binding) return original.call(this, argv, policy, signal);
      if (!trusted) failure('MEMBER_BOUNDARY_UNAVAILABLE', 'This sandbox provider has no verified member directory boundary.');
      signal?.throwIfAborted();
      return Promise.resolve(prepareBinding ? prepareBinding(binding) : binding).then(value => {
        signal?.throwIfAborted();
        return boundary.confine(argv, value, policy.mode);
      });
    } : function(spec) {
      const binding = bindingForExecution(spec);
      if (binding && !trusted) failure('MEMBER_BOUNDARY_UNAVAILABLE', 'This subprocess provider has no verified member directory boundary.');
      if (!binding) return original.call(this, spec);
      // DSH spawn returns its handle synchronously; only terminal allocation
      // may await preparation. Never turn native handles into Promises.
      if (name === 'spawn') return original.call(this, boundary.prepare(spec, preparedBinding ? preparedBinding(binding) : binding));
      if (!prepareBinding) return original.call(this, boundary.prepare(spec, binding, name === 'spawnTerminal'));
      return Promise.resolve(prepareBinding(binding)).then(value => original.call(this, boundary.prepare(spec, value, name === 'spawnTerminal')));
    };
    service[name] = wrapped;
    restores.push(() => { if (service[name] === wrapped) { if (descriptor) Object.defineProperty(service, name, descriptor); else delete service[name]; } });
  }
  return () => { for (const restore of restores.reverse()) restore(); };
}

export function memberHome(binding) {
  // A binding that runs inside a shared directory carries its account home
  // explicitly: the shared directory itself lives outside the member root, so
  // the home cannot be recovered from the working directory any more.
  if (typeof binding?.home === 'string' && binding.home !== '') return resolve(binding.home);
  const segment = '/' + binding.userId;
  const at = binding.cwd.indexOf(segment + '/');
  const home = at >= 0 ? binding.cwd.slice(0, at + segment.length) : binding.cwd.endsWith(segment) ? binding.cwd : undefined;
  if (!/^usr_[0-9a-f]{32}$/.test(binding.userId) || !home) failure('MEMBER_BOUNDARY_DENIED', 'Member execution has no private account home.');
  return resolve(home);
}
