const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {
  APPS_SCRIPT_URL_REGEX,
  RATE_LIMIT_MAX_REQUESTS,
  RATE_LIMIT_WINDOW_MS,
  applySecurityHeaders,
  handleDataRequest,
  handleSubmitRequest,
  loadEnvFile,
  sendJson
} = require('./lib/proxy');

loadEnvFile(path.join(__dirname, '.env'));

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function createRequestHandler(options = {}) {
  const distDir = path.resolve(options.distDir || path.join(__dirname, 'dist'));
  const distIndexPath = path.join(distDir, 'index.html');
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const getAppsScriptUrl = () => (options.appsScriptUrl !== undefined ? options.appsScriptUrl : process.env.APPS_SCRIPT_URL || '').trim();
  const getApiSecret = () => (options.apiSecret !== undefined ? options.apiSecret : process.env.API_SECRET || '').trim();
  const rateLimitMax = options.rateLimitMax || RATE_LIMIT_MAX_REQUESTS;
  const rateBuckets = new Map();

  function serveSafeDistFile(pathname, res) {
    let decodedPath;
    try {
      decodedPath = decodeURIComponent(pathname);
    } catch (_err) {
      return false;
    }
    const relativePath = decodedPath.replace(/^\/+/, '');
    if (!relativePath || relativePath.includes('\0')) {
      return false;
    }
    const resolved = path.resolve(distDir, relativePath);
    if (!resolved.startsWith(distDir + path.sep)) {
      return false;
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      return false;
    }
    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    applySecurityHeaders(res, ext === '.html' ? 'react-html' : 'asset');
    res.statusCode = 200;
    res.setHeader('Content-Type', contentType);
    res.end(fs.readFileSync(resolved));
    return true;
  }

  function isRateLimited(ip) {
    const now = Date.now();
    const bucket = rateBuckets.get(ip);
    if (!bucket || now - bucket.windowStart > RATE_LIMIT_WINDOW_MS) {
      rateBuckets.set(ip, { windowStart: now, count: 1 });
      return false;
    }
    bucket.count += 1;
    return bucket.count > rateLimitMax;
  }

  return async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://localhost');
      const pathname = reqUrl.pathname;

      if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        if (fs.existsSync(distIndexPath)) {
          applySecurityHeaders(res, 'react-html');
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(fs.readFileSync(distIndexPath, 'utf8'));
          return;
        }
        sendJson(res, 404, { result: 'error', error: 'Build not found. Run npm run build.' });
        return;
      }

      if (req.method === 'GET' && !pathname.startsWith('/api/')) {
        if (serveSafeDistFile(pathname, res)) {
          return;
        }
      }

      if (req.method === 'GET' && pathname === '/api/health') {
        const configured = APPS_SCRIPT_URL_REGEX.test(getAppsScriptUrl());
        sendJson(res, 200, { status: 'ok', configured });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/data') {
        const clientIp = req.socket.remoteAddress || 'unknown';
        if (isRateLimited(clientIp)) {
          sendJson(res, 429, { result: 'error', error: 'Too many requests. Please wait a minute.' });
          return;
        }
        await handleDataRequest(req, res, {
          appsScriptUrl: getAppsScriptUrl(),
          apiSecret: getApiSecret(),
          fetchImpl
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/submit') {
        const clientIp = req.socket.remoteAddress || 'unknown';
        if (isRateLimited(clientIp)) {
          sendJson(res, 429, { result: 'error', error: 'Too many requests. Please wait a minute.' });
          return;
        }
        await handleSubmitRequest(req, res, {
          appsScriptUrl: getAppsScriptUrl(),
          apiSecret: getApiSecret(),
          fetchImpl
        });
        return;
      }

      sendJson(res, 404, { result: 'error', error: 'Not found' });
    } catch (_err) {
      sendJson(res, 500, { result: 'error', error: 'Internal server error.' });
    }
  };
}

function createAppServer(options = {}) {
  return http.createServer(createRequestHandler(options));
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const server = createAppServer();
  server.listen(port, () => {
    console.log(`Secure form server running at http://localhost:${port}`);
  });
}

module.exports = { createAppServer, createRequestHandler };
