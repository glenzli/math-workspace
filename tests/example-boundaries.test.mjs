import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

export async function testExampleBoundaries() {
    const core = require(path.join(repo, 'packages/core/out/formal-core.js'));
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'math-example-boundaries-'));
    try {
        const filePath = 'book1/01-examples.md';
        const example = 'h-1111111111111111', counterexample = 'h-2222222222222222';
        const premise = 'h-3333333333333333';
        const source = [
            '# Examples', '',
            `例 #${example}（多段计算）：First paragraph.`, '',
            'Second paragraph.', '', '$$', '1+2=3', '$$', '', '- First case.', '- Second case.', '',
            '````markdown', '```', '<!-- /example -->', '# Literal heading',
            'Counterexample #tmp-literal (Literal): No declaration here.', '```', '````', '',
            '~~~~markdown', '<!-- /example -->', '~~~~', '',
            '    <!-- /example -->', '',
            'Inline `<!-- /example -->` and prose <!-- /example --> stay literal.', '',
            'Proof. The calculation belongs to the example.', '$\\square$', '',
            'Still inside after the square.', '', '<!-- /counterexample -->', '',
            'Final inside.', '', '<!-- /example -->', '',
            `Ordinary prose cites @${premise}.`, '',
            `Proof. External proof cites @${premise}.`, 'QED.', '',
            `Counterexample #${counterexample} (Missing condition): First case.`, '',
            'Second case fails.', '<!-- /counterexample -->', 'Following ordinary prose.', '',
            '## Next heading', '', `Lemma #${premise} (Base): True.`, '', 'Proof. Direct. QED.', ''
        ].join('\n');
        const scan = content => core.scanFormalDocuments([{ filePath, content }], { language: 'en' });
        const state = scan(source), label = state.labels[example];
        assert.match(label.content, /First paragraph\.[\s\S]*Second paragraph[\s\S]*1\+2=3[\s\S]*- Second case/);
        assert.match(label.content, /# Literal heading[\s\S]*Proof\. The calculation[\s\S]*Still inside after the square/);
        assert.match(label.content, /<!-- \/counterexample -->[\s\S]*Final inside\.$/, 'A mismatched ending does not truncate an example.');
        assert.doesNotMatch(label.content, /Ordinary prose cites|External proof|Missing condition/);
        assert.equal(label.endLine, source.split('\n').indexOf('Final inside.'));
        assert.equal(label.proofContent, undefined, 'Proof text after the explicit ending cannot leak into the example contract.');
        assert.match(state.labels[counterexample].content, /First case\.[\s\S]*Second case fails\.$/);
        assert.equal(state.labels[counterexample].endLine, source.split('\n').indexOf('Second case fails.'));
        assert.doesNotMatch(state.labels[counterexample].content, /Following ordinary|\/counterexample/);
        assert.equal(Object.values(state.labels).filter(item => item.type === 'example' || item.type === 'counterexample').length, 2);
        const graph = core.buildDependencyGraph(state, [{ filePath, content: source }]);
        assert.deepEqual(graph.nodes.map(node => node.id), [premise], 'Examples retain their existing non-dependency policy.');
        assert.equal(graph.edges.length, 0);
        assert.equal(graph.ambientReferences.length, 2, 'Following prose references remain outside dependency objects.');
        const legacyRule = scan(source.replace('<!-- /example -->\n\nOrdinary prose cites', '---\n\nOrdinary prose cites')).labels[example];
        assert.equal(legacyRule.content, label.content);
        assert.match(legacyRule.proofContent, /External proof cites/, 'Unmarked legacy proof attachment remains unchanged.');

        for (const [ending, expected] of [
            ['', /Ordinary body\.$/],
            ['\n## Heading\nHeading body.', /Ordinary body\.$/],
            [`\nLemma #${premise} (Next): Statement.`, /Ordinary body\.$/],
            ['\n---\nAfter the rule.', /Ordinary body\.$/],
            ['\n***\nAfter the rule.', /Ordinary body\.$/],
            ['\n___\nAfter the rule.', /Ordinary body\.$/]
        ]) {
            const old = scan(`Example #${example} (Legacy): Body.\n\n$\\square$\n\nOrdinary body.${ending}`).labels[example];
            assert.match(old.content, expected, 'Unmarked documents keep their old boundaries, including content after squares.');
        }
        const simple = `# Examples\n\nExample #${example} (Calculation): First.\n\nLast.\n<!-- /example -->\nAfter example.\n\nCounterexample #${counterexample} (Failure): False.\n<!-- /counterexample -->\nAfter counterexample.\n`;
        for (const input of [simple, simple.replaceAll('\n', '\r\n')]) {
            const hidden = core.stripExampleEndMarkers(input);
            assert.doesNotMatch(hidden, /<!--/);
            assert.equal(hidden.split(/\r?\n/).length, input.split(/\r?\n/).length, 'Hiding markers preserves source line coordinates.');
        }
        for (const literal of ['    <!-- /example -->', '\t<!-- /example -->', 'Text <!-- /example -->', '`<!-- /example -->`', '```md\n<!-- /example -->\n```', '~~~~md\n<!-- /counterexample -->\n~~~~']) {
            assert.equal(core.stripExampleEndMarkers(literal), literal);
        }
        assert.equal(core.stripExampleEndMarkers('    - ```markdown\n      <!-- /example -->\n\n<!-- /example -->'), '    - ```markdown\n      <!-- /example -->\n\n', 'Indented code cannot leave a list fence open across a dedent.');
        const listFences = [
            ['- ```markdown', '  ', '```', 'example'],
            ['1. ```markdown', '   ', '```', 'counterexample'],
            ['- - ~~~~markdown', '    ', '~~~~', 'example'],
            ['    ```markdown', '    ', '', 'example'],
            ['\t```markdown', '\t', '', 'counterexample']
        ].map(([opening, indent, closing, kind]) => {
            const declaration = kind === 'example' ? '例' : 'Counterexample';
            const code = [opening, `${indent}<!-- /${kind} -->`, ...(closing ? [`${indent}- ${closing}`, `${indent}${closing}`] : [])].join('\n');
            const input = `${declaration} #${example} (Literal code): First.\n\n${code}\n\nStill inside.\n\n<!-- /${kind} -->\n\nOutside.\n\nLemma #${premise} (After code): True.\n`;
            const scanned = scan(input);
            assert.match(scanned.labels[example].content, /Still inside\.$/, 'A list-contained code marker cannot end recall.');
            assert.doesNotMatch(scanned.labels[example].content, /Outside/);
            assert.equal(scanned.labels[premise].type, 'lemma', 'Closing a list-contained fence cannot hide later formal objects.');
            const hidden = core.stripExampleEndMarkers(input);
            assert(hidden.includes(`${indent}<!-- /${kind} -->`), 'The literal code marker survives.');
            assert(!hidden.includes(`\n<!-- /${kind} -->`), 'The real top-level ending is hidden.');
            return { input, kind, indent };
        });

        const bundle = path.join(temporary, 'bundle');
        await build({ entryPoints: { renderer: path.join(repo, 'src/reader/web/formal-renderer.ts'), contracts: path.join(repo, 'src/lean/lean-state.ts') },
            outdir: bundle, outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent', tsconfig: path.join(repo, 'tsconfig.cli.json') });
        const renderer = require(path.join(bundle, 'renderer.cjs'));
        const options = { currentFilePath: filePath, labels: state.labels, pages: [], language: 'en' };
        for (const [markdown, render] of [
            [renderer.createFormalRenderer(), renderer.renderFormalDocument],
            [renderer.createReadingRenderer(), renderer.renderReadingDocument]
        ]) {
            const html = render(markdown, simple, options).html;
            assert.doesNotMatch(html, /<!--|&lt;!--|<hr|\/example|\/counterexample/);
            assert.match(html, /After example\.[\s\S]*After counterexample\./);
            assert.match(html, new RegExp(`data-source-start-line="${simple.split('\n').indexOf('After counterexample.') + 1}"`));
            const literalHtml = render(markdown, '```markdown\n<!-- /example -->\n```\n\n    <!-- /counterexample -->', options).html;
            assert.match(literalHtml, /&lt;!-- \/example --&gt;/);
            assert.match(literalHtml, /&lt;!-- \/counterexample --&gt;/);
            for (const { input, kind } of listFences) {
                const listed = render(markdown, input, options).html;
                assert.match(listed, new RegExp(`&lt;!-- /${kind} --&gt;`));
                assert.doesNotMatch(listed.replace(/<pre\b[^]*?<\/pre>/g, ''), /\/example|\/counterexample/, 'Only the fenced literal is visible.');
                assert.match(listed, /Still inside\.[^]*Outside\./);
            }
        }
        const recallHtml = renderer.renderFormalMarkdown(renderer.createFormalRenderer(), label.content, options);
        assert.match(recallHtml, /Final inside\./);
        assert.doesNotMatch(recallHtml, /External proof|Ordinary prose cites/);

        const { captureLeanContracts } = require(path.join(bundle, 'contracts.cjs'));
        const index = { anchors: { [example]: { declarations: [] }, [counterexample]: { declarations: [] } } };
        const contracts = content => captureLeanContracts(index, scan(content).labels).anchors;
        assert.deepEqual(contracts(source), contracts(source.replace('Ordinary prose cites', 'Changed surrounding prose cites').replace('External proof cites', 'Changed external proof cites')));
        assert.notEqual(contracts(source)[example].formalFingerprint, contracts(source.replace('Final inside.', 'Changed inside.'))[example].formalFingerprint);
        assert.deepEqual(contracts(simple), contracts(simple.replace('<!-- /example -->', '---').replace('<!-- /counterexample -->', '---')), 'Replacing a visible rule with a hidden ending preserves the extracted contracts.');

        const project = path.join(temporary, 'project'), bin = path.join(temporary, 'bin');
        await fs.mkdir(path.join(project, 'book1'), { recursive: true }); await fs.mkdir(bin);
        await fs.mkdir(path.join(project, '.math-workspace'));
        await fs.writeFile(path.join(project, '.math-workspace/config.json'), JSON.stringify({ language: 'en', pdf: { titlePage: false } }));
        await fs.writeFile(path.join(project, filePath), simple);
        const cli = path.join(repo, 'out/cli/math-workspace.js');
        const run = args => {
            const result = spawnSync(process.execPath, [cli, ...args], { cwd: project, encoding: 'utf8', env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH } });
            assert.equal(result.status, 0, result.stdout + result.stderr);
        };
        run(['export-md', 'book1', '--out', 'compiled.md']);
        run(['export-md-split', 'book1', '--out', 'dist/split']);
        for (const file of ['compiled.md', 'dist/split/' + filePath]) {
            const compiled = await fs.readFile(path.join(project, file), 'utf8');
            assert.doesNotMatch(compiled, /<!--|<hr|^---$/m);
            assert.match(compiled, /Example 1\.1[\s\S]*After example\.[\s\S]*Counterexample 1\.2[\s\S]*After counterexample\./);
        }
        // Capture the real PDF adapter input; no TeX installation is needed for this contract.
        const log = path.join(temporary, 'pandoc-input.md');
        await fs.writeFile(path.join(bin, 'pandoc'), [
            '#!/usr/bin/env node', "const fs=require('node:fs'),a=process.argv.slice(2);",
            `fs.copyFileSync(a[0],${JSON.stringify(log)});`, "fs.writeFileSync(a[a.indexOf('-o')+1],'%PDF-1.7\\nfixture');"
        ].join('\n'), { mode: 0o755 });
        run(['export-pdf', 'book1', '--out', 'exported.pdf', '--no-toc']);
        assert.doesNotMatch(await fs.readFile(log, 'utf8'), /<!--|\/example|\/counterexample/);
        run(['render-pdf', filePath, '--out', 'rendered.pdf', '--no-toc']);
        assert.doesNotMatch(await fs.readFile(log, 'utf8'), /<!--|\/example|\/counterexample/);
        assert.equal(await fs.readFile(path.join(project, filePath), 'utf8'), simple, 'Reading and exporting never rewrite source.');
        await fs.writeFile(path.join(project, filePath), source);
        run(['export-md', 'book1', '--out', 'literal.md']);
        const literalExport = await fs.readFile(path.join(project, 'literal.md'), 'utf8');
        assert.match(literalExport, /````markdown\n```\n<!-- \/example -->/);
        assert.match(literalExport, /~~~~markdown\n<!-- \/example -->\n~~~~/);
        assert.match(literalExport, /    <!-- \/example -->/);
        assert.match(literalExport, /prose <!-- \/example --> stay literal/);
        assert.match(literalExport, /Final inside\.\n\n\n\nOrdinary prose cites/);
        for (const { input, kind, indent } of listFences) {
            await fs.writeFile(path.join(project, filePath), input);
            run(['export-md', 'book1', '--out', 'list.md']);
            const listed = await fs.readFile(path.join(project, 'list.md'), 'utf8');
            assert(listed.includes(`${indent}<!-- /${kind} -->`));
            assert(!listed.includes(`\n<!-- /${kind} -->`));
            assert.match(listed, /Still inside\.[^]*Outside\.[^]*Lemma 1\.1/);
        }
        assert.match(core.renderAgentGuide(state), /<!-- \/example -->[\s\S]*Visible rules are optional/);
    } finally { await fs.rm(temporary, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await testExampleBoundaries();
