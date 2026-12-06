import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function healthPlugin(): Plugin {
  const attach = (middlewares: {
    use: (
      path: string,
      handler: (
        req: unknown,
        res: { setHeader: (k: string, v: string) => void; end: (b: string) => void },
      ) => void,
    ) => void;
  }) => {
    middlewares.use('/health', (_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status: 'ok', service: 'web' }));
    });
    middlewares.use('/ready', (_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status: 'ready', service: 'web' }));
    });
  };

  return {
    name: 'parikshahub-health',
    configureServer(server) {
      attach(server.middlewares);
    },
    configurePreviewServer(server) {
      attach(server.middlewares);
    },
  };
}

export default defineConfig({
  plugins: [react(), healthPlugin()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'react-vendor': ['react', 'react-dom', 'react-router-dom'],
          'query-vendor': ['@tanstack/react-query', '@tanstack/react-virtual'],
        },
      },
    },
  },
  server: {
    port: 5173,
    host: '0.0.0.0',
    proxy: {
      '/svc/payments': {
        target: process.env['VITE_PROXY_PAYMENTS'] ?? 'http://localhost:3001',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/svc\/payments/, ''),
      },
      '/svc/allocation': {
        target: process.env['VITE_PROXY_ALLOCATION'] ?? 'http://localhost:3002',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/svc\/allocation/, ''),
      },
      '/svc/scoring': {
        target: process.env['VITE_PROXY_SCORING'] ?? 'http://localhost:3003',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/svc\/scoring/, ''),
      },
      '/api': {
        target: process.env['VITE_PROXY_SCORING'] ?? 'http://localhost:3003',
        changeOrigin: true,
      },
    },
  },
});
