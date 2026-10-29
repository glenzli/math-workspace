import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
const require=createRequire(import.meta.url),repo=path.resolve(new URL('..',import.meta.url).pathname);

export async function testReaderThreadContext(){
    const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'reader-thread-context-'));
    const child=require('node:child_process'),originalSpawn=child.spawn,originalCommand=process.env.CODEX_CLI_PATH,originalResources=process.env.CODEX_ELECTRON_RESOURCES_PATH;
    let mode='valid',cwd=temporary+'/会话 目录',calls=[];const children=[];
    try{
        await fs.mkdir(cwd);await fs.mkdir(temporary+'/other');
        const fixture=temporary+'/codex.mjs',trace=temporary+'/calls.jsonl';
        await fs.writeFile(fixture,`
import readline from 'node:readline';
import fs from 'node:fs';
const mode=process.env.FIXTURE_MODE;
const write=value=>{const raw=Buffer.from(JSON.stringify(value)+'\\n'),unicode=raw.findIndex(byte=>byte>=0xc0),cut=unicode<0?17:unicode+1;process.stdout.write(raw.subarray(0,cut));setTimeout(()=>process.stdout.write(raw.subarray(cut)),1);};
const input=readline.createInterface({input:process.stdin});
input.on('line',line=>{
 const message=JSON.parse(line);fs.appendFileSync(process.env.FIXTURE_TRACE,JSON.stringify(message)+'\\n');
 if(message.method==='initialize'){
  if(mode==='timeout')return;
  if(mode==='exit'){process.exit(0);return;}
  if(mode==='malformed'){process.stdout.write('not-json\\n');return;}
  if(mode==='oversize'){process.stdout.write('x'.repeat(1024*1024+1));return;}
  if(mode==='initialize-error'){write({id:0,error:{code:-1,message:'Unsupported'}});return;}
  write({id:0,result:{userAgent:'fixture'}});return;
 }
 if(message.method==='thread/read'){
  if(mode==='read-error'){write({id:1,error:{code:-1,message:'Unknown thread'}});return;}
  if(mode==='wrong-response'){write({id:99,result:{thread:{id:message.params.threadId,cwd:process.env.FIXTURE_CWD}}});return;}
  let cwd=process.env.FIXTURE_CWD;
  if(mode==='relative')cwd='relative';
  if(mode==='missing-directory')cwd+='/missing';
  if(mode==='control-path')cwd+='\\u0000';
  write({id:1,result:{thread:{id:mode==='wrong-thread'?'other-thread':message.params.threadId,cwd}}});
 }
});
`);
        await build({entryPoints:[repo+'/src/codex/thread-context.ts'],outfile:temporary+'/context.cjs',bundle:true,platform:'node',format:'cjs',logLevel:'silent'});
        process.env.CODEX_CLI_PATH=temporary+'/chosen codex';
        child.spawn=(command,args,options)=>{
            calls.push({command,args,options});
            const process=mode==='spawn-error'?originalSpawn(temporary+'/missing-command',[],options):originalSpawn(globalThis.process.execPath,[fixture],{...options,env:{...globalThis.process.env,FIXTURE_MODE:mode,FIXTURE_CWD:cwd,FIXTURE_TRACE:trace}});
            children.push(process);return process;
        };
        const {readCodexThreadDirectory:read}=require(temporary+'/context.cjs');
        for(const metadata of [undefined,{}, {cwd}, {'x-codex-turn-metadata':{turn_id:'turn-a'}}])assert.deepEqual(await read(metadata),{present:false});
        for(const metadata of [{thread_id:''},{threadId:'../wrong'},{threadId:'thread-a',thread_id:'thread-b'},{thread:{id:12}}])assert.deepEqual(await read(metadata),{present:true});
        assert.equal(calls.length,0,'Missing, malformed or conflicting thread identities never spawn a process or use process.cwd().');
        for(const metadata of [
            {thread_id:'thread-a'}, {'openai/threadId':'thread-a'}, {threadId:'thread-a'},
            {'x-codex-turn-metadata':{thread_id:'thread-a',turn_id:'turn-a'}},
            {'x-codex-turn-metadata':JSON.stringify({thread_id:'thread-a'})}, {thread:{id:'thread-a'}},
            {thread_id:'thread-a',threadId:'thread-a'}
        ])assert.deepEqual(await read(metadata),{present:true,directory:cwd});
        assert(calls.every(call=>call.command===process.env.CODEX_CLI_PATH));
        assert(calls.every(call=>JSON.stringify(call.args)===JSON.stringify(['app-server','--stdio'])&&call.options.shell===false));
        cwd=temporary+'/other';assert.equal((await read({thread_id:'thread-a'})).directory,cwd,'A later open reads the current directory again, without a stale per-thread cache.');
        const resources=temporary+'/resources',bundled=path.join(resources,'codex-cli','bin',process.platform==='win32'?'codex.exe':'codex');
        await fs.mkdir(path.dirname(bundled),{recursive:true});await fs.writeFile(bundled,'fixture');
        delete process.env.CODEX_CLI_PATH;process.env.CODEX_ELECTRON_RESOURCES_PATH=resources;
        assert.equal((await read({thread_id:'thread-a'})).directory,cwd);assert.equal(calls.at(-1).command,bundled,'A desktop-provided CLI is usable without a global CLI installation.');
        process.env.CODEX_CLI_PATH=temporary+'/chosen codex';
        for(mode of ['spawn-error','exit','malformed','oversize','initialize-error','read-error','wrong-thread','relative','missing-directory','control-path','wrong-response','timeout']){
            const result=await read({thread_id:'thread-a'},{timeoutMs:mode==='timeout'||mode==='wrong-response'?150:2000});
            assert.deepEqual(result,{present:true},mode+' resolves to the chooser, never another project');
        }
        const abort=new AbortController();abort.abort();const count=calls.length;
        assert.deepEqual(await read({thread_id:'thread-a'},{signal:abort.signal}),{present:true});assert.equal(calls.length,count);
        mode='timeout';const inFlight=new AbortController();const pending=read({thread_id:'thread-a'},{signal:inFlight.signal});setTimeout(()=>inFlight.abort(),80);
        assert.deepEqual(await pending,{present:true},'Cancelled opens dispose their metadata reader.');
        const messages=(await fs.readFile(trace,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
        assert(messages.every(m=>['initialize','initialized','thread/read'].includes(m.method)),'Directory lookup never creates/resumes a thread, starts a turn, or runs a model.');
        assert(messages.filter(m=>m.method==='thread/read').every(m=>m.params.includeTurns===false&&m.params.threadId==='thread-a'));
        await new Promise(resolve=>setTimeout(resolve,100));
        assert(children.every(child=>child.exitCode!==null||child.signalCode!==null||!child.pid),'Every metadata process is disposed.');
        console.log('Reader thread context: host identity aliases, exact cwd, changed directories, split UTF-8, bounded errors/timeout/cancellation and read-only API process lifecycle passed.');
    }finally{
        child.spawn=originalSpawn;if(originalCommand===undefined)delete process.env.CODEX_CLI_PATH;else process.env.CODEX_CLI_PATH=originalCommand;
        if(originalResources===undefined)delete process.env.CODEX_ELECTRON_RESOURCES_PATH;else process.env.CODEX_ELECTRON_RESOURCES_PATH=originalResources;
        for(const child of children)if(child.pid&&child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
        await fs.rm(temporary,{recursive:true,force:true});
    }
}
if(process.argv[1]&&path.resolve(process.argv[1])===new URL(import.meta.url).pathname)await testReaderThreadContext();
