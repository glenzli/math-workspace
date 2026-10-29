import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { publicationFixture, buildPublicationFixture } from './publications.test.mjs';
export async function scopedPublicationFixture() {
    const f = await publicationFixture();
    await f.put('.math-workspace/config.json', JSON.stringify({ language:'en', lean:{projects:[{key:'formal',root:'formal',sourceRoots:['Theory'],target:'Theory'}]} }));
    await f.put('formal/lean-toolchain', 'leanprover/lean4:v4.35.0\n');
    await f.put('formal/lakefile.toml', 'name = "formal"\ndefaultTargets = ["Theory"]\n\n[leanOptions]\nautoImplicit = false\n\n[[require]]\nname = "shared"\npath = "../shared"\n\n[[lean_lib]]\nname = "Theory"\n');
    await f.put('formal/lake-manifest.json', JSON.stringify({version:'1.3.0',name:'formal',lakeDir:'.lake',packagesDir:'.lake/packages',packages:[{type:'path',name:'shared',dir:'../shared',manifestFile:'lake-manifest.json',configFile:'lakefile.toml',inherited:false}]}));
    await f.put('formal/Theory.lean', 'import Theory.Vol1.Main\nimport Theory.Vol2.Secret\n');
    await f.put('formal/Theory/Vol1/Main.lean', '/- outer /- import Hidden.Secret -/ comment -/\nimport Theory.Shared\nimport Shared.Helpers\npublic def quote : Char := \'"\'\ntheorem publication_fact : sharedValue + dependencyValue = 3 := by decide\n');
    await f.put('formal/Theory/Shared.lean', 'def sharedValue : Nat := 1\n');
    await f.put('formal/Theory/Vol2/Secret.lean', 'def PRIVATE_VOLUME_TWO_SOURCE : Nat := 999\n');
    await f.put('formal/.lake/build/private.lean', 'PRIVATE_BUILD_CACHE\n');
    await f.put('shared/lean-toolchain', 'leanprover/lean4:v4.35.0\n');
    await f.put('shared/lakefile.toml', 'name = "shared"\n[[lean_lib]]\nname = "Shared"\n');
    await f.put('shared/lake-manifest.json', JSON.stringify({version:'1.3.0',name:'shared',lakeDir:'.lake',packagesDir:'.lake/packages',packages:[]}));
    await f.put('shared/Shared.lean', 'import Shared.Helpers\nimport Shared.Private\n');
    await f.put('shared/Shared/Helpers.lean', 'def dependencyValue : Nat := 2\n');
    await f.put('shared/Shared/Private.lean', 'def PRIVATE_DEPENDENCY_SOURCE : Nat := 123\n');
    f.profile.chapters = ['book1/01-one.md'];
    f.profile.delivery = { leanProjects:['formal'], leanScopes:{ formal:{ modules:['Theory.Vol1.Main'], allowedPaths:['formal/Theory/Vol1','formal/Theory/Shared.lean','shared/Shared/Helpers.lean'], externalModules:[] } } };
    return f;
}
export async function testPublicationScope() {
    const f = await scopedPublicationFixture(); let output;
    try {
        await f.put('book1/01-one.md', '# #h-1111111111111111 One\n\nTheorem #h-aaaaaaaaaaaaaaaa (One): True.\n\n[![Interactive](images/plot.png)](images/demo.html "交互图")\n\n<img src="images/plot.png" alt="HTML poster">\n\n[<img src="images/plot.png" alt="Linked HTML poster">](images/plot.png)\n');
        await f.put('book1/images/demo.html', '<!doctype html><html><body><svg><circle r="3"/></svg><script>const ready=true;</script></body></html>');
        const plan = await f.service.plan(f.profile);
        assert.deepEqual(plan.delivery.lean[0].modules, ['Shared.Helpers','Theory.Shared','Theory.Vol1.Main']);
        assert.equal(plan.delivery.lean[0].target, 'MathWorkspacePublication');
        const names = plan.delivery.files.map(x=>x.path);
        assert(names.includes('shared/Shared/Helpers.lean'));assert(names.includes('book1/images/demo.html'));
        assert(!names.some(x=>/Vol2|\.lake|Shared\/Private|Theory\.lean$/.test(x)));
        const build=await buildPublicationFixture(f), source=await f.service.readArtifact('book',build.id,'source.zip');
        assert(!source.bytes.includes(Buffer.from('PRIVATE_VOLUME_TWO_SOURCE')));assert(!source.bytes.includes(Buffer.from('PRIVATE_DEPENDENCY_SOURCE')));assert(!source.bytes.includes(Buffer.from('PRIVATE_BUILD_CACHE')));
        output=await fs.mkdtemp(path.join(os.tmpdir(),'publication-scope-extract-'));await fs.writeFile(path.join(output,'source.zip'),source.bytes);
        const result=spawnSync('unzip',['-qq','source.zip','-d','source'],{cwd:output,encoding:'utf8'});assert.equal(result.status,0,result.stderr);
        const compiled=await fs.readFile(path.join(output,'source/compiled.md'),'utf8');assert(!compiled.includes('demo.html'));assert.match(compiled,/<img src="book1\/images\/plot.png"/);
        const config=await fs.readFile(path.join(output,'source/formal/lakefile.toml'),'utf8');assert.match(config,/autoImplicit = false/);assert.match(config,/globs = \["Theory.Shared","Theory.Vol1.Main"\]/);
        const before=await fs.readFile(path.join(f.root,'formal/lakefile.toml'),'utf8');assert.match(before,/defaultTargets = \["Theory"\]/);assert(!before.includes('MathWorkspacePublication'));
        await f.put('formal/Theory/Vol1/Main.lean','import Theory.Vol2.Secret\ntheorem fact : True := by trivial\n');await assert.rejects(f.service.plan(f.profile),/scope excludes.*Theory.Vol2.Secret/);
        await f.put('formal/Theory/Vol1/Main.lean','import Missing.Local\n');await assert.rejects(f.service.plan(f.profile),/Unresolved Lean module/);
        await f.put('book1/images/demo.html','<script src="remote.js"></script>');await assert.rejects(f.service.plan(f.profile),/self-contained/);
        console.log('Scoped publication: module/import closure, explicit boundary rejection, scoped Lake entry, cross-directory HTML/static media, and source/cache non-disclosure passed.');
    }finally{await fs.rm(f.root,{recursive:true,force:true});if(output)await fs.rm(output,{recursive:true,force:true});}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await testPublicationScope();
