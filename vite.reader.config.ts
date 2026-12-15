import * as path from 'node:path';
import { readFileSync } from 'node:fs';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { build, defineConfig, transformWithEsbuild } from 'vite';
import { copyPublicationPdfRuntime } from './src/publication/pdf-runtime';
import { finalizeFormulaRuntime } from './src/reader/formula-runtime';

function formulaRuntimePlugin() {
    let output = '';
    return {
        name: 'optional-formula-runtime',
        apply: 'build' as const,
        configResolved(config: any) { output = path.resolve(config.root, config.build.outDir); },
        async closeBundle() {
            await build({ configFile: false, root: __dirname,
                resolve: { alias: [{ find: /^#default-font\/svg\/default\.js$/, replacement: path.resolve(__dirname, 'src/reader/web/reader-formula-tex-font.ts') }] },
                build: { outDir: path.join(output, 'mathjax'), emptyOutDir: true, target: 'es2022', sourcemap: false, minify: true,
                    lib: { entry: path.resolve(__dirname, 'src/reader/web/reader-formula-reflow-runtime.ts'), formats: ['es'], fileName: () => 'mathjax-tex-svg.mjs' },
                    rollupOptions: { output: { inlineDynamicImports: true } } }
            });
            await finalizeFormulaRuntime(output, path.resolve(__dirname, 'node_modules'), path.resolve(__dirname, 'media/licenses/mathjax-tex-font-OFL.txt'));
        }
    };
}

function publicationPdfRuntimePlugin() {
    let output = '';
    return {
        name: 'publication-pdf-runtime',
        apply: 'build' as const,
        configResolved(config: any) { output = path.resolve(config.root, config.build.outDir); },
        async closeBundle() { await copyPublicationPdfRuntime(path.resolve(__dirname, 'node_modules/pdfjs-dist'), output); }
    };
}

function mermaidFramePlugin() {
    let output = '';
    return {
        name: 'reader-mermaid-frame',
        apply: 'build' as const,
        configResolved(config: any) { output = path.resolve(config.root, config.build.outDir, 'mermaid'); },
        async closeBundle() {
            const packageRoot = path.join(__dirname, 'node_modules', 'mermaid');
            const renderer = readFileSync(path.join(packageRoot, 'dist', 'mermaid.min.js'), 'utf8');
            const bridgePath = path.join(__dirname, 'src', 'reader', 'web', 'reader-mermaid-frame.ts');
            const { code } = await transformWithEsbuild(readFileSync(bridgePath, 'utf8'), bridgePath, { target: 'es2022' });
            const script = `${renderer}\n${code}`.replace(/<\/script/gi, '<\\/script');
            const html = `<!doctype html>\n<html><head><meta charset="utf-8"><title>Mermaid renderer</title></head>\n<body><script>${script}</script></body></html>\n`;
            await mkdir(output, { recursive: true });
            await Promise.all([
                writeFile(path.join(output, 'frame.html.gz'), gzipSync(html)),
                ...['LICENSE', 'THIRD_PARTY_NOTICES'].map(name => copyFile(path.join(packageRoot, name), path.join(output, name)))
            ]);
        }
    };
}

function manuscriptRelationsPanelPlugin() {
    let output = '';
    return {
        name: 'manuscript-relations-panel',
        apply: 'build' as const,
        configResolved(config: any) { output = path.resolve(config.root, config.build.outDir); },
        async closeBundle() {
            await build({ configFile: false, root: __dirname, logLevel: 'warn',
                build: {
                    outDir: path.join(output, 'manuscript-relations'), emptyOutDir: true, target: 'es2022', sourcemap: false,
                    lib: { entry: path.resolve(__dirname, 'src/reader/web/manuscript-relations-panel.ts'), formats: ['es'], fileName: () => 'panel.mjs' },
                    rollupOptions: { output: { inlineDynamicImports: true } }
                }
            });
        }
    };
}

export default defineConfig({
    root: path.resolve(__dirname, 'src/reader/web'),
    base: './',
    // The native panel embeds this bundle. Keep unique license notices in one place.
    esbuild: { legalComments: 'eof' },
    plugins: [publicationPdfRuntimePlugin(), formulaRuntimePlugin(), manuscriptRelationsPanelPlugin(), mermaidFramePlugin()],
    build: {
        outDir: path.resolve(__dirname, 'out/reader'),
        emptyOutDir: true,
        target: 'es2022',
        sourcemap: false,
        minify: true,
        rollupOptions: {
            output: {
                banner: `/*! markdown-it-footnote\n${readFileSync(path.join(__dirname, 'node_modules/markdown-it-footnote/LICENSE'), 'utf8').trim()}\n*/`
            }
        }
    }
});
