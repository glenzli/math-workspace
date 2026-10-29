import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'), require=createRequire(import.meta.url);

export async function testPdfNotes() {
    const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'math-pdf-notes-'));
    try {
        const bundled=path.join(temporary,'bundle');
        await build({configFile:false,logLevel:'silent',build:{outDir:bundled,emptyOutDir:true,minify:false,
            lib:{entry:path.join(repo,'src/notes/pdf.ts'),formats:['cjs'],fileName:()=> 'notes.cjs'}}});
        const {noteMarkdownForPdf}=require(path.join(bundled,'notes.cjs'));
        const note='> **注（分辨范围）**：只比较 $\\phi_1$ 与 $\\phi_2$。\n>\n> 第二段保持 **强调**、[链接](next.md) 和 `> literal`。\n>\n> $$\n> f(x)=x^2\n> $$\n>\n> - 一项\n> - 另一项\n';
        const result=noteMarkdownForPdf(note);
        assert(result.includes('\\normalfont\\normalsize'));
        assert(result.includes('**注（分辨范围）**：只比较 $\\phi_1$ 与 $\\phi_2$。'));
        assert(result.includes('$$\nf(x)=x^2\n$$'));
        assert(result.includes('第二段保持 **强调**、[链接](next.md) 和 `> literal`。'));
        assert(result.includes('- 一项\n- 另一项'));
        assert(!/\\small|\\footnotesize|\\begin\{(?:quote|minipage)\}/.test(result));
        assert.equal(noteMarkdownForPdf(result),result);
        for(const input of [
            '> An actual quotation.\n>\n> Its second paragraph.',
            '> Note that this is a sentence, not a note declaration.',
            '> Noteworthy: ordinary quoted prose.',
            '> ## Note: a quoted heading',
            '> 引文原文。\n>\n> > **注（引文内部）**：保留嵌套语境。',
            '- Item\n\n  > **Note:** Nested within a list.',
            '````markdown\n```\n> **注（示例）**：literal\n```\n````',
            '    > **注（代码）**：literal',
            '`> **Note:** literal`',
            '正文直接出现注（说明）：保持原样。'
        ]) assert.equal(noteMarkdownForPdf(input),input,input);
        for(const [input,expected] of [
            ['> 注（关于 $f(x)$）：文字','**注（关于 $f(x)$）**：文字'],
            ['> Remark (Title): Body.','**Remark (Title)**: Body.'],
            ['> Note: Body.','**Note**: Body.'],
            ['> **Note:** Body.','**Note:** Body.'],
            ['> __Remark (Title)__: Body.','__Remark (Title)__: Body.'],
            ['> **注（原有标题）**\n> 下一行。','**注（原有标题）**\n下一行。'],
            ['> 注：第一行\n没有引用标记的延续行。','**注**：第一行\n没有引用标记的延续行。']
        ]) assert(noteMarkdownForPdf(input).includes(expected),input);
        const mixed=note+'\n> Ordinary quotation after the note.\n';
        assert(noteMarkdownForPdf(mixed).includes('> Ordinary quotation after the note.'));
        const nested='> **Note:** Parent.\n>\n> > An embedded quotation.\n';
        assert(noteMarkdownForPdf(nested).includes('> An embedded quotation.'));
        const code='> **Note:** Example follows.\n>\n> ```markdown\n> > literal\n> ```\n';
        assert(noteMarkdownForPdf(code).includes('```markdown\n> literal\n```'));

        // Exercise the actual CLI adapter, source preservation, ordinary Markdown and front matter.
        const root=path.join(temporary,'project'), bin=path.join(temporary,'bin');await fs.mkdir(root);await fs.mkdir(bin);
        const put=async(name,text)=>{await fs.mkdir(path.dirname(path.join(root,name)),{recursive:true});await fs.writeFile(path.join(root,name),text);};
        await put('.math-workspace/config.json',JSON.stringify({language:'en',pdf:{toc:false,titlePage:false}}));
        const source='# #h-1111111111111111 Chapter\n\nTheorem #h-aaaaaaaaaaaaaaaa (Fact): True.\n\n> **Note (Boundary)**: See @h-aaaaaaaaaaaaaaaa.\n\n> Ordinary quotation.\n';
        await put('book1/01-one.md',source);await put('compiled.md','# Compiled\n\n'+note+'\n> Ordinary quotation.\n');await put('front.md','> Note (Preface): Front matter body.\n');
        const fake=path.join(bin,'pandoc');
        await fs.writeFile(fake,[
            '#!/usr/bin/env node',
            "const fs=require('node:fs'),path=require('node:path'),args=process.argv.slice(2);",
            "if(args.includes('-t')){const input=fs.readFileSync(0,'utf8');fs.writeFileSync(process.env.SNIPPET_LOG,input);process.stdout.write(input);process.exit(0);}",
            "const input=fs.readFileSync(path.resolve(args[0]),'utf8');fs.writeFileSync(process.env.INPUT_LOG,input);",
            "if(process.env.FAIL_PANDOC)process.exit(1);",
            "fs.writeFileSync(path.resolve(args[args.indexOf('-o')+1]),'%PDF-1.7\\nFAKE\\n');"
        ].join('\n'),{mode:0o755});
        const cli=path.join(repo,'out/cli/math-workspace.js'), inputLog=path.join(temporary,'input.md'), snippetLog=path.join(temporary,'snippet.md');
        const run=(args,extra={})=>spawnSync(process.execPath,[cli,...args],{cwd:root,encoding:'utf8',env:{...process.env,PATH:bin+path.delimiter+process.env.PATH,INPUT_LOG:inputLog,SNIPPET_LOG:snippetLog,...extra}});
        let runResult=run(['render-pdf','compiled.md','--out','rendered.pdf','--no-toc','--front-matter','front.md']);assert.equal(runResult.status,0,runResult.stdout+runResult.stderr);
        assert((await fs.readFile(inputLog,'utf8')).includes('\\begingroup'));
        assert((await fs.readFile(inputLog,'utf8')).includes('> Ordinary quotation.'));
        assert((await fs.readFile(snippetLog,'utf8')).includes('**Note (Preface)**: Front matter body.'));
        assert.equal(await fs.readFile(path.join(root,'compiled.md'),'utf8'),'# Compiled\n\n'+note+'\n> Ordinary quotation.\n');
        runResult=run(['export-pdf','book1','--out','exported.pdf','--md-out','.math-workspace/compiled.md','--keep-md','--no-toc']);assert.equal(runResult.status,0,runResult.stdout+runResult.stderr);
        assert((await fs.readFile(inputLog,'utf8')).includes('**Note (Boundary)**: See Theorem 1.1.'));
        assert((await fs.readFile(path.join(root,'.math-workspace/compiled.md'),'utf8')).includes('> **Note (Boundary)**: See Theorem 1.1.'));
        assert.equal(await fs.readFile(path.join(root,'book1/01-one.md'),'utf8'),source);
        runResult=run(['render-pdf','compiled.md','--out','failed.pdf','--no-toc'],{FAIL_PANDOC:'1'});assert.notEqual(runResult.status,0);assert(!runResult.stdout.includes('OK render-pdf'));
        for(const directory of [root,path.join(root,'.math-workspace')]) assert(!(await fs.readdir(directory)).some(name=>/\.layout-.*\.md$/.test(name)));
        console.log('PDF notes: full-width body typography, bilingual headings, paragraphs/math/lists, quote/code boundaries, CLI/front matter integration and source preservation passed.');
    } finally {await fs.rm(temporary,{recursive:true,force:true});}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) await testPdfNotes();
