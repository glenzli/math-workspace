import * as path from 'node:path';
import { readFileSync } from 'node:fs';
import { build, defineConfig } from 'vite';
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
    plugins: [publicationPdfRuntimePlugin(), formulaRuntimePlugin(), manuscriptRelationsPanelPlugin()],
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
