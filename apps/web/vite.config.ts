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
      '/api': {
        target: process.env['VITE_API_URL'] ?? 'http://localhost:3003',
        changeOrigin: true,
      },
    },
  },
});
