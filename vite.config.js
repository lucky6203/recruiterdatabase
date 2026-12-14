import path from 'node:path';
import { createRequire } from 'node:module';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const require = createRequire(import.meta.url);
const {
  APPS_SCRIPT_URL_REGEX,
  handleDataRequest,
  handleSubmitRequest,
  loadEnvFile,
  sendJson
} = require('./lib/proxy.js');

/**
 * Serves /api/* endpoints directly inside Vite dev mode so `npm run dev`
 * works standalone without requiring a separate `npm start` process.
 */
function localApiPlugin() {
  return {
    name: 'local-api-proxy',
    configureServer(server) {
      loadEnvFile(path.resolve(process.cwd(), '.env'));

      server.middlewares.use(async (req, res, next) => {
        const reqUrl = new URL(req.url || '/', 'http://localhost');
        const pathname = reqUrl.pathname;

        if (!pathname.startsWith('/api/')) {
          next();
          return;
        }

        try {
          if (req.method === 'GET' && pathname === '/api/health') {
            const configured = APPS_SCRIPT_URL_REGEX.test(
              (process.env.APPS_SCRIPT_URL || '').trim()
            );
            sendJson(res, 200, { status: 'ok', configured });
            return;
          }

          if (req.method === 'GET' && pathname === '/api/data') {
            await handleDataRequest(req, res);
            return;
          }

          if (req.method === 'POST' && pathname === '/api/submit') {
            await handleSubmitRequest(req, res);
            return;
          }

          sendJson(res, 404, { result: 'error', error: 'Not found' });
        } catch (_err) {
          sendJson(res, 500, { result: 'error', error: 'Internal server error.' });
        }
      });
    }
  };
}

export default defineConfig({
  plugins: [react(), localApiPlugin()],
  server: {
    port: 5173
  },
  build: {
    outDir: 'dist',
    sourcemap: false
  }
});
