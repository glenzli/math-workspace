import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { readerToolbarHarness } from './reader-toolbar-menu.test.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);

export async function testReaderDraftGroups() {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-draft-groups-'));
    let harness;
    try {
        const workspace = path.join(temporary, 'workspace');
        const config = {
            language: 'en',
            scan: { exclude: ['draft/**', 'legacy/**', 'hidden/**', '**/_draft*.md'] },
            documents: { collections: [
                {
                    id: 'drafts', title: '草稿', mode: 'draft', include: ['draft/**', '**/_draft*.md'],
                    groups: [
                        { id: 'topics', title: '专题', include: ['draft/z-topics/**'] },
                        { id: 'foundations', title: '基础', include: ['draft/a-foundations/**', 'draft/z-topics/**', 'book/**', 'legacy/**', 'hidden/**'] },
                        { id: 'empty', include: ['draft/no-page/**'] }
                    ]
                },
                { id: 'legacy', title: 'Legacy drafts', mode: 'draft', include: ['legacy/**'] }
            ] }
        };
        const index = 'draft/00-index.md';
        const foundations = 'draft/a-foundations/deep/note.md';
        const topics = 'draft/z-topics/note.md';
        const legacy = 'legacy/note.md';
        const loose = 'z-other/_draft-loose.md';
        const formal = 'book/01-formal.md';
        for (const [filePath, content] of [
            ['.math-workspace/config.json', JSON.stringify(config)],
            [index, '# Draft index\n'], [foundations, '# Needle in foundations\n'], [topics, '# Needle in topics\n'],
            [legacy, '# Legacy draft\n'], [loose, '# Loose draft\n'], [formal, '# #h-1111111111111111 Formal page\n'],
            ['hidden/not-in-parent.md', '# Outside the collection\n']
        ]) {
            const absolute = path.join(workspace, filePath);
            await fs.mkdir(path.dirname(absolute), { recursive: true });
            await fs.writeFile(absolute, content);
        }

        const outfile = path.join(temporary, 'workspace.cjs');
        await build({ entryPoints: [repo + 'src/reader/workspace.ts'], outfile, bundle: true, platform: 'node', format: 'cjs',
            tsconfig: repo + 'tsconfig.cli.json', logLevel: 'silent' });
        const { loadWorkspaceSnapshot } = require(outfile);
        const { state } = await loadWorkspaceSnapshot(workspace);
        const byPath = new Map(state.pages.map(page => [page.filePath, page]));
        assert.deepEqual(byPath.get(foundations).documentCollectionGroup, { id: 'foundations', title: '基础', order: 1 });
        assert.deepEqual(byPath.get(topics).documentCollectionGroup, { id: 'topics', title: '专题', order: 0 }, 'The first matching subgroup wins.');
        assert.equal(byPath.get(index).documentCollectionId, 'drafts');
        assert.equal(byPath.get(loose).documentCollectionId, 'drafts');
        assert.equal(byPath.get(legacy).documentCollectionId, 'legacy');
        assert.equal(byPath.get(formal).documentMode, 'formal');
        assert.ok(!byPath.has('hidden/not-in-parent.md'));
        for (const filePath of [index, loose, legacy, formal]) assert.equal(byPath.get(filePath).documentCollectionGroup, undefined);

        harness = await readerToolbarHarness({ language: 'en' });
        const { app, find, click, key, document } = harness;
        app.state = { ...app.state, pages: state.pages, projectId: 'fixture' };
        const navigation = find('#reader-page-nav');
        const toggles = () => navigation.querySelectorAll('[data-draft-collection-toggle]');
        const toggle = (collectionId, groupId) => toggles().find(button =>
            button.dataset.draftCollectionToggle === collectionId && button.dataset.draftGroupId === groupId);
        const paths = section => section.querySelectorAll('.reader-nav-page').map(row => row.dataset.pagePath);
        const filter = find('#reader-page-filter');
        const setFilter = value => { filter.value = value; filter.emit('input'); };

        app.renderNavigation();
        assert.equal(toggle('drafts').getAttribute('aria-expanded'), 'false');
        assert.deepEqual(paths(navigation), [formal]);
        app.expandedDraftCollections.add('fixture:drafts');
        app.renderNavigation();
        assert.equal(toggles().filter(button => button.dataset.draftCollectionToggle === 'drafts' && !button.dataset.draftGroupId).length, 1);
        const collection = toggle('drafts').parentElement.parentElement;
        assert.deepEqual(paths(collection), [index, loose]);
        assert.deepEqual(collection.querySelectorAll('h3').map(heading => heading.children[0].textContent), ['专题', '基础']);
        assert.equal(toggle('drafts', 'foundations').getAttribute('aria-expanded'), 'false');
        toggle('drafts', 'foundations').focus();
        key('Enter');
        assert.equal(document.activeElement, toggle('drafts', 'foundations'), 'Keyboard focus follows the replaced toggle.');
        assert.equal(toggle('drafts', 'foundations').getAttribute('aria-expanded'), 'true');
        assert.equal(toggle('drafts', 'topics').getAttribute('aria-expanded'), 'false');
        assert.ok(paths(navigation).includes(foundations));
        click(toggle('legacy'));
        assert.deepEqual(paths(toggle('legacy').parentElement.parentElement), [legacy]);
        click(toggle('drafts'));
        assert.equal(toggle('drafts', 'foundations'), undefined);

        const stored = [...app.expandedDraftCollections];
        setFilter('Needle');
        assert.deepEqual(paths(navigation), [topics, foundations]);
        assert.ok(toggles().every(button => button.disabled && button.getAttribute('aria-expanded') === 'true'));
        toggle('drafts', 'foundations').emit('click');
        assert.deepEqual([...app.expandedDraftCollections], stored);
        setFilter('a-foundations/deep');
        assert.deepEqual(paths(navigation), [foundations]);
        setFilter('');
        assert.equal(toggle('drafts').getAttribute('aria-expanded'), 'false');
        assert.deepEqual(paths(navigation), [formal, legacy]);
        click(toggle('drafts'));
        assert.equal(toggle('drafts', 'foundations').getAttribute('aria-expanded'), 'true');
        assert.equal(toggle('drafts', 'topics').getAttribute('aria-expanded'), 'false');
        console.log('Reader draft groups: path rules, parent and flat pages, keyboard toggles, and temporary expansion under filtering passed.');
    } finally {
        harness?.app.toolbarPanel.dispose();
        harness?.app.toolbarMenu.dispose();
        harness?.restore();
        await fs.rm(temporary, { recursive: true, force: true });
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await testReaderDraftGroups();
