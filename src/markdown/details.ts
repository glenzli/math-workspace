import MarkdownIt from 'markdown-it';

interface Edit { start: number; end: number; replacement: string }
interface Boundary {
    kind: 'open' | 'close' | 'summary';
    open?: boolean;
    content?: string;
    literal: string;
    edits: Edit[];
    valid?: boolean;
}

// Parse attributes to discard them, retaining only HTML's boolean `open` attribute.
const attribute = /\s+([A-Za-z_:][\w:.-]*)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?/gy;
const tag = /^<(details|summary)((?:\s+[A-Za-z_:][\w:.-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*>/i;

/** Recognize disclosure boundaries as blocks; their bodies use the existing Markdown rules. */
export function installMarkdownDetails(markdown: MarkdownIt): void {
    markdown.block.ruler.before('html_block', 'reader_details', (state: any, start: number, end: number, silent: boolean) => {
        if (state.sCount[start] - state.blkIndent >= 4) return false;
        let line = start, pos = state.bMarks[line] + state.tShift[line];
        if (state.src[pos] !== '<') return false;
        const parts: Array<{ boundary: Boundary; line: number; endLine: number }> = [];
        while (line < end) {
            const text = state.src.slice(pos, state.eMarks[line]);
            const close = text.match(/^<\/details\s*>/i);
            const opening = text.match(tag);
            if (!close && !opening) return false;
            const from = pos, firstLine = line;
            if (close) {
                pos += close[0].length;
                parts.push({ boundary: { kind: 'close', literal: close[0], edits: [{ start: from, end: pos, replacement: '' }] }, line, endLine: line + 1 });
            } else if (opening![1].toLowerCase() === 'details') {
                pos += opening![0].length;
                attribute.lastIndex = 0;
                let attr: RegExpExecArray | null, open = false;
                while ((attr = attribute.exec(opening![2]))) if (attr[1].toLowerCase() === 'open') open = true;
                parts.push({ boundary: { kind: 'open', open, literal: opening![0], edits: [{ start: from, end: pos, replacement: '' }] }, line, endLine: line + 1 });
            } else {
                pos += opening![0].length;
                const content: string[] = [];
                let ending: RegExpMatchArray | null = null;
                while (line < end) {
                    const rest = state.src.slice(pos, state.eMarks[line]);
                    if (line > firstLine && /^<\/?(?:details|summary)\b/i.test(rest) && !/^<\/summary\s*>/i.test(rest)) return false;
                    ending = rest.match(/<\/summary\s*>/i);
                    content.push(ending ? rest.slice(0, ending.index) : rest);
                    if (ending) break;
                    line++;
                    if (line >= end || (!state.isEmpty(line) && state.sCount[line] < state.blkIndent)) return false;
                    pos = state.bMarks[line] + state.tShift[line];
                }
                if (!ending) return false;
                const closeStart = pos + ending.index!;
                pos = closeStart + ending[0].length;
                // Preserve quote/list prefixes when creating a paragraph break for PDF output.
                const rawStart = state.src.lastIndexOf('\n', state.bMarks[line] - 1) + 1;
                const prefix = state.src.slice(rawStart, state.bMarks[line]);
                parts.push({ boundary: {
                    kind: 'summary', content: content.join('\n').trim(),
                    literal: opening![0] + content.join('\n') + ending[0],
                    edits: [{ start: from, end: from + opening![0].length, replacement: '' },
                        { start: closeStart, end: pos, replacement: `\n${prefix}\n${prefix}` }]
                }, line: firstLine, endLine: line + 1 });
            }
            while (pos < state.eMarks[line] && /[ \t]/.test(state.src[pos])) pos++;
            if (pos === state.eMarks[line]) break;
        }
        if (silent) return true;
        for (const part of parts) {
            const token = state.push('reader_details_boundary', '', 0);
            token.map = [part.line, part.endLine];
            token.meta = part.boundary;
        }
        state.line = line + 1;
        return true;
    }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });

    markdown.core.ruler.before('inline', 'reader_details_pairs', (state: any) => {
        const containers: any[] = [];
        const stack: Array<{ token: any; container: any; summary?: any; started: boolean }> = [];
        for (const token of state.tokens) {
            const container = containers.at(-1);
            if (token.type === 'reader_details_boundary') {
                const boundary = token.meta as Boundary, parent = stack.at(-1);
                if (boundary.kind === 'open') {
                    if (parent) parent.started = true;
                    stack.push({ token, container, started: false });
                } else if (parent && parent.container === container && boundary.kind === 'close') {
                    parent.token.meta.valid = boundary.valid = true;
                    if (parent.summary) parent.summary.meta.valid = true;
                    stack.pop();
                } else if (parent && parent.container === container && boundary.kind === 'summary' && !parent.started && !parent.summary) {
                    parent.summary = token;
                }
                continue;
            }
            if (token.nesting === -1) {
                while (stack.length && stack.at(-1)!.container === container) stack.pop();
                containers.pop();
            } else {
                if (stack.length) stack.at(-1)!.started = true;
                if (token.nesting === 1) containers.push(token);
            }
        }
        const tokens: any[] = [], edits: Edit[] = [];
        for (const token of state.tokens) {
            if (token.type !== 'reader_details_boundary') { tokens.push(token); continue; }
            const boundary = token.meta as Boundary;
            token.type = 'html_block';
            if (!boundary.valid) {
                token.content = `<p>${markdown.utils.escapeHtml(boundary.literal)}</p>\n`;
                tokens.push(token);
                continue;
            }
            edits.push(...boundary.edits);
            token.tag = boundary.kind === 'summary' ? 'summary' : 'details';
            const range = ` data-source-start-line="${token.map[0] + 1}" data-source-end-line="${token.map[1]}"`;
            if (boundary.kind === 'open') token.content = `<details class="reader-details"${boundary.open ? ' open' : ''}${range}>\n`;
            else if (boundary.kind === 'close') token.content = '</details>\n';
            else {
                token.content = `<summary${range}>`;
                tokens.push(token);
                const inline = new state.Token('inline', '', 0);
                inline.content = boundary.content;
                inline.map = token.map;
                inline.children = [];
                inline.level = token.level;
                tokens.push(inline);
                const close = new state.Token('html_block', '', 0);
                close.content = '</summary>\n';
                tokens.push(close);
                continue;
            }
            tokens.push(token);
        }
        state.tokens = tokens;
        state.env.readerDetailsEdits = edits;
    });
}

/** Expand only recognized disclosures, preserving body Markdown and literal code examples. */
export function detailsMarkdownForPdf(source: string): string {
    if (!/<details\b/i.test(source)) return source;
    const markdown = new MarkdownIt({ html: false });
    installMarkdownDetails(markdown);
    // Disclosure-looking text inside display math is literal, as it is in the Reader.
    markdown.block.ruler.before('reader_details', 'details_pdf_math', (state: any, start: number, end: number, silent: boolean) => {
        const first = state.src.slice(state.bMarks[start] + state.tShift[start], state.eMarks[start]).trim();
        const closing = first.startsWith('$$') ? '$$' : first.startsWith('\\[') ? '\\]' : undefined;
        if (!closing || state.sCount[start] - state.blkIndent >= 4) return false;
        let next = first.length > 2 && first.endsWith(closing) ? start : start + 1;
        while (next < end && !state.src.slice(state.bMarks[next] + state.tShift[next], state.eMarks[next]).trim().endsWith(closing)) next++;
        if (next === end) return false;
        if (silent) return true;
        state.push('code_block', 'code', 0).map = [start, next + 1];
        state.line = next + 1;
        return true;
    }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
    const normalized = source.replace(/\r\n?/g, '\n'), env: { readerDetailsEdits?: Edit[] } = {};
    markdown.parse(normalized, env);
    const edits = env.readerDetailsEdits || [];
    if (!edits.length) return source;
    let result = normalized;
    for (const edit of edits.sort((a, b) => b.start - a.start)) result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
    return result;
}
