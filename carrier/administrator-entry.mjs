/** The public root leads every service account to the same login/session.
 * Native owner access retains its own authentication and never implies a
 * service administrator role. No credential or query string is forwarded.
 *
 * DSH 0.3 owns the exact "/" route and admits webserver routes through the
 * `webserver/authorize` bail event before the anonymous policy applies. Member
 * hosts therefore answer in the request waterfall before native root handling,
 * and the member `/lan` routes are admitted for those hosts only; the carrier
 * enforces its own host, origin, cookie and CSRF checks on every request.
 */
export function mountAdministratorEntry(webServer, auth, ctx) {
  if (typeof ctx?.on !== 'function') throw new TypeError('Administrator entry requires a host event context');
  const disposeAuthorize = ctx.on('webserver/authorize', (request, policy) => {
    if (policy !== 'anonymous') return undefined;
    try {
      const url = request.url instanceof URL ? request.url : new URL(typeof request.url === 'string' ? request.url : request.url?.href ?? '/', 'http://dsh.invalid');
      if (url.pathname !== '/lan' && !url.pathname.startsWith('/lan/')) return undefined;
      const headers = request.headers;
      const host = typeof headers?.get === 'function' ? headers.get('host') : headers?.host;
      auth.trust({ host });
    } catch { return undefined; }
    return { kind: 'allow' };
  }, { prepend: true });
  const disposeRequest = ctx.on('webserver/request', async (req, res, next) => {
    let pathname;
    try { pathname = new URL(req.url ?? '/', 'http://dsh.invalid').pathname; }
    catch { return next(); }
    if (pathname !== '/') return next();
    try { auth.trust({ host: req.headers.host }); }
    catch { return next(); }
    try {
      if (!['GET', 'HEAD'].includes(req.method)) {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store, private', allow: 'GET, HEAD' });
        res.end('GET or HEAD required');
        return;
      }
      res.writeHead(302, { location: '/lan/', 'cache-control': 'no-store, private', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' });
      res.end();
    } catch {
      if (!res.headersSent) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store, private' });
        res.end('Untrusted management entry');
      } else res.destroy();
    }
  }, { prepend: true });
  return () => { try { disposeRequest?.(); } finally { disposeAuthorize?.(); } };
}
