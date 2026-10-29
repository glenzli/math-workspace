import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {publicationFixture,buildPublicationFixture,reservePublicationFixture} from './publications.test.mjs';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export async function testPublicationCoverDoi() {
    let f=await publicationFixture(),output;
    try {
        f.profile.cover={showVersion:true};f.profile.delivery={};f.profile.doi={versionDoi:'10.1234/exact-edition',conceptDoi:'10.1234/all-versions'};
        const art=Buffer.from('ADOPTED COVER BYTES');await f.put('assets/cover.png',art);
        await f.put('.math-workspace/config.json',JSON.stringify({language:'en',pdf:{coverImage:'assets/cover.png'}}));
        const inspection=await f.service.inspect();assert.equal(inspection.defaultProfile.cover.image,'assets/cover.png');
        let plan=await f.service.plan(f.profile);assert.equal(plan.profile.cover.image,'assets/cover.png');
        assert.equal(plan.delivery.files.find(file=>file.path==='assets/cover.png').sha256,hash(art));
        const override=await f.service.plan({...f.profile,cover:{image:'cover.png'}});assert.equal(override.profile.cover.image,'cover.png');
        const textOnly=await f.service.plan({...f.profile,cover:{image:''}});assert.equal(textOnly.profile.cover.image,'');assert(!textOnly.inputs.some(file=>file.path==='assets/cover.png'));
        const build=await buildPublicationFixture(f);assert(f.rendered[0].args.includes('--cover-style=simple'));assert(f.rendered[0].args.includes('--cover-image=assets/cover.png'));
        assert(f.rendered[0].args.includes('--doi=10.1234/exact-edition'));assert(f.rendered[0].args.includes('--work-doi=10.1234/all-versions'));
        const citation=JSON.parse((await f.service.readArtifact('book',build.id,'citation.json')).bytes);assert.equal(citation.DOI,'10.1234/exact-edition');assert.equal(citation.conceptDOI,'10.1234/all-versions');
        const cff=(await f.service.readArtifact('book',build.id,'CITATION.cff')).bytes.toString();assert.match(cff,/^doi: "10.1234\/exact-edition"$/m);assert.match(cff,/identifiers:\n  - type: doi\n    value: "10.1234\/all-versions"/);
        output=await fs.mkdtemp(path.join(os.tmpdir(),'publication-cover-package-'));await fs.writeFile(path.join(output,'source.zip'),(await f.service.readArtifact('book',build.id,'source.zip')).bytes);
        const unzip=spawnSync('unzip',['-qq','source.zip','-d','files'],{cwd:output,encoding:'utf8'});assert.equal(unzip.status,0,unzip.stderr);
        assert.equal(hash(await fs.readFile(path.join(output,'files/assets/cover.png'))),hash(art));
        const identity=JSON.parse(await fs.readFile(path.join(output,'files/PUBLICATION.json'),'utf8'));assert.equal(identity.doi,'10.1234/exact-edition');assert.equal(identity.conceptDoi,'10.1234/all-versions');
        assert((await fs.readFile(path.join(output,'files/build-pdf.mjs'),'utf8')).includes('--cover-image=assets/cover.png'));
        await f.put('assets/cover.png','');await assert.rejects(f.service.plan(f.profile),/Empty resource/);
        await fs.rm(path.join(f.root,'assets/cover.png'));await fs.symlink('../cover.png',path.join(f.root,'assets/cover.png'));await assert.rejects(f.service.plan(f.profile),/symbolic/);
        await fs.rm(path.join(f.root,'assets/cover.png'));await assert.rejects(f.service.plan(f.profile),/ENOENT/);
        await assert.rejects(f.service.plan({...f.profile,cover:{image:'../outside.png'}}),/paths/);
        await assert.rejects(f.service.plan({...f.profile,cover:{image:'assets/cover.svg'}}),/PNG, JPEG or PDF/);
        await f.put('assets/cover.png',art);assert.equal(hash(await fs.readFile(path.join(f.root,'assets/cover.png'))),hash(art));
        assert.equal(f.remote.calls.length,0,'Cover and manually entered DOI inspection/builds contact no provider.');
    }finally{await fs.rm(f.root,{recursive:true,force:true});if(output)await fs.rm(output,{recursive:true,force:true});}

    // Provider operations here use only the in-process mock. Native parent PIDs must survive
    // compatibility responses that omit conceptdoi, without ever guessing a DOI from a record id.
    let conflicting=false;
    f=await publicationFixture({serviceOptions:{fetch:async(url,options)=>{
        const response=await f.remote.fetch(url,options),record=await response.json();
        const native=/\/api\/records\/\d+\/draft(?:\/pids\/doi)?$/.test(new URL(url).pathname);
        if(native)record.parent={id:'100',pids:{doi:{identifier:'10.5072/zenodo.100'}}};
        else if(record&&typeof record==='object') {delete record.conceptdoi;delete record.conceptrecid;if(conflicting)record.conceptdoi='10.5072/zenodo.999';}
        return {...response,json:async()=>record};
    }}});
    try {
        const reserved=await reservePublicationFixture(f);assert.equal(reserved.conceptDoi,'10.5072/zenodo.100');assert.equal(reserved.conceptRecordId,'100');
        const build=await buildPublicationFixture(f),review={pdfSha256:build.pdfSha256,remoteRevision:reserved.revision};
        const upload=await f.service.reviewUpload('book',build.id,review);
        const uploaded=await f.service.upload('book',build.id,{...review,uploadFingerprint:upload.fingerprint});
        const published=await f.service.publish('book',build.id,{pdfSha256:build.pdfSha256,remoteRevision:uploaded.revision,recordId:uploaded.draftId});
        const old=structuredClone(f.remote.records.get(published.recordId));
        f.profile.version='0.2.0';f.profile.doi={conceptDoi:published.conceptDoi};const saved=await f.service.save(f.profile,1);
        const next=await f.service.reserveDoi('book',saved.revision,{mode:'new-version',expectedRecordId:published.recordId});
        assert.equal(next.conceptDoi,published.conceptDoi);assert.notEqual(next.versionDoi,published.versionDoi);assert.deepEqual(f.remote.records.get(published.recordId),old);
        assert.equal((await f.service.plan(f.profile)).doi.conceptDoi,'10.5072/zenodo.100');
        conflicting=true;await assert.rejects(f.service.reserveDoi('book',saved.revision),/conflicting native and compatibility concept/);
    }finally{await fs.rm(f.root,{recursive:true,force:true});}
    console.log('Publication covers and Concept DOI: explicit/default/text-only cover, scoped bytes, centered rebuild args, dual-DOI public metadata, native parent PID, version continuity and conflict rejection passed.');
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await testPublicationCoverDoi();
