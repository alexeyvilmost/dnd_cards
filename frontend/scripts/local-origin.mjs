// Opt-in development routing: OAuth cookies and sessionStorage must use the
// same loopback hostname from the first document request through the callback.
export function localOriginRedirect(value) {
  if (!value) return (_request, _response, next) => next();
  const canonical = new URL(value);
  if (canonical.protocol !== 'http:' || !['localhost','127.0.0.1','[::1]'].includes(canonical.hostname)
    || canonical.username || canonical.password || canonical.search || canonical.hash || canonical.pathname !== '/') {
    throw new Error('DEV_CANONICAL_ORIGIN must be a plain loopback HTTP origin');
  }
  return (request,response,next) => {
    const document = ['GET','HEAD'].includes(request.method ?? '') && String(request.headers.accept ?? '').includes('text/html');
    const path = request.url ?? '/';
    if (!document || request.headers.host === canonical.host || !path.startsWith('/') || path.startsWith('//')
      || /^\/(?:api|campaigns-api)(?:\/|\?|$)/.test(path)) { next(); return; }
    response.statusCode = 307;
    response.setHeader('Location', canonical.origin + path);
    response.setHeader('Cache-Control','no-store');
    response.end();
  };
}
