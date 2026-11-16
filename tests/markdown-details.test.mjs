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

export async function testMarkdownDetails() {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'math-markdown-details-'));
    try {
        await build({ entryPoints: { renderer: path.join(repo, 'src/reader/web/formal-renderer.ts'), details: path.join(repo, 'src/markdown/details.ts') },
            outdir: temporary, outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
        const renderer = require(path.join(temporary, 'renderer.cjs'));
        const { detailsMarkdownForPdf } = require(path.join(temporary, 'details.cjs'));
        const core = require(path.join(repo, 'packages/core/out/formal-core.js'));
        const renderOptions = source => {
            const filePath = 'book1/01-details.md';
            const state = core.scanFormalDocuments([{ filePath, content: source }], { language: 'en' });
            return { currentFilePath: filePath, language: 'en', pages: state.pages, labels: Object.fromEntries(
                state.definitions.filter(def => def.id).map(def => [def.id, { ...def.label, display: core.displayLabel(def, state.config) }])) };
        };
        const id = 'h-1111111111111111';
        const source = [
            '# Disclosures', '', '<details open="false" onclick="alert(1)">', '<summary>证明 **要点** $a$</summary>', '',
            `Lemma #${id} (Inside): Claim.`, '', `See @${id}.`, '', '$$', 'a^2', '$$', '',
            '<details> <summary>', 'Nested `title`', '</summary>', '', '- First.', '- Second.', '',
            '````markdown', '<details>', '<summary>Literal</summary>', '</details>', '````', '', '</details>', '</details>', '',
            'After **outside**.', ''
        ].join('\n');
        const options = renderOptions(source);
        for (const [create, render] of [[renderer.createReadingRenderer, renderer.renderReadingDocument], [renderer.createFormalRenderer, renderer.renderFormalDocument]]) {
            const markdown = create(), rendered = render(markdown, source, options), html = rendered.html;
            assert.equal(markdown.options.html, false, 'Disclosure support keeps arbitrary HTML disabled.');
            assert.equal((html.match(/<details\b/g) || []).length, 2);
            assert.equal((html.match(/<\/details>/g) || []).length, 2);
            assert.match(html, /<details class="reader-details" open data-source-start-line="3"/);
            assert.doesNotMatch(html, /onclick=/);
            assert.match(html, /<summary[^>]*>证明 <strong>要点<\/strong>/);
            assert.match(html, /<summary[^>]*>Nested <code>title<\/code><\/summary>/);
            assert.match(html, /<li[^>]*>First\./);
            assert.match(html, /&lt;details&gt;/);
            assert.match(html, /<\/details>\s*<\/details>\s*<p[^>]*>After <strong>outside<\/strong>/);
            const formula = rendered.formulas.find(formula => formula.display);
            assert.equal(formula.latex.trim(), 'a^2');
            assert.equal(formula.sourceStartLine, 10);
            if (create === renderer.createFormalRenderer) {
                assert.match(html, new RegExp(`id="formal-${id}"`));
                assert.match(html, /data-source-start-line="6"/);
                assert.match(html, /class="formal-reference"/);
                assert.match(html, /Lemma 1\.1/);
            }
            for (const input of [
                '<details><summary>Compact</summary></details>',
                '> <details>\n> <summary>Quoted</summary>\n>\n> **Body**\n> </details>',
                '- <details>\n  <summary>Listed</summary>\n\n  **Body**\n\n  </details>',
                '<details data-label="open">\nBody\n</details>'
            ]) {
                const result = render(markdown, input, options).html;
                assert.match(result, /<details class="reader-details" data-source/);
                assert.match(result, /<\/details>/);
                assert.doesNotMatch(result, /<details[^>]*\bopen(?:\s|>)/);
            }
            for (const input of ['</details>', '<details>\nUnclosed.', '<summary>Orphan</summary>']) {
                const result = render(markdown, input, options).html;
                assert.doesNotMatch(result, /<(?:details|summary)\b/);
                assert.match(result, /&lt;/);
            }
            const unclosedSummary = render(markdown, '<details>\n<summary>Unclosed\n</details>\n\nAfter.', options).html;
            assert.doesNotMatch(unclosedSummary, /<summary\b/);
            assert.match(unclosedSummary, /&lt;summary&gt;Unclosed/);
            assert.match(unclosedSummary, /<\/details>\s*<p[^>]*>After\./);
            for (const input of ['`<details>`', '    <details>\n    <summary>Code</summary>\n    </details>', '~~~html\n<details>\n</details>\n~~~']) {
                assert.doesNotMatch(render(markdown, input, options).html, /<details\b/);
                assert.equal(detailsMarkdownForPdf(input), input);
            }
            const unsafe = render(markdown, '<details onToggle="bad()">\n<summary style="color:red">Title</summary>\n\n<script>bad()</script>\n</details>', options).html;
            assert.match(unsafe, /<details class="reader-details"/);
            assert.doesNotMatch(unsafe, /onToggle=|style=|<script>/i);
            assert.match(unsafe, /&lt;script&gt;/);
            const acrossItems = render(markdown, '- <details>\n- </details>', options).html;
            assert.doesNotMatch(acrossItems, /<details\b/, 'Disclosure tags cannot cross Markdown container boundaries.');
        }

        const exercise = `# Tasks\n\n<details>\n<summary>Task</summary>\n\nExercise #${id} (Question): Show something.\n\nHint: Use X.\n\n</details>\n\nOutside prose.\n`;
        const exerciseHtml = renderer.renderFormalDocument(renderer.createFormalRenderer(), exercise, renderOptions(exercise)).html;
        assert.match(exerciseHtml, /data-exercise-support="hint"/);
        assert.match(exerciseHtml, /Hint: Use X\.<\/p>\s*<\/details>\s*<\/details>\s*<p[^>]*>Outside prose\./,
            'An automatic hint ends before its enclosing authored disclosure, leaving outside prose visible.');
        const nextObject = `# Tasks\n\nExercise #${id} (Question): Show something.\n\nHint: Use X.\n\n<details>\n<summary>Another object</summary>\n\nLemma #h-2222222222222222 (Next): True.\n\n</details>\n`;
        const nextHtml = renderer.renderFormalDocument(renderer.createFormalRenderer(), nextObject, renderOptions(nextObject)).html;
        assert.match(nextHtml, /Hint: Use X\.<\/p>\s*<\/details>\s*<details class="reader-details"/,
            'An automatic hint cannot close inside a later authored disclosure.');

        const expanded = detailsMarkdownForPdf(source);
        assert.match(expanded, /证明 \*\*要点\*\* \$a\$/);
        assert.match(expanded, /Nested `title`/);
        assert.match(expanded, /\$\$\na\^2\n\$\$/);
        assert.match(expanded, /````markdown\n<details>\n<summary>Literal<\/summary>\n<\/details>\n````/);
        assert.equal((expanded.match(/<details>/g) || []).length, 1, 'Only the fenced code example retains its tags.');
        assert.doesNotMatch(expanded, /onclick=|open="false"/);
        const mathLiteral = '<details>\n<summary>Math</summary>\n\n$$\n</details>\n$$\n\nBody.\n</details>';
        assert.match(detailsMarkdownForPdf(mathLiteral), /\$\$\n<\/details>\n\$\$\n\nBody\./);
        assert.match(detailsMarkdownForPdf(mathLiteral.replace('$$\n', () => '$$x\n')), /\$\$x\n<\/details>\n\$\$/);
        assert.equal(detailsMarkdownForPdf('Ordinary **Markdown**.\r\n'), 'Ordinary **Markdown**.\r\n');
        const quoted = '> <details>\n> <summary>Title</summary>\n> Body\n> </details>\n';
        assert.match(detailsMarkdownForPdf(quoted), /> Title\n>\s*\n>\s*\n> Body/);

        // Exercise the real CLI-to-Pandoc boundary and ensure the manuscript stays unchanged.
        const bin = path.join(temporary, 'bin'), input = path.join(temporary, 'compiled.md'), log = path.join(temporary, 'pdf-input.md');
        await fs.mkdir(bin);
        await fs.writeFile(input, source);
        await fs.writeFile(path.join(bin, 'pandoc'), '#!/usr/bin/env node\nconst fs = require("node:fs"); const args = process.argv.slice(2); if(args.includes("-t")){ const input=fs.readFileSync(0,"utf8");fs.writeFileSync(process.env.DETAILS_SNIPPET_INPUT,input);process.stdout.write(input); }else{fs.copyFileSync(args[0], process.env.DETAILS_PDF_INPUT); fs.writeFileSync(args[args.indexOf("-o") + 1], "%PDF-test");}\n', { mode: 0o755 });
        const result = spawnSync(process.execPath, [path.join(repo, 'out/cli/math-workspace.js'), 'render-pdf', input, '--out', path.join(temporary, 'book.pdf'), '--no-toc'], {
            cwd: temporary, encoding: 'utf8', env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH, DETAILS_PDF_INPUT: log }
        });
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert.equal(await fs.readFile(log, 'utf8'), expanded);
        assert.equal(await fs.readFile(input, 'utf8'), source);
        assert.deepEqual((await fs.readdir(temporary)).filter(name => name.includes('.layout-')), []);
        const front = path.join(temporary, 'front.md'), snippet = path.join(temporary, 'snippet.md');
        await fs.writeFile(front, '<details>\n<summary>Front title</summary>\n\nFront body.\n</details>');
        const frontResult = spawnSync(process.execPath, [path.join(repo, 'out/cli/math-workspace.js'), 'render-pdf', input, '--out', path.join(temporary, 'front.pdf'), '--no-toc', '--front-matter', front], {
            cwd: temporary, encoding: 'utf8', env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH, DETAILS_PDF_INPUT: log, DETAILS_SNIPPET_INPUT: snippet }
        });
        assert.equal(frontResult.status, 0, frontResult.stdout + frontResult.stderr);
        const frontInput = await fs.readFile(snippet, 'utf8');
        assert.match(frontInput, /Front title[\s\S]*Front body/);
        assert.doesNotMatch(frontInput, /<\/?(?:details|summary)\b/);
    } finally {
        await fs.rm(temporary, { recursive: true, force: true });
    }
}
