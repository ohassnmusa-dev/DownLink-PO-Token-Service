
import http from 'node:http';
import { spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT || 10000);
const API_KEY = (process.env.API_KEY || '').trim();
const INTERNAL_PORT = 4416;
const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROVIDER_ENTRY = process.env.BGUTIL_SERVER_ENTRY || path.join(APP_DIR, 'bgutil-ytdlp-pot-provider', 'server', 'build', 'main.js');
const INTERNAL_URL = `http://127.0.0.1:${INTERNAL_PORT}`;
const MAX_REQUESTS_PER_MINUTE = 20;
const MAX_BODY_BYTES = 1024;
const activeRequestTimes = [];
let activeTokenCalls = 0;
let shuttingDown = false;

if (API_KEY.length < 32) {
  console.error('API_KEY must be set in the Render environment and be at least 32 characters.');
  process.exit(1);
}

// The upstream process binds to localhost by default. It is never exposed publicly.
const provider = spawn(
  process.execPath,
  [PROVIDER_ENTRY, '--port', String(INTERNAL_PORT)],
  { stdio: 'inherit' },
);
provider.on('error', (error) => {
  console.error('Could not start the local bgutil provider:', error.message);
  process.exit(1);
});
provider.on('exit', (code) => {
  if (shuttingDown) return;
  console.error(`The local bgutil provider exited (${code}).`);
  process.exit(code || 1);
});

function sendJson(response, status, value) {
  const data = JSON.stringify(value);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(data);
}

function secureEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error('BODY_TOO_LARGE');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const server = http.createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/health') {
    try {
      const health = await fetch(`${INTERNAL_URL}/ping`, { signal: AbortSignal.timeout(4000) });
      if (!health.ok) return sendJson(response, 503, { status: 'starting' });
      const details = await health.json();
      return sendJson(response, 200, {
        status: 'ok',
        provider: 'bgutil-ytdlp-pot-provider',
        version: details.version || '2.0.2',
      });
    } catch {
      return sendJson(response, 503, { status: 'starting' });
    }
  }

  if (request.method !== 'POST' || request.url !== '/api/get_pot') {
    return sendJson(response, 404, { error: 'Not found' });
  }

  // Browser-originated requests are unnecessary for the Android client and are rejected.
  if (request.headers.origin || String(request.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site') {
    return sendJson(response, 403, { error: 'Browser requests are not allowed' });
  }

  if (!String(request.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
    return sendJson(response, 415, { error: 'Content-Type must be application/json' });
  }

  const auth = String(request.headers.authorization || '').trim();
  const bearerMatch = auth.match(/^Bearer\s+(.+)$/i);
  const suppliedKey = bearerMatch ? bearerMatch[1].trim() : '';
  if (!secureEqual(suppliedKey, API_KEY)) {
    return sendJson(response, 401, { error: 'Invalid API key' });
  }

  const now = Date.now();
  while (activeRequestTimes.length && activeRequestTimes[0] <= now - 60_000) activeRequestTimes.shift();
  if (activeRequestTimes.length >= MAX_REQUESTS_PER_MINUTE) {
    return sendJson(response, 429, { error: 'Rate limit exceeded; retry shortly' });
  }
  if (activeTokenCalls >= 2) {
    return sendJson(response, 429, { error: 'Provider is busy; retry shortly' });
  }

  let body;
  try {
    body = await readJson(request);
  } catch (error) {
    const tooLarge = error?.message === 'BODY_TOO_LARGE';
    return sendJson(response, tooLarge ? 413 : 400, { error: tooLarge ? 'Request body too large' : 'Invalid JSON' });
  }

  const videoId = typeof body?.video_id === 'string' ? body.video_id : '';
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    return sendJson(response, 400, { error: 'A valid YouTube video_id is required' });
  }

  activeRequestTimes.push(now);
  activeTokenCalls += 1;
  try {
    // Only video ID is accepted from callers. No client-supplied proxy, URL, or arbitrary binding is forwarded.
    const upstream = await fetch(`${INTERNAL_URL}/get_pot`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ content_binding: videoId }),
      signal: AbortSignal.timeout(65_000),
    });
    const text = await upstream.text();
    let payload;
    try { payload = JSON.parse(text); } catch { payload = { error: 'Invalid provider response' }; }
    return sendJson(response, upstream.status, payload);
  } catch (error) {
    console.error('PO token request failed:', error?.message || 'unknown error');
    return sendJson(response, 502, { error: 'The token provider is temporarily unavailable' });
  } finally {
    activeTokenCalls -= 1;
  }
});

async function waitForProvider() {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (provider.exitCode !== null) throw new Error(`The local bgutil provider exited (${provider.exitCode}).`);
    try {
      const response = await fetch(`${INTERNAL_URL}/ping`, { signal: AbortSignal.timeout(2500) });
      if (response.ok) return;
    } catch { /* The provider is still starting. */ }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error('Timed out waiting for the local bgutil provider to start.');
}

try {
  await waitForProvider();
} catch (error) {
  console.error(error?.message || 'Provider startup failed.');
  provider.kill('SIGTERM');
  process.exit(1);
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`DownLink PO-token gateway listening on port ${PORT}`);
});

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  provider.kill('SIGTERM');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
