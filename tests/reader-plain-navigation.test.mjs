import assert from 'node:assert/strict';
import path from 'node:path';
import {readerToolbarHarness} from './reader-toolbar-menu.test.mjs';

export async function testReaderPlainNavigation(){
    const h=await readerToolbarHarness({language:'en'}),nav=h.app.plainNavigation,pending=[],opened=[];
    const flush=async()=>{await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));};
    const row=entry=>h.find('#reader-page-nav').querySelectorAll('.reader-reading-row').find(item=>item.dataset.readingPath===entry);
    const folder=name=>({path:name,name:name.split('/').at(-1),directory:true});
    const file=name=>({path:name,name:name.split('/').at(-1),directory:false});
    const respond=async(directory,entries,index=0)=>{
        const request=pending.filter(item=>item.directory===directory&&!item.done)[index];assert(request,'Missing request '+directory);request.done=true;
        request.resolve(new Response(JSON.stringify({directory,entries}),{status:200}));await flush();
    };
    h.setRequestHandler((route,init)=>route.startsWith('/api/reading/directory')?new Promise((resolve,reject)=>pending.push({directory:new URL(route,'http://reader').searchParams.get('path'),init,resolve,reject})):Promise.resolve(new Response('{}')));
    h.app.state={mode:'reading',projectId:'tree-a',requestToken:'token-a',pages:[]};h.app.currentPath='README.md';
    h.app.openPage=async filePath=>{opened.push(filePath);h.app.currentPath=filePath;nav.render();};
    try{
        nav.render();assert.equal(pending.length,1,'Only the root starts loading.');
        const roots=[folder('a'),folder('b'),file('README.md')];await respond('',roots);
        assert(row('README.md'));assert.equal(row('a').getAttribute('aria-expanded'),'false');
        h.click(row('a'));h.click(row('b'));assert.deepEqual(pending.slice(1).map(item=>item.directory),['a','b']);
        assert.equal(pending[1].init.signal.aborted,false,'Expanding a sibling does not abort the first branch.');
        h.click(row('a'));await respond('a',[folder('a/nested'),file('a/first.md')]);
        assert.equal(row('a').getAttribute('aria-expanded'),'false','A late result cannot reopen a collapsed branch.');assert(!row('a/first.md'));
        await respond('b',[file('b/second.md')]);assert(row('b/second.md'));assert(row('README.md'),'Root entries stay in place.');
        const before=pending.length;h.click(row('a'));assert(row('a/first.md'));assert.equal(pending.length,before,'Reopening a loaded branch uses its cached names.');
        h.click(row('a/first.md'));await flush();assert.deepEqual(opened,['a/first.md']);
        assert.equal(row('a/first.md').getAttribute('aria-current'),'page');assert(row('b/second.md'),'Opening a file preserves sibling expansion.');
        h.click(row('a/nested'));nav.render('target');
        await respond('a/nested',[file('a/nested/target.md'),file('a/nested/other.md')]);
        assert(row('a/nested/target.md'));assert(!row('a/nested/other.md'),'A pending branch preserves the newest filter.');
        nav.render();row('a').focus();h.key('ArrowLeft');assert.equal(row('a').getAttribute('aria-expanded'),'false');assert.equal(h.document.activeElement,row('a'));
        h.key('ArrowRight');assert.equal(row('a').getAttribute('aria-expanded'),'true');
        h.app.currentPath='b/second.md';nav.render();h.app.currentPath='a/nested/target.md';nav.render();assert.equal(row('a/nested').getAttribute('aria-expanded'),'true','Linked/navigated documents reveal their ancestor chain.');
        // Refresh retains expanded branches and the filter, and admits independent retries.
        nav.render('target');h.click(h.find('.reader-reading-browse'));await respond('',roots);
        await respond('a',[folder('a/nested'),file('a/first.md')]);await respond('b',[file('b/second.md')]);
        const failing=pending.find(item=>item.directory==='a/nested'&&!item.done);assert(failing);failing.done=true;failing.reject(new Error('Temporary read failure'));await flush();
        assert(h.find('.reader-reading-retry'));h.click(h.find('.reader-reading-retry'));await respond('a/nested',[file('a/nested/target.md'),file('a/nested/other.md')]);
        assert(row('a/nested/target.md'));assert(!row('a/nested/other.md'),'Refresh and retry preserve the filter.');
        h.preferences.setLanguage('zh');nav.render();assert.equal(h.find('.reader-reading-browse').getAttribute('aria-label'),'刷新文件树');
        h.preferences.setLanguage('en');nav.render();assert.equal(h.find('.reader-reading-browse').getAttribute('aria-label'),'Refresh file tree');
        // Late completions from a previous root or token must never repopulate the new tree.
        nav.reset();nav.render();const stale=pending.find(item=>item.directory===''&&!item.done);assert(stale);
        h.app.state={...h.app.state,projectId:'tree-b',requestToken:'token-b'};h.app.currentPath='new.md';nav.render();assert.equal(stale.init.signal.aborted,true);
        stale.done=true;stale.resolve(new Response(JSON.stringify({directory:'',entries:[file('stale.md')]})));await flush();assert(!row('stale.md'));
        const staleToken=pending.find(item=>item.directory===''&&!item.done);h.app.state.requestToken='token-c';nav.render();assert.equal(staleToken.init.signal.aborted,true);
        staleToken.done=true;staleToken.resolve(new Response(JSON.stringify({directory:'',entries:[file('stale-token.md')]})));await flush();assert(!row('stale-token.md'));
        await respond('',[file('new.md')]);assert(row('new.md'));assert(!row('stale.md'));
        assert(pending.every(item=>item.init.headers['x-math-workspace-token']&&item.init.headers['x-math-workspace-project']),'Every directory read is bound to its project and token.');
        nav.reset();nav.render();const previousMode=pending.find(item=>item.directory===''&&!item.done);assert(previousMode);
        h.app.applyState({...h.app.state,mode:'workspace',definitions:[],symbols:[],labels:{}});
        assert.equal(previousMode.init.signal.aborted,true,'Leaving reading mode cancels its directory jobs even with the same project and token.');
        previousMode.done=true;previousMode.resolve(new Response(JSON.stringify({directory:'',entries:[file('previous-mode.md')]})));await flush();
        assert(!row('previous-mode.md'));assert(!h.find('.reader-reading-tree'),'A late reading result cannot replace workspace navigation.');
        console.log('Reading tree UI: independent lazy expansion, cached reopen, file selection, latest filter, keyboard focus, refresh/retry, localization and stale root/token rejection passed.');
    }finally{nav.reset();h.app.fullSearch?.dispose();h.app.uncommitted?.dispose();h.app.toolbarPanel?.dispose();h.app.toolbarMenu?.dispose();h.restore();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===new URL(import.meta.url).pathname)await testReaderPlainNavigation();
