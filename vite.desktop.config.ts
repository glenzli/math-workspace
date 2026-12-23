import * as path from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
    resolve: { alias: [{ find: '@math-workspace/core', replacement: path.resolve(__dirname, 'packages/core/src/formal-core.ts') }] },
    build: {
        outDir: path.resolve(__dirname, 'dist/desktop-runtime'), emptyOutDir: true,
        target: 'es2022', minify: false, sourcemap: false,
        lib: {
            entry: { 'reader-service': 'src/desktop/reader-service.ts' },
            formats: ['cjs'], fileName: (_format, name) => name + '.js'
        },
        rollupOptions: { external: [/^node:/] }
    }
});
