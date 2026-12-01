import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

// The console talks to the api role same-origin under /ops/v1: through this proxy locally,
// through CloudFront path routing in AWS (FEAT-070 §5.7). Targets come from apps/operator/.env.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [react()],
    server: {
      port: Number(env.OPERATOR_PORT ?? 5174),
      strictPort: true,
      proxy: {
        '/ops/v1': { target: env.API_PROXY_TARGET ?? 'http://localhost:3000', changeOrigin: false },
      },
    },
  };
});
