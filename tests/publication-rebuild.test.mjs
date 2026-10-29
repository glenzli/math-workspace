import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { scopedPublicationFixture } from './publication-scope.test.mjs';
import { buildPublicationFixture } from './publications.test.mjs';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
export async function testPublicationRebuild() {
    const f=await scopedPublicationFixture(); await f.service.save(f.profile,null);
    try{
        const build=await buildPublicationFixture(f), artifact=await f.service.readArtifact('book',build.id,'lean.zip');
        const request={artifact:'lean.zip',packageSha256:digest(artifact.bytes),manifestSha256:build.manifestSha256,timeoutMs:60000};
        const untouched=await fs.readFile(path.join(f.root,'formal/lakefile.toml'));
        const success=await f.service.validatePackage('book',build.id,request);
        assert.equal(success.state,'passed',JSON.stringify(success));assert.equal(success.targets[0].target,'MathWorkspacePublication');assert.equal(success.results[0].exitCode,0);assert(success.results[0].command.includes('--no-cache'));
        assert(success.results[0].output.includes('Theory.Vol1.Main'));assert(success.results[0].output.includes('Shared.Helpers'));
        assert.equal(digest((await f.service.readArtifact('book',build.id,'lean.zip')).bytes),request.packageSha256);
        assert.deepEqual(await fs.readFile(path.join(f.root,'formal/lakefile.toml')),untouched);
        assert.equal(JSON.parse((await f.service.readArtifact('book',build.id,'verification.json')).bytes).packageRebuild.state,'unverified','The independent receipt never rewrites frozen report bytes.');
        await assert.rejects(f.service.validatePackage('book',build.id,{...request,packageSha256:'f'.repeat(64)}),/digest/);
        const timeout=await f.service.validatePackage('book',build.id,{...request,timeoutMs:20});assert.equal(timeout.state,'timed-out',JSON.stringify(timeout));
        const controller=new AbortController();
        const cancelled=await f.service.validatePackage('book',build.id,request,{signal:controller.signal,onProgress:()=>controller.abort()});assert.equal(cancelled.state,'cancelled');
        const preparing=f.service.validatePackage('book',build.id,request);f.service.cancelPackageRebuild('book',build.id,request.manifestSha256);assert.equal((await preparing).state,'cancelled','Cancellation is admitted before asynchronous package preparation finishes.');
        await f.put('formal/Theory/Vol1/Main.lean','import Theory.Shared\ntheorem invalid_publication_fact : 1 = 2 := by decide\n');
        const broken=await buildPublicationFixture(f), badBytes=(await f.service.readArtifact('book',broken.id,'lean.zip')).bytes;
        const failure=await f.service.validatePackage('book',broken.id,{...request,manifestSha256:broken.manifestSha256,packageSha256:digest(badBytes)});
        assert.equal(failure.state,'failed',JSON.stringify(failure));assert.notEqual(failure.results[0].exitCode,0);
        const receipts=await f.service.store.packageRebuilds('book');assert.equal(receipts.length,5);assert(receipts.every(x=>x.state!=='running'));assert(receipts.every(x=>x.locks.length===2));
        const recovered={...success,id:'f'.repeat(32),state:'running',runnerPid:2147483647,finishedAt:undefined};await f.service.store.writePackageRebuild(recovered);
        const receiptPath=path.join(f.store,'package-rebuilds/book',build.id,recovered.id+'.json'), beforeRead=await fs.readFile(receiptPath);
        assert.equal((await f.service.status('book')).packageRebuilds.find(x=>x.id===recovered.id).state,'interrupted');assert.deepEqual(await fs.readFile(receiptPath),beforeRead,'Passive status must not rewrite recovery receipts.');
        const locked=JSON.parse(await fs.readFile(path.join(f.root,'formal/lake-manifest.json'),'utf8'));locked.packages.push({type:'git',name:'external',url:'https://github.com/example/dependency',rev:'a'.repeat(40)});await f.put('formal/lake-manifest.json',JSON.stringify(locked));
        const dependent=await buildPublicationFixture(f), dependentBytes=(await f.service.readArtifact('book',dependent.id,'lean.zip')).bytes;
        const blocked=await f.service.validatePackage('book',dependent.id,{...request,manifestSha256:dependent.manifestSha256,packageSha256:digest(dependentBytes)});assert.equal(blocked.state,'blocked');assert.equal(blocked.results.length,0,'Dependency downloads are opt-in before any build execution.');
        console.log('Frozen package rebuild: real scoped Lean and path-dependency build, actual proof failure, timeout, cancellation, exact digest binding and immutable package/report receipts passed.');
    }finally{await fs.rm(f.root,{recursive:true,force:true});}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await testPublicationRebuild();
