import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import {readerToolbarHarness} from './reader-toolbar-menu.test.mjs';
const require=createRequire(import.meta.url),repo=path.resolve(new URL('..',import.meta.url).pathname);
export async function testReaderPublicationStatus(){
    const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'reader-publication-status-'));
    try{
        await build({entryPoints:[repo+'/src/reader/web/reader-publication-status.ts'],outfile:temporary+'/status.cjs',bundle:true,platform:'node',format:'cjs',logLevel:'silent'});
        const {readerPublishedVersion:version,readerPublicationCoverage:coverage,readerPublicationCoverageText:label}=require(temporary+'/status.cjs');
        const first={filePath:'book/vol1/01.md',title:'First chapter',bookKey:'book',volumeKey:'vol1',volumeTitle:'卷 I',kind:'chapter',documentMode:'formal',lifecycle:{stage:'revising',publication:{label:'1.0',contentHash:'a'.repeat(64)},changedSincePublication:true,changedSinceCheckpoint:true}};
        const second={...first,filePath:'book/vol1/02.md',title:'Second chapter',lifecycle:{stage:'draft'}};
        assert.equal(version(first),'v1.0+');assert.equal(version({...first,lifecycle:{...first.lifecycle,stage:'stable'}}),'v1.0+','Confirming stability does not publish updates.');
        assert.equal(version({...first,lifecycle:{...first.lifecycle,changedSincePublication:false}}),'v1.0');
        assert.equal(version({...first,lifecycle:{stage:'stable',checkpoint:{label:'manual RC1'},changedSinceCheckpoint:true}}),'','Manual milestones never become the publication version.');
        assert.equal(label(coverage([first,second]),'zh'),'部分已发布');assert.equal(label(coverage([first,second]),'en'),'Partly published');assert.equal(label(coverage([second]),'zh'),'');
        const heading={...second,filePath:'book/vol1/index.md',kind:'volume'},draft={...second,filePath:'draft.md',documentMode:'draft'};
        assert.equal(label(coverage([heading,first,{...second,lifecycle:first.lifecycle},draft]),'zh'),'已发布');
        const h=await readerToolbarHarness();
        try{
            h.preferences.setLanguage('zh');h.app.state={...h.app.state,pages:[first,second]};h.app.selectedPagePaths=[first.filePath];h.app.page={filePath:first.filePath,page:first,content:'',labels:{}};
            h.app.renderNavigation('First');let badge=h.find('.reader-nav-publication');assert.equal(badge.textContent,'部分已发布','Filtering cannot turn a partly published volume into a fully published one.');assert.match(badge.getAttribute('title'),/1\/2/);
            h.app.renderArticle();const header=h.app.pageTitle.querySelector('.reader-document-status');assert.equal(header.querySelector('.reader-document-checkpoint').textContent,'· v1.0+');assert.doesNotMatch(header.textContent,/有待发布的更新/,'The visible header stays compact.');assert.match(header.getAttribute('aria-label'),/v1.0\+/);
            h.app.openDocumentStage(header);assert.equal(h.find('.reader-document-stage-checkpoint'),null);assert.equal(h.find('.reader-document-stage-clear'),null);
            h.app.toolbarPanel.close();h.preferences.setLanguage('en');h.app.updateToolbarLabels();h.app.renderNavigation('First');badge=h.find('.reader-nav-publication');assert.equal(badge.textContent,'Partly published');
            assert.equal(JSON.stringify(first.lifecycle),JSON.stringify({stage:'revising',publication:{label:'1.0',contentHash:'a'.repeat(64)},changedSincePublication:true,changedSinceCheckpoint:true}));
        }finally{h.app.toolbarPanel.dispose();h.app.toolbarMenu.dispose();h.restore();}
        console.log('Publication UI: published-version plus, stable/revert semantics, honest volume coverage across filtering, bilingual labels and publication-only controls passed.');
    }finally{await fs.rm(temporary,{recursive:true,force:true});}
}
if(process.argv[1]&&path.resolve(process.argv[1])===new URL(import.meta.url).pathname)await testReaderPublicationStatus();
