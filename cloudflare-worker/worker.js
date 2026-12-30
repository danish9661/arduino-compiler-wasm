// Cloudflare Worker CORS + streaming proxy for GitHub Release assets.
//
// Free tier: 100,000 requests/day, no credit card required.
// Streams upstream bytes straight through with zero in-memory buffering, so it
// handles full GitHub Release assets (up to 2 GB each) with proper CORS and
// MIME headers for browser WebAssembly toolchains (Clang, GCC, cores, libraries).
//
// Supported URL patterns:
//   1. /<tag>/<file>                    -> danish9661/arduino-compiler-wasm release <tag>
//   2. /latest/<file>                   -> danish9661/arduino-compiler-wasm latest release
//   3. /gh/<owner>/<repo>/<tag>/<file>  -> allowlisted repo release <tag>

const DEFAULT_REPO = 'danish9661/arduino-compiler-wasm';
const ALLOWED_REPOS = new Set([
  'danish9661/arduino-compiler-wasm',
  'repath-sim/avr-toolchain-wasm',
]);

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, If-None-Match, If-Modified-Since',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, ETag',
  'Access-Control-Max-Age': '86400',
};

const MIME_BY_EXT = {
  '.wasm': 'application/wasm',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
  '.tgz': 'application/gzip',
  '.zip': 'application/zip',
};

function guessContentType(file) {
  const lower = file.toLowerCase();
  for (const [ext, mime] of Object.entries(MIME_BY_EXT)) {
    if (lower.endsWith(ext)) return mime;
  }
  return null;
}

function resolveUpstream(pathname) {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length === 0) return { index: true };

  // /gh/<owner>/<repo>/<tag>/<file...>
  if (parts[0] === 'gh') {
    if (parts.length < 5) return { error: 'Usage: /gh/<owner>/<repo>/<tag>/<file>', status: 400 };
    const slug = `${parts[1]}/${parts[2]}`;
    if (!ALLOWED_REPOS.has(slug)) {
      return { error: `Repository not allowed: ${slug}`, status: 403 };
    }
    const tag = parts[3];
    const file = parts.slice(4).join('/');
    if (tag === 'latest') {
      return {
        url: `https://github.com/${slug}/releases/latest/download/${file}`,
        file,
        immutable: false,
      };
    }
    return {
      url: `https://github.com/${slug}/releases/download/${encodeURIComponent(tag)}/${file}`,
      file,
      immutable: true,
    };
  }

  // /latest/<file...>
  if (parts[0] === 'latest') {
    if (parts.length < 2) return { error: 'Usage: /latest/<file>', status: 400 };
    const file = parts.slice(1).join('/');
    return {
      url: `https://github.com/${DEFAULT_REPO}/releases/latest/download/${file}`,
      file,
      immutable: false,
    };
  }

  // /<tag>/<file...> (shorthand for DEFAULT_REPO)
  if (parts.length < 2) return { error: 'Usage: /<tag>/<file> or /latest/<file> or /gh/<owner>/<repo>/<tag>/<file>', status: 400 };
  const tag = parts[0];
  const file = parts.slice(1).join('/');
  return {
    url: `https://github.com/${DEFAULT_REPO}/releases/download/${encodeURIComponent(tag)}/${file}`,
    file,
    immutable: true,
  };
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const resolved = resolveUpstream(url.pathname);

    if (resolved.index) {
      return new Response(JSON.stringify({
        service: 'arduino-compiler-wasm release proxy',
        defaultRepo: DEFAULT_REPO,
        allowedRepos: [...ALLOWED_REPOS],
        routes: {
          defaultTag: '/<tag>/<file>',
          defaultLatest: '/latest/<file>',
          allowlistedRepo: '/gh/<owner>/<repo>/<tag>/<file>',
        },
        examples: [
          '/v0.1.0/SHA256SUMS.txt',
          '/v0.1.0/arduino-compiler-wasm-v0.1.0-clang-avr.zip',
          '/gh/repath-sim/avr-toolchain-wasm/v1.1.0/avr-toolchain-wasm-1.1.0.tar.gz',
        ],
      }, null, 2), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS },
      });
    }

    if (resolved.error) {
      return new Response(resolved.error, { status: resolved.status, headers: CORS_HEADERS });
    }

    const forwardHeaders = {};
    for (const h of ['Range', 'If-None-Match', 'If-Modified-Since']) {
      const v = request.headers.get(h);
      if (v) forwardHeaders[h] = v;
    }

    const upstream = await fetch(resolved.url, {
      method: request.method,
      headers: forwardHeaders,
      redirect: 'follow',
      cf: {
        cacheEverything: true,
        cacheTtl: resolved.immutable ? 31536000 : 300,
      },
    });

    const headers = new Headers(upstream.headers);
    for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);

    const mime = guessContentType(resolved.file);
    if (mime) headers.set('Content-Type', mime);

    if (upstream.ok) {
      headers.set(
        'Cache-Control',
        resolved.immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
      );
    }

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers,
    });
  },
};
