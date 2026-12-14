import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { vtsIphoneBridgePlugin } from '../scripts/vtsIphoneBridgePlugin.mjs';
import { petBridgePlugin } from '../server/petBridgePlugin';
import { presenceDevPlugin } from '../server/presenceDevPlugin';
import { agentDriverPlugin } from '../server/agentDriverPlugin';

function faviconNoContentPlugin(): Plugin {
  const middleware = (
    req: { method?: string; url?: string },
    res: { statusCode: number; end: () => void },
    next: () => void
  ) => {
    if ((req.method === 'GET' || req.method === 'HEAD') && req.url?.split('?')[0] === '/favicon.ico') {
      res.statusCode = 204;
      res.end();
      return;
    }
    next();
  };
  return {
    name: 'favicon-no-content',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

export default defineConfig({
  base: './',
  worker: { format: 'es' },
  plugins: [
    react(),
    tailwindcss(),
    faviconNoContentPlugin(),
    vtsIphoneBridgePlugin(),
    petBridgePlugin(),
    presenceDevPlugin(),
    agentDriverPlugin(),
  ],
  server: {
    port: 5173,
    host: true,
  },
});
