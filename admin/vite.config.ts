import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const backendOrigin = process.env.VITE_BACKEND_ORIGIN || `http://127.0.0.1:${process.env.BACKEND_PORT || 3001}`;

export default defineConfig({
    base: '/admin/',
    plugins: [
        react(),
        tailwindcss(),
        {
            name: 'admin-trailing-slash',
            configureServer(server) {
                server.middlewares.use((req, res, next) => {
                    const url = req.url ?? '';
                    const queryIndex = url.indexOf('?');
                    const pathname = queryIndex === -1 ? url : url.slice(0, queryIndex);
                    if (pathname === '/admin') {
                        const query = queryIndex === -1 ? '' : url.slice(queryIndex);
                        res.writeHead(308, { Location: `/admin/${query}` });
                        res.end();
                        return;
                    }
                    next();
                });
            },
        },
    ],
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    server: {
        strictPort: true,
        port: 5173,
        hmr: { host: 'localhost', clientPort: 5173, protocol: 'ws' },
        proxy: {
            '^/api(?:/|$)': { target: backendOrigin, changeOrigin: false },
            '^/profiles(?:/|$)': { target: backendOrigin, changeOrigin: false },
        },
    },
    build: { sourcemap: false },
    test: { environment: 'jsdom', setupFiles: ['./src/test/setup.ts'], clearMocks: true },
});
