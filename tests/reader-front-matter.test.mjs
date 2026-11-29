import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { readerToolbarHarness } from './reader-toolbar-menu.test.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);

export async function testReaderFrontMatter() {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-front-matter-'));
    const servers = [];
    let harness;
    try {
        await build({
            entryPoints: { server: repo + 'src/reader/server.ts', renderer: repo + 'src/reader/web/formal-renderer.ts' },
            outdir: temporary, outExtension: { '.js': '.cjs' },
            bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent',
            alias: { '@math-workspace/core': repo + 'packages/core/src/formal-core.ts' }
        });
        const { startReaderServer } = require(path.join(temporary, 'server.cjs'));
        const renderer = require(path.join(temporary, 'renderer.cjs'));
        const staticRoot = path.join(temporary, 'reader');
        await fs.mkdir(staticRoot);
        await fs.writeFile(path.join(staticRoot, 'index.html'), '<!doctype html>');
        harness = await readerToolbarHarness({ renderer, language: 'en' });
        const { app, document, find } = harness;
        app.markdown = renderer.createFormalRenderer();
        app.readingMarkdown = renderer.createReadingRenderer();
        const start = async rootPath => {
            const server = await startReaderServer({
                rootPath,
                staticRoot,
                recentProjectsPath: path.join(temporary, 'recent.json'),
                locationRegistryPath: path.join(temporary, 'instances.json')
            });
            servers.push(server);
            return async route => {
                const response = await fetch(server.url + route);
                assert.equal(response.status, 200, route);
                return response.json();
            };
        };
        const show = async (get, filePath, source) => {
            const state = await get('/api/state');
            const page = await get('/api/page?path=' + encodeURIComponent(filePath));
            assert.equal(page.content, source);
            assert.equal(page.sourceHash, createHash('sha256').update(source).digest('hex'));
            app.applyState(state);
            app.currentPath = filePath;
            app.page = page;
            app.renderArticle();
            return { state, page };
        };

        const plainTitle = 'Notebook: <em>sample</em>';
        const plain = [
            '\uFEFF---', 'title: "' + plainTitle + '"', 'lang: zh-cn', '... ', '',
            'Abstract.', '', '# Section one', '', '$$', 'x^2', '$$', '', '---', '', 'Tail.'
        ].join('\r\n');
        const ordinaryRoot = path.join(temporary, 'notes');
        await fs.mkdir(ordinaryRoot);
        const ordinaryFile = path.join(ordinaryRoot, 'paper.md');
        await fs.writeFile(ordinaryFile, plain);
        const reading = await start(ordinaryFile);
        const { state: readingState, page: readingPage } = await show(reading, 'paper.md', plain);
        assert.equal(readingState.pages[0].title, plainTitle);
        assert.equal(find('.reader-page-title-label').textContent, plainTitle);
        assert.equal(find('.reader-page-title-label').querySelector('em'), null);
        assert.equal(document.title, plainTitle + ' — Math Workspace');
        assert.equal(app.article.lang, 'zh-CN');
        assert.match(app.pageTitle.textContent, /Reading mode/);
        assert.equal(app.article.querySelector('p').textContent, 'Abstract.');
        assert.deepEqual([...app.article.querySelectorAll('h1,h2,h3')].map(heading => [heading.textContent, heading.dataset.sourceStartLine]), [['Section one', '8']]);
        assert.equal(readingPage.formulas[0].sourceStartLine, 10);
        assert.equal(readingPage.formulas[0].sourceEndLine, 12);
        assert.equal(app.article.querySelectorAll('hr').length, 1);

        for (const [source, frontMatter, bodyLanguage, heading] of [
            ['---\nAn ordinary subtitle\n---\n\n# Plain title\n', false, 'zh', 'Plain title'],
            ['---\ntitle: [unfinished\n---\n\n# After invalid YAML\n', false, 'zh', 'After invalid YAML'],
            ['---\ntitle: Unclosed\n\n# After unclosed YAML\n', false, 'zh', 'After unclosed YAML'],
            ['---\nlang: invalid_locale\nnote: |\n  # Metadata is not the title\n---\n\n# Fallback heading\n', true, 'zh', 'Fallback heading']
        ]) {
            await fs.writeFile(path.join(ordinaryRoot, 'other.md'), source);
            const { page } = await show(reading, 'other.md', source);
            assert.equal(!!page.frontMatter, frontMatter);
            assert.equal(page.page.title, heading);
            assert.equal(app.article.lang, bodyLanguage);
            assert.equal(app.article.querySelectorAll('hr').length, frontMatter ? 0 : 1);
        }

        const workspace = path.join(temporary, 'workspace'), chapter = 'book/01-chapter.md';
        const chapterId = 'h-1111111111111111', lemmaId = 'h-2222222222222222';
        const formal = [
            '---', 'title: >-', '  Selected', '  chapter', 'lang: fr-ca', '---', '',
            '# #' + chapterId + ' Source heading', '', 'Lemma #' + lemmaId + ' (Test): True.', '',
            'See @' + lemmaId + '.', '', '$$x^2$$'
        ].join('\n');
        await fs.mkdir(path.join(workspace, '.math-workspace'), { recursive: true });
        await fs.mkdir(path.join(workspace, 'book'));
        await fs.writeFile(path.join(workspace, '.math-workspace/config.json'), JSON.stringify({ language: 'en', render: { pageHeadingStyle: 'number-title' } }));
        await fs.writeFile(path.join(workspace, chapter), formal);
        const { state: formalState, page: formalPage } = await show(await start(workspace), chapter, formal);
        assert.equal(formalState.pages[0].displayHeading, '1 Source heading');
        assert.equal(find('.reader-page-title-label').textContent, '1 Selected chapter');
        assert.equal(app.article.lang, 'fr-CA');
        assert.equal(app.article.querySelector('h1').textContent, '1 Source heading');
        assert.equal(app.article.querySelector('h1').dataset.sourceStartLine, '8');
        assert.equal(app.article.querySelectorAll('h2').length, 0);
        assert.equal(app.article.querySelectorAll('hr').length, 0);
        assert.equal(formalPage.labels[lemmaId].display, 'Lemma 1.1');
        assert.equal(app.article.querySelector('#formal-' + lemmaId).dataset.sourceStartLine, '10');
        assert.match(app.article.querySelector('.formal-reference').textContent, /Lemma 1\.1/);
        assert.equal(formalPage.formulas[0].sourceStartLine, 14);
        assert.equal(await fs.readFile(ordinaryFile, 'utf8'), plain);
        assert.equal(await fs.readFile(path.join(workspace, chapter), 'utf8'), formal);
    } finally {
        harness?.app.plainNavigation?.reset();
        harness?.app.fullSearch?.dispose();
        harness?.app.uncommitted?.dispose();
        harness?.restore();
        for (const server of servers) await server.close();
        await fs.rm(temporary, { recursive: true, force: true });
    }
}
