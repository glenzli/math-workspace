import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import {readerToolbarHarness} from './reader-toolbar-menu.test.mjs';
import {testReaderPlainNavigation} from './reader-plain-navigation.test.mjs';
const require=createRequire(import.meta.url),repo=path.resolve(new URL('..',import.meta.url).pathname);

export async function testReaderPlainMode(){
    await testReadingDirectoryFiltering();
    await testReaderPlainNavigation();
    const temporary=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'reader-plain-mode-')));
    const io=require('node:fs/promises'),child=require('node:child_process');
    const originals={readFile:io.readFile,readdir:io.readdir,spawn:child.spawn};
    const servers=[];let h;
    try{
        await build({entryPoints:[repo+'/src/reader/server.ts',repo+'/src/reader/open-target.ts',repo+'/src/reader/web/formal-renderer.ts'],
            outdir:temporary+'/bundle',bundle:true,platform:'node',format:'cjs',outExtension:{'.js':'.cjs'},
            alias:{'@math-workspace/core':repo+'/packages/core/src/formal-core.ts'},logLevel:'silent'});
        const {startReaderServer}=require(temporary+'/bundle/server.cjs');
        const {resolveReaderTarget}=require(temporary+'/bundle/open-target.cjs');
        const renderer=require(temporary+'/bundle/web/formal-renderer.cjs');
        await testReadingFileProjects({resolveReaderTarget,startReaderServer,renderer,temporary,servers});
        const root=temporary+'/notes';await fs.mkdir(root+'/nested',{recursive:true});
        const content=String.raw`# 7.3 Reading mathematics

Theorem #h-1111111111111111: Keep @h-2222222222222222 as written.

Inline $\alpha^2+\beta^2=1$ and \(x+y\).

\[
\begin{pmatrix}a&b\\c&d\end{pmatrix}x=y
\]

[Next](nested/next.md#reader-heading-0)

![A local image](image.svg)

<script>window.bad=true</script>
`;
        await fs.writeFile(root+'/notes.md',content);await fs.writeFile(root+'/neighbor.md','# Unread neighbor\n');
        await fs.writeFile(root+'/nested/next.md','# Next\n\nDifferent document.\n');
        await fs.writeFile(root+'/image.svg','<svg xmlns="http://www.w3.org/2000/svg"><text>Image</text></svg>');
        await fs.writeFile(temporary+'/outside.md','# Outside\n');
        await fs.symlink(temporary+'/outside.md',root+'/escape.md');await fs.symlink(temporary,root+'/escape-folder');
        const opened=await resolveReaderTarget(root+'/notes.md');assert.equal(opened.mode,'reading');assert.equal(opened.rootPath,root);assert.equal(opened.pagePath,'notes.md');
        const reads=[],directories=[];let processes=0;
        io.readFile=async function(file,...args){if(String(file).startsWith(root+'/'))reads.push(String(file));return originals.readFile.call(this,file,...args);};
        io.readdir=async function(file,...args){if(String(file).startsWith(root))directories.push(String(file));return originals.readdir.call(this,file,...args);};
        child.spawn=function(...args){processes++;return originals.spawn.apply(this,args);};
        const server=await startReaderServer({rootPath:root+'/notes.md',staticRoot:repo+'/out/reader',recentProjectsPath:temporary+'/recent.json',locationRegistryPath:temporary+'/instances.json'});servers.push(server);
        const get=async(route,headers)=>fetch(server.url+route,{headers});
        const state=await(await get('/api/state')).json(),headers={'x-math-workspace-token':state.requestToken,'x-math-workspace-project':state.projectId};
        assert.equal(state.mode,'reading');assert.equal(state.available,true);assert.deepEqual(state.pages.map(p=>p.filePath),['notes.md']);assert.equal(state.pages[0].title,'7.3 Reading mathematics');
        assert.equal(directories.length,0,'A selected file never starts recursive or sibling-directory discovery.');
        assert(!reads.some(file=>file.endsWith('/neighbor.md')||file.endsWith('/next.md')),'Other manuscripts remain unread.');
        const page=await(await get('/api/page?path=notes.md')).json();assert.equal(page.content,content);assert.deepEqual(page.labels,{});assert.deepEqual(page.symbols,[]);
        for(const route of ['/api/lean','/api/lean-review','/api/lean-review/action','/api/lean-language/action','/api/lean-audit','/api/lean-assistance','/api/symbol-audit','/api/document-state','/api/document-history','/api/document-history/import','/api/publication','/api/publication/action','/api/archive','/api/archive/action','/api/create-page/plan','/api/definition','/api/graph','/api/project-analysis','/api/page-analysis','/api/file-changes','/api/page-before']){
            assert.equal((await get(route,headers)).status,403,route);
            assert.equal((await fetch(server.url+route,{method:'POST',headers:{...headers,'content-type':'application/json'},body:'{}'})).status,403,route+' POST');
        }
        assert.equal(processes,0,'Reading and rejected project actions do not start Lean, Git, publication or audit processes.');
        assert.equal((await get('/api/reading/directory')).status,403);
        const directory=await(await get('/api/reading/directory?path=',headers)).json();
        assert(directory.entries.some(entry=>entry.path==='nested'&&entry.directory));assert(!directory.entries.some(entry=>entry.path.startsWith('escape')));
        assert(!reads.some(file=>file.endsWith('/neighbor.md')),'Browsing reads names rather than every file.');
        const next=await(await get('/api/page?path=nested%2Fnext.md')).json();assert.equal(next.page.title,'Next');
        const search=await(await get('/api/search?q=Different&path=notes.md',headers)).json();assert.equal(search.hits.length,0,'Plain search is scoped to the displayed document.');
        assert.equal((await get('/api/asset?path=image.svg')).status,200);
        for(const input of ['../outside.md','escape.md','escape-folder/outside.md','.math-workspace/config.md'])assert.notEqual((await get('/api/page?path='+encodeURIComponent(input))).status,200,input);
        assert.equal(await fs.readFile(root+'/notes.md','utf8'),content);await assert.rejects(fs.access(root+'/.math-workspace'));

        const plain=renderer.createReadingRenderer(),rendered=renderer.renderReadingDocument(plain,content,{currentFilePath:'notes.md',labels:{},pages:state.pages,language:'en'});
        assert.equal(rendered.formulas.length,3);assert(rendered.formulas.some(formula=>formula.latex.includes('pmatrix')));
        assert.match(rendered.html,/>7\.3 Reading mathematics</);assert.match(rendered.html,/#h-1111111111111111/);assert.match(rendered.html,/@h-2222222222222222/);
        assert.doesNotMatch(rendered.html,/class="formal-anchor|data-reader-lean-anchor|<script>/);assert.match(rendered.html,/data-reader-page="nested\/next.md"/);assert.match(rendered.html,/data-source-start-line/);
        testMarkdownAnchors(renderer);
        testMarkdownHtmlImages(renderer);
        testReadingMarkdownExtensions(renderer);
        testMermaidFences(renderer);

        h=await readerToolbarHarness({renderer});h.setRequestHandler((route,init)=>get(route,init?.headers));h.app.readingMarkdown=plain;h.app.markdown=renderer.createFormalRenderer();h.app.currentPath='notes.md';
        h.app.applyState({...state,language:'en'});h.app.page=page;h.app.renderArticle();h.app.updateDraftToolbarAvailability();
        assert(h.app.pageTitle.textContent.includes('阅读模式')||h.app.pageTitle.textContent.includes('Reading mode'));
        assert.equal(h.find('.reader-document-status'),null);assert.equal(h.find('#reader-lean-review').hidden,true);assert.equal(h.find('#reader-create-page').hidden,true);
        assert.equal(h.find('[data-tool-menu="edition"]').hidden,true);assert.equal(h.find('[data-tool-menu="reference"]').hidden,true);
        assert.equal(h.find('#reader-uncommitted').hidden,true);assert.notEqual(h.find('[data-panel="contents"]').hidden,true);
        h.preferences.setLanguage('en');h.app.updateInterfaceLanguage();assert.match(h.app.pageTitle.textContent,/Reading mode/);assert.equal(h.find('.reader-reading-browse').getAttribute('aria-label'),'Refresh file tree');
        h.app.applyState({...state,mode:'workspace'});assert.equal(h.find('#reader-lean-review').hidden,false);assert.equal(h.find('[data-tool-menu="edition"]').hidden,false);

        io.readFile=originals.readFile;io.readdir=originals.readdir;child.spawn=originals.spawn;
        const invalid=temporary+'/broken';await fs.mkdir(invalid+'/.math-workspace',{recursive:true});await fs.writeFile(invalid+'/.math-workspace/config.json','{broken');await fs.writeFile(invalid+'/guide.md','# Recovery\n');
        const target=await resolveReaderTarget(invalid);assert.equal(target.mode,'workspace');assert(target.configurationError);
        const broken=await startReaderServer({rootPath:invalid+'/guide.md',staticRoot:repo+'/out/reader',recentProjectsPath:temporary+'/broken-recent.json',locationRegistryPath:temporary+'/broken-instances.json'});servers.push(broken);
        const problem=await(await fetch(broken.url+'/api/state')).json();assert.equal(problem.available,false);assert(problem.configurationError);
        assert.equal((await fetch(broken.url+'/api/reading/only',{method:'POST'})).status,403);
        const fallback=await(await fetch(broken.url+'/api/reading/only',{method:'POST',headers:{'x-math-workspace-token':problem.requestToken}})).json();
        assert.equal(fallback.mode,'reading');assert.equal(fallback.available,true);assert.equal(fallback.initialPagePath,'guide.md');
        assert.equal(await fs.readFile(invalid+'/.math-workspace/config.json','utf8'),'{broken');
        console.log('Plain Reader: lazy single-file reads, unchanged Markdown/math, scoped browsing/search/assets, project-route rejection, retained workspace controls and explicit broken-config fallback passed.');
    }finally{
        io.readFile=originals.readFile;io.readdir=originals.readdir;child.spawn=originals.spawn;
        h?.app.plainNavigation?.reset();h?.app.fullSearch?.dispose();h?.app.uncommitted?.dispose();h?.app.toolbarPanel?.dispose();h?.app.toolbarMenu?.dispose();h?.restore();
        for(const server of servers)await server.close();await fs.rm(temporary,{recursive:true,force:true});
    }
}

function testMarkdownAnchors(renderer) {
    const remoteImage = 'https://raw.githubusercontent.com/glenzli/math-workspace/main/media/readme/banner.jpg';
    const source = [
        '[中文](#zh-cn) · <a href="#en">English &amp; notes</a>',
        '<a id="zh-cn"></a>',
        "<a name='en'></a>",
        '<a id="章节" href="nested/next.md#小节" title="Read more">Next section</a>',
        '<a href="https://example.org/">External link</a>',
        `![Banner](${remoteImage})`,
        '`<a id="code"></a>`',
        '<a href="javascript:void(0)">Unsupported URL</a>',
        '<a id="unsupported" onclick="">Unsupported attribute</a>'
    ].join('\n\n');
    const options = { currentFilePath: 'notes.md', labels: {}, pages: [], language: 'en' };
    for (const [create, render] of [[renderer.createReadingRenderer, renderer.renderReadingDocument],
        [renderer.createFormalRenderer, renderer.renderFormalDocument]]) {
        const { html } = render(create(), source, options);
        assert.match(html, /href="#zh-cn" data-reader-page="notes\.md">中文/);
        assert.match(html, /href="#en" data-reader-page="notes\.md">English &amp; notes/);
        assert.match(html, /<span id="reader-fragment-zh-cn"><\/span>/);
        assert.match(html, /<span id="reader-fragment-en"><\/span>/);
        assert.ok(html.includes(`id="reader-fragment-章节" href="?path=nested%2Fnext.md#${encodeURIComponent('小节')}"`));
        assert.match(html, /href="https:\/\/example\.org\/"[^>]*>External link/);
        assert.ok(html.includes(`src="${remoteImage}" alt="Banner" referrerpolicy="no-referrer"`));
        assert.match(html, /<code>&lt;a id=&quot;code&quot;&gt;&lt;\/a&gt;<\/code>/);
        assert.doesNotMatch(html, /<a href="javascript:|<a id="unsupported"|id="reader-fragment-code"/);
        assert.match(html, /&lt;a href=&quot;javascript:void\(0\)&quot;&gt;/);
        assert.match(html, /&lt;a id=&quot;unsupported&quot; onclick=&quot;&quot;&gt;/);
    }
}

function testMarkdownHtmlImages(renderer) {
    const source = [
        '# Documentation',
        '<p align="center">\n  <img src="assets/banner.webp" width="100%" alt="Banner &amp; notes">\n</p>',
        '<a href="../README.md#english"><img src=./assets/thumb.webp width=240 height=120 /></a>',
        '<p align=right><img src="https://example.org/banner.webp" title="Illustration" onerror="" style="display:none"></p>',
        '`<img src="example.webp">`',
        '```html\n<p align="center"><img src="example.webp"></p>\n```',
        '<img src="javascript:void(0)">'
    ].join('\n\n');
    const options = { currentFilePath: 'docs/notes.md', labels: {}, pages: [], language: 'en' };
    const reading = renderer.renderReadingDocument(renderer.createReadingRenderer(), source, options);
    const formal = renderer.renderFormalDocument(renderer.createFormalRenderer(), source, options);
    for (const [rendered, assetDirectory] of [[reading, 'docs%2Fassets'], [formal, 'assets']]) {
        const { html } = rendered;
        assert.match(html, /<p[^>]*align="center"[^>]*data-source-start-line="3" data-source-end-line="5">/);
        assert.ok(html.includes(`<img src="/api/asset?path=${assetDirectory}%2Fbanner.webp" alt="Banner &amp; notes" width="100%" referrerpolicy="no-referrer">`));
        assert.match(html, /href="\?path=README\.md#english" data-reader-page="README\.md"><img src="\/api\/asset\?path=docs%2Fassets%2Fthumb\.webp" alt="" width="240" height="120" referrerpolicy="no-referrer"><\/a>/);
        assert.match(html, /<p[^>]*align="right"[^>]*><img src="https:\/\/example\.org\/banner\.webp" alt="" title="Illustration" referrerpolicy="no-referrer"><\/p>/);
        assert.match(html, /<code>&lt;img src=&quot;example\.webp&quot;&gt;<\/code>/);
        assert.match(html, /<code[^>]* class="language-html">&lt;p align=&quot;center&quot;&gt;&lt;img src=&quot;example\.webp&quot;&gt;&lt;\/p&gt;/);
        assert.match(html, /&lt;img src=&quot;javascript:void\(0\)&quot;&gt;/);
        assert.equal((html.match(/<img\b/g) || []).length, 3);
    }
}

function testReadingMarkdownExtensions(renderer) {
    const source = [
        '<!-- Internal comment\n\n# Hidden heading\n-->',
        '# API: 中文 `Code`',
        '## API: 中文 `Code`',
        '## API 中文 Code-1',
        '[Next](guide.markdown#chapter) · [Section](#api-中文-code)',
        '- [x] Finished\n  - [ ] Nested\n- Normal list item',
        '> [!WARNING]\n> Keep **this paragraph**.\n>\n> Second paragraph.',
        'Contact https://example.org/docs and cite this[^note] twice[^note].',
        '[^note]: A **first** paragraph.\n\n    A second paragraph.',
        '<div id="banner" align="center">\n\n<picture>\n  <source media="(prefers-color-scheme: dark)" srcset="dark.avif 480w, dark@2x.avif 960w" sizes="50vw">\n  <img src="light.webp" alt="Banner">\n</picture>\n\n</div>',
        '<h2 id="custom">Raw HTML <kbd>Ctrl</kbd></h2>',
        'Line<br>with H<sub>2</sub>O and x<sup>2</sup>. <!-- inline comment -->',
        '</kbd> *Valid emphasis*.',
        '<a href=https://example.org/ target="_blank">External</a>',
        '```md\n<!-- fenced comment -->\n- [x] literal task\n```',
        '<script type="text/plain">sample</script>'
    ].join('\n\n');
    const options = { currentFilePath: 'docs/README.md', labels: {}, pages: [], language: 'en' };
    const { html } = renderer.renderReadingDocument(renderer.createReadingRenderer(), source, options);
    const slugs = [...html.matchAll(/data-reader-slug="([^"]+)"/g)].map(([, slug]) => slug);
    assert.deepEqual(slugs, ['api-中文-code', 'api-中文-code-1', 'api-中文-code-1-1', 'raw-html-ctrl']);
    assert.match(html, /href="\?path=docs%2Fguide\.markdown#chapter" data-reader-page="docs\/guide\.markdown"/);
    assert.match(html, /<li[^>]*class="reader-task-item"[^>]*>[\s\S]*?<input type="checkbox" disabled="" checked="">Finished/);
    assert.match(html, /<input type="checkbox" disabled="">Nested/);
    assert.match(html, /class="reader-alert reader-alert-warning"[^>]*>\s*<p class="reader-alert-title">Warning<\/p>/);
    assert.match(html, /Keep <strong>this paragraph<\/strong>\.[\s\S]*Second paragraph/);
    assert.match(html, /href="https:\/\/example\.org\/docs" target="_blank" rel="noopener noreferrer"/);
    assert.match(html, /id="fnref1"/);
    assert.match(html, /id="fnref1:1"/);
    assert.match(html, /id="fn1"[\s\S]*A <strong>first<\/strong> paragraph\.[\s\S]*A second paragraph\.[\s\S]*href="#fnref1:1"/);
    assert.match(html, /<div align="center" id="reader-fragment-banner">\s*<p[^>]*><picture>/);
    assert.match(html, /<source sizes="50vw" media="\(prefers-color-scheme: dark\)" srcset="\/api\/asset\?path=docs%2Fdark\.avif 480w, \/api\/asset\?path=docs%2Fdark%402x\.avif 960w">/);
    assert.match(html, /<h2 id="reader-fragment-custom"[^>]*>Raw HTML <kbd>Ctrl<\/kbd><\/h2>/);
    assert.match(html, /Line<br>with H<sub>2<\/sub>O and x<sup>2<\/sup>/);
    assert.match(html, /<em>Valid emphasis<\/em>/);
    assert.doesNotMatch(html, /Hidden heading|Internal comment|inline comment|<script/);
    assert.match(html, /&lt;!-- fenced comment --&gt;\n- \[x\] literal task/);

    const formal = renderer.renderFormalDocument(renderer.createFormalRenderer(), source, options).html;
    assert.doesNotMatch(formal, /reader-task-item|reader-alert|data-reader-slug|footnote-ref/);
}

function testMermaidFences(renderer) {
    const source = [
        '# Diagrams', '',
        '```mermaid', 'flowchart LR', '  A["x < y & z"] --> B', '```', '',
        '> ~~~MERMAID', '> sequenceDiagram', '>   A->>B: Hello', '> ~~~', '',
        '```text', 'flowchart LR', '  A --> B', '```'
    ].join('\n');
    const options = { currentFilePath: 'diagrams.md', labels: {}, pages: [], language: 'en' };
    for (const [create, render] of [[renderer.createReadingRenderer, renderer.renderReadingDocument],
        [renderer.createFormalRenderer, renderer.renderFormalDocument]]) {
        const { html } = render(create(), source, options);
        assert.equal([...html.matchAll(/class="reader-mermaid"/g)].length, 2);
        assert.match(html, /reader-mermaid" data-source-start-line="3" data-source-end-line="6"><pre><code class="language-mermaid">flowchart LR\n  A\[&quot;x &lt; y &amp; z&quot;\] --&gt; B/);
        assert.match(html, /<blockquote[^>]*>\s*<div class="reader-mermaid" data-source-start-line="8" data-source-end-line="11"><pre><code class="language-mermaid">sequenceDiagram/);
        assert.match(html, /<pre data-source-start-line="13" data-source-end-line="16"><code[^>]*class="language-text">flowchart LR/);
    }
}

async function testReadingFileProjects({resolveReaderTarget,startReaderServer,renderer,temporary,servers}){
    const root=temporary+'/repository',selected=root+'/docs/README.md';
    for(const directory of ['.git','docs/images','protocol','资料'])await fs.mkdir(root+'/'+directory,{recursive:true});
    const content='# Documentation\n\n[Same folder](usage.md) · [Explicit same folder](./usage.md) · [Home](../README.md)\n\n[Protocol](../protocol/evaluation.md#reader-heading-0) · [Encoded](../%E8%B5%84%E6%96%99/a%20b.md) · [Outside](../../outside.md)\n\n![Diagram](images/diagram.svg)\n';
    await fs.writeFile(selected,content);await fs.writeFile(root+'/docs/usage.md','# Usage\n');
    await fs.writeFile(root+'/README.md','# Project home\n');await fs.writeFile(root+'/protocol/evaluation.md','# Protocol\n');
    await fs.writeFile(root+'/资料/a b.md','# Encoded path\n');
    await fs.writeFile(root+'/docs/images/diagram.svg','<svg xmlns="http://www.w3.org/2000/svg"/>');
    await fs.writeFile(root+'/docs/manual.markdown','<!--\n# Hide this heading\n-->\n\nManual\n======\n');
    const target=await resolveReaderTarget(selected);
    assert.deepEqual(target,{rootPath:root,mode:'reading',pagePath:'docs/README.md'},'A selected file uses its Git project rather than its immediate folder.');
    assert.equal((await resolveReaderTarget(root+'/docs')).rootPath,root+'/docs','An explicitly selected folder retains its boundary.');
    const server=await startReaderServer({rootPath:selected,staticRoot:repo+'/out/reader',recentProjectsPath:temporary+'/project-recent.json',locationRegistryPath:temporary+'/project-instances.json'});servers.push(server);
    const get=async route=>fetch(server.url+route),state=await(await get('/api/state')).json();
    assert.equal(state.mode,'reading');assert.equal(state.rootName,'repository');assert.equal(state.initialPagePath,'docs/README.md');
    assert.deepEqual(state.pages.map(page=>page.filePath),['docs/README.md'],'Project discovery loads only the selected document.');
    const rendered=renderer.renderReadingDocument(renderer.createReadingRenderer(),content,{currentFilePath:'docs/README.md',labels:{},pages:state.pages,language:'en'});
    for(const file of ['docs/usage.md','README.md','protocol/evaluation.md','资料/a b.md']){
        assert(rendered.html.includes('data-reader-page="'+file+'"'),file+' resolves relative to the displayed Markdown.');
        assert.equal((await get('/api/page?path='+encodeURIComponent(file))).status,200,file+' is readable within the project.');
    }
    assert.match(rendered.html,/path=protocol%2Fevaluation\.md#reader-heading-0/);
    assert.match(rendered.html,/data-reader-page="\.\.\/outside.md"/,'An out-of-project link is not silently clamped into the root.');
    assert.notEqual((await get('/api/page?path=..%2Foutside.md')).status,200);
    assert(rendered.html.includes('/api/asset?path=docs%2Fimages%2Fdiagram.svg'),'Bare image paths are document-relative too.');
    assert.equal((await get('/api/asset?path=docs%2Fimages%2Fdiagram.svg')).status,200);
    for (const [extension, mime] of [['.avif','image/avif'],['.bmp','image/bmp'],['.ico','image/x-icon']]) {
        const filePath = 'docs/images/banner' + extension;
        await fs.writeFile(root+'/'+filePath, 'image fixture');
        const image = await get('/api/asset?path='+encodeURIComponent(filePath));
        assert.equal(image.status, 200);
        assert.equal(image.headers.get('content-type'), mime);
    }
    assert.deepEqual(await resolveReaderTarget(root+'/docs/manual.markdown'), {rootPath:root,mode:'reading',pagePath:'docs/manual.markdown'});
    assert.equal((await (await get('/api/page?path=docs%2Fmanual.markdown')).json()).page.title, 'Manual');
    // Formal workspaces retain their established root-relative bare link convention.
    const formal=renderer.renderFormalDocument(renderer.createFormalRenderer(),'[Usage](usage.md)',{currentFilePath:'docs/README.md',labels:{},pages:[],language:'en'});
    assert.match(formal.html,/data-reader-page="usage.md"/);
    await fs.mkdir(root+'/nested/.git',{recursive:true});await fs.writeFile(root+'/nested/notes.md','# Nested\n');
    assert.equal((await resolveReaderTarget(root+'/nested/notes.md')).rootPath,root+'/nested','The nearest nested Git project wins.');
    await fs.mkdir(root+'/worktree/docs',{recursive:true});await fs.writeFile(root+'/worktree/.git','gitdir: ../.git/worktrees/linked\n');await fs.writeFile(root+'/worktree/docs/notes.md','# Worktree\n');
    assert.equal((await resolveReaderTarget(root+'/worktree/docs/notes.md')).rootPath,root+'/worktree','A linked worktree gitdir file also marks a project.');
    await fs.mkdir(root+'/invalid');await fs.writeFile(root+'/invalid/.git','unrelated text\n');await fs.writeFile(root+'/invalid/notes.md','# Invalid marker\n');
    assert.equal((await resolveReaderTarget(root+'/invalid/notes.md')).rootPath,root,'An arbitrary .git file does not create a project.');
    await fs.mkdir(root+'/linked');await fs.symlink(root+'/.git',root+'/linked/.git');await fs.writeFile(root+'/linked/notes.md','# Linked marker\n');
    assert.equal((await resolveReaderTarget(root+'/linked/notes.md')).rootPath,root,'Git marker symlinks do not widen the selected project.');
    for (const directory of ['.math-workspace','book','draft','docs/private-notes']) await fs.mkdir(root+'/'+directory);
    await fs.writeFile(root+'/.math-workspace/config.json',JSON.stringify({
        scan:{exclude:['draft/**','docs/private-*']},
        documents:{collections:[{id:'drafts',mode:'draft',include:['draft/**']}]}
    }));
    const paths = ['book/01-start.md','book/02-selected.md','draft/idea.md','docs/private-notes/01-excluded.md'];
    for (const file of paths) await fs.writeFile(root+'/'+file,'# '+file+'\n');
    assert.equal((await resolveReaderTarget(root+'/nested/notes.md')).rootPath,root,'Configured roots retain priority over a nested Git marker.');
    assert.equal((await resolveReaderTarget(root)).mode,'workspace');
    const options={staticRoot:repo+'/out/reader',recentProjectsPath:temporary+'/configured-recent.json',locationRegistryPath:temporary+'/configured-instances.json'};
    for (const [file, mode] of [['docs/README.md','reading'],[paths[1],'workspace'],[paths[2],'workspace'],[paths[3],'reading']]) {
        const resolved = await resolveReaderTarget(root+'/'+file);
        assert.equal(resolved.mode, mode, file);
        const reader = await startReaderServer({...options,rootPath:root,initialPagePath:file});servers.push(reader);
        const state = await (await fetch(reader.url+'/api/state')).json();
        assert.equal(state.mode, mode, file);
        assert.equal(state.initialPagePath, file);
        const page = await (await fetch(reader.url+'/api/page?path='+encodeURIComponent(file))).json();
        assert.equal(page.page.filePath,file);
        if (mode==='reading') assert.deepEqual(state.pages.map(page=>page.filePath),[file]);
        if (file===paths[2]) assert.equal(page.page.documentMode,'draft');
    }
    assert.equal((await resolveReaderTarget(root+'/'+paths[1],true)).mode,'reading');
    assert.equal(await fs.readFile(selected,'utf8'),content);
}
export async function testReadingDirectoryFiltering(){
    const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'reader-directory-filter-'));
    let source;
    try{
        await build({entryPoints:[repo+'/src/reader/plain-reader.ts'],outfile:temporary+'/source.cjs',bundle:true,platform:'node',format:'cjs',logLevel:'silent'});
        const {PlainReaderSource}=require(temporary+'/source.cjs'),root=temporary+'/notes';
        for(const directory of ['chapters/nested','public/manual','blocked','other','out'])await fs.mkdir(root+'/'+directory,{recursive:true});
        await fs.writeFile(root+'/.gitignore','*.draft.md\nbuild/\nblocked/\n!blocked/keep.md\n/only-root.md\nchapters/*.md\n!chapters/keep.md\npublic/*\n!public/manual/\n\\#private.md\nspace\\ name.md\n');
        await fs.writeFile(root+'/chapters/.gitignore','!local.md\nnested/**/tmp*.md\n');
        const names=['README.md','upper.MD','draft.draft.md','only-root.md','#private.md','space name.md','image.svg','notes.txt','paper.pdf','module.lean','alternate.mdx','.hidden.md','chapters/hide.md','chapters/keep.md','chapters/local.md','chapters/nested/tmp1.md','chapters/nested/only-root.md','public/hidden.md','public/manual/README.md','blocked/keep.md','other/keep.md','out/generated.md'];
        for(const name of names)await fs.writeFile(root+'/'+name,'# '+name+'\n');
        await fs.writeFile(temporary+'/outside.md','# Outside');await fs.symlink(temporary+'/outside.md',root+'/link.md');
        source=new PlainReaderSource(root);
        const list=async directory=>(await source.directory(directory)).entries.map(entry=>entry.name);
        const top=await list('');
        assert.deepEqual(top,['chapters','other','public','README.md','upper.MD']);
        assert.deepEqual(await list('chapters'),['nested','keep.md','local.md']);
        assert.deepEqual(await list('chapters/nested'),['only-root.md']);
        assert.deepEqual(await list('public'),['manual']);assert.deepEqual(await list('public/manual'),['README.md']);
        assert.deepEqual(await list('other'),['keep.md']);
        await assert.rejects(source.directory('blocked'),/excluded/);
        await assert.rejects(source.directory('out'),/hidden/);
        assert.deepEqual((await source.directory('chapters//nested')).entries.map(e=>e.name),['only-root.md']);
        assert.equal(source.current().documents.size,0,'Filtering never loads Markdown content.');
        // Match real Git, while also supporting the same .gitignore files outside a repository.
        const {spawnSync}=require('node:child_process');
        assert.equal(spawnSync('git',['init','-q',root]).status,0);
        for(const directory of ['', 'chapters','chapters/nested','public','public/manual','other']){
            const entries=await source.directory(directory),actual=new Set(entries.entries.map(e=>e.path));
            for(const name of names.filter(n=>path.posix.dirname(n)===(directory||'.')&&n.toLowerCase().endsWith('.md')&&!path.posix.basename(n).startsWith('.'))){
                const result=spawnSync('git',['-C',root,'-c','core.ignorecase=false','check-ignore','--no-index','--quiet','--',name]);
                assert([0,1].includes(result.status),result.stderr.toString());
                assert.equal(actual.has(name),result.status===1,name+' matches real Git ignore rules');
            }
        }
        await fs.appendFile(root+'/.gitignore','upper.MD\n');assert(!(await list('')).includes('upper.MD'),'Refresh rereads modified ignore rules.');
        await fs.mkdir(root+'/linked-rules');await fs.writeFile(temporary+'/external-ignore','*\n');await fs.symlink(temporary+'/external-ignore',root+'/linked-rules/.gitignore');await fs.writeFile(root+'/linked-rules/visible.md','# Visible');
        assert.deepEqual(await list('linked-rules'),['visible.md'],'Ignore-file symlinks are not followed.');
        console.log('Reading tree filters: nested/negated/escaped Gitignore rules, real Git equivalence, no-repository use, supported formats, symlinks and rule refresh passed.');
    }finally{await source?.close();await fs.rm(temporary,{recursive:true,force:true});}
}
if(process.argv[1]&&path.resolve(process.argv[1])===new URL(import.meta.url).pathname)await testReaderPlainMode();
