// Pre-mount browser instrumentation injected ahead of every app script. Console/page errors are
// accumulated from the very first task, and transport-side `fetch` calls are relayed to the
// qualification shell that already owns the fake JAS host (`AISProxy`) channels.

export const PAGE_INSTRUMENTATION = String.raw`<script>(function () {
  var errors = { consoleErrors: 0, pageErrors: 0, entries: [] };
  window.__RONDO_QUALIFY_ERRORS__ = errors;
  window.__RONDO_QUALIFY_LISTENERS_INSTALLED__ = true;
  var originalError = console.error.bind(console);
  console.error = function () {
    errors.consoleErrors += 1;
    errors.entries.push('console: ' + Array.prototype.map.call(arguments, String).join(' '));
    originalError.apply(console, arguments);
  };
  window.addEventListener('error', function (event) {
    errors.pageErrors += 1;
    errors.entries.push('error: ' + (event.message || 'unknown error'));
  }, true);
  window.addEventListener('unhandledrejection', function (event) {
    errors.pageErrors += 1;
    errors.entries.push('rejection: ' + String(event.reason));
  });
  if (typeof window.fetch === 'function') {
    var originalFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      try {
        var raw = typeof input === 'string' ? input : (input && input.url) ? input.url : String(input);
        var target = raw;
        try {
          target = new URL(raw, document.baseURI).pathname;
        } catch (_) {}
        var parent = window.parent;
        if (parent && parent !== window && typeof parent.__RONDO_QUALIFY_RECORD_TRANSPORT__ === 'function') {
          parent.__RONDO_QUALIFY_RECORD_TRANSPORT__({ channel: 'fetch', target: target });
        }
      } catch (_) {}
      return originalFetch(input, init);
    };
  }
})();</script>`

export function injectPageInstrumentation(html: string): string {
  const head = /<head[^>]*>/i.exec(html)
  if (head !== null) {
    const at = head.index + head[0].length
    return `${html.slice(0, at)}${PAGE_INSTRUMENTATION}${html.slice(at)}`
  }
  const script = /<script\b/i.exec(html)
  if (script !== null) {
    return `${html.slice(0, script.index)}${PAGE_INSTRUMENTATION}${html.slice(script.index)}`
  }
  return `${PAGE_INSTRUMENTATION}${html}`
}
