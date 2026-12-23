/** Member-side client module filtering.
 *
 * A member page runs inside the multi-user service. The official DSH modules
 * and this service's own modules are part of that page; every other client
 * module belongs to a third-party plugin installed on the Host. Its side-bar
 * entry would offer a member features the account was never granted, so the
 * member document leaves those modules out.
 *
 * The Host keeps running those plugins for the owner: only the member page
 * changes.
 */

/** The client modules a member page keeps. */
export const MEMBER_CLIENT_MODULES = Object.freeze([
  '@sunbigfly/dsh-multi-user-service',
  '@sunbigfly/dsh-multi-user-service/member-client',
]);

/** True for a client module a member page may mount. */
export function isMemberClientModule(id) {
  if (typeof id !== 'string' || id === '') return false;
  if (id.startsWith('@deepseek-ai/')) return true;
  return MEMBER_CLIENT_MODULES.includes(id);
}

/** The registration body that stands in for a module a member may not mount.
 *
 * The module keeps its identity so the Loader resolves the same entry, but it
 * registers nothing: the member page shows no entry for it.
 */
export function neutralClientRegistration(id) {
  return 'window.__ModuleLoader__.load({id:' + JSON.stringify(id) + ',factory(){return {}}});';
}

/** The module ids a bundle URL addresses.
 *
 * A bundle URL lists the files it concatenates: the query after two question
 * marks names one client.js file per module.
 */
export function clientModulesOfUrl(url) {
  if (typeof url !== 'string' || url === '') return [];
  const at = url.indexOf('??');
  if (at < 0) return [];
  return url.slice(at + 2).split('&')[0].split(',')
    .map(file => file.endsWith('/client.js') ? file.slice(0, -'/client.js'.length)
      : file.endsWith('/client.js.map') ? file.slice(0, -'/client.js.map'.length) : file)
    .filter(id => id !== '');
}

/** The module ids one bundle registers.
 *
 * The registration is matched by its own shape rather than by a quoted
 * literal, so the pattern holds no quote that would need escaping inside it.
 */
export function clientModulesOfBundle(source) {
  if (typeof source !== 'string' || source === '') return [];
  const ids = [];
  let index = 0;
  for (;;) {
    const start = source.indexOf('window.__ModuleLoader__.load({', index);
    if (start < 0) break;
    const id = readRegistrationId(source, start);
    if (id !== null) ids.push(id);
    index = start + 1;
  }
  return ids;
}

/** Read the module id of the registration that starts at the given index. */
function readRegistrationId(source, start) {
  const head = source.slice(start, start + 400);
  const at = head.indexOf('id');
  if (at < 0) return null;
  const rest = head.slice(at);
  const match = /^id\s*:\s*/.exec(rest);
  if (match === null) return null;
  const quoted = rest.slice(match[0].length);
  const quote = quoted[0];
  if (quote !== String.fromCharCode(34) && quote !== String.fromCharCode(39) && quote !== String.fromCharCode(96)) return null;
  const end = quoted.indexOf(quote, 1);
  return end < 1 ? null : quoted.slice(1, end);
}

/** Replace the modules a member may not mount inside one bundle.
 *
 * A bundle that carries only third-party modules is answered with empty
 * registrations, so none of its code runs. A bundle that mixes official and
 * third-party modules keeps the official ones and has the registration of
 * every other module removed, so neither its factory nor any code it defines
 * survives in the member browser.
 */
export function neutralClientBundle(source, allowed = isMemberClientModule) {
  if (typeof source !== 'string' || source === '') return source;
  const modules = clientModulesOfBundle(source);
  if (modules.length === 0) return source;
  if (modules.every(id => !allowed(id))) {
    return modules.map(id => neutralClientRegistration(id)).join('\n');
  }
  const pieces = [];
  let position = 0;
  for (const span of clientRegistrationSpans(source)) {
    if (allowed(span.id)) continue;
    pieces.push(source.slice(position, span.start));
    pieces.push(neutralClientRegistration(span.id));
    position = span.end;
  }
  pieces.push(source.slice(position));
  return pieces.join('');
}

/** The full span of every client registration in a bundle.
 *
 * The end of a registration is found by matching the braces of its call and
 * skipping the contents of strings, so a factory body never truncates the
 * span. The span covers the whole call, which is what has to disappear when a
 * member may not mount the module.
 */
export function clientRegistrationSpans(source) {
  if (typeof source !== 'string' || source === '') return [];
  // A combo bundle concatenates the client source of every module it lists,
  // and each registration starts the next one. The distance between two
  // registration openers is therefore exactly one registration, which is what
  // has to disappear when a member may not mount the module.
  const starts = [];
  let index = 0;
  for (;;) {
    const at = source.indexOf('window.__ModuleLoader__.load({', index);
    if (at < 0) break;
    starts.push(at);
    index = at + 1;
  }
  return starts.map((at, position) => {
    const end = position + 1 < starts.length ? starts[position + 1] : source.length;
    const id = readRegistrationId(source, at);
    return { start: at, end, id: id ?? '' };
  });
}

/** The index just past the call that opens at the given index. */
function endOfCall(source, from) {
  // The call opens with a parenthesis and its argument with a brace; both
  // have to close before the call is over.
  let index = from;
  let parens = 0;
  let braces = 0;
  while (index < source.length) {
    const character = source[index];
    if (character === '(') parens += 1;
    else if (character === ')') {
      parens -= 1;
      if (parens === 0 && braces === 0) return index + 1;
    } else if (character === '{') braces += 1;
    else if (character === '}') braces -= 1;
    else if (character === String.fromCharCode(34) || character === String.fromCharCode(39) || character === String.fromCharCode(96)) {
      index = endOfString(source, index);
    }
    index += 1;
  }
  return source.length;
}

/** The index just past the string that opens at the given index. */
function endOfString(source, from) {
  const quote = source[from];
  let index = from + 1;
  while (index < source.length) {
    if (source[index] === String.fromCharCode(92)) { index += 2; continue; }
    if (source[index] === quote) return index + 1;
    index += 1;
  }
  return source.length;
}
