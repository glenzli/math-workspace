import type MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';
import footnote from 'markdown-it-footnote';

function headingText(tokens: Token[]): string {
    return tokens.map(token => {
        if (token.children) return headingText(token.children);
        if (token.type === 'softbreak' || token.type === 'hardbreak') return ' ';
        return ['text', 'code_inline', 'formal_math_inline'].includes(token.type) ? token.content : '';
    }).join('');
}

const alertTitles = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' };

/** Extensions for ordinary documents. Formal manuscripts keep their existing syntax. */
export function installReadingMarkdown(markdown: MarkdownIt): void {
    markdown.use(footnote);
    markdown.core.ruler.before('inline', 'reading_markdown_blocks', state => {
        const { tokens } = state;
        for (let index = 0; index < tokens.length; index++) {
            const open = tokens[index];
            if (open.type !== 'list_item_open' && open.type !== 'blockquote_open') continue;
            const inline = tokens[index + 2];
            if (tokens[index + 1]?.type !== 'paragraph_open' || inline?.type !== 'inline') continue;
            if (open.type === 'list_item_open') {
                const task = /^\[([ xX])\][ \t]+/.exec(inline.content);
                if (!task) continue;
                inline.content = inline.content.slice(task[0].length);
                open.attrJoin('class', 'reader-task-item');
                const input = new state.Token('reader_task_checkbox', 'input', 0);
                input.attrs = [['type', 'checkbox'], ['disabled', '']];
                if (task[1] !== ' ') input.attrSet('checked', '');
                inline.children = [input];
            } else {
                const alert = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n|$)/i.exec(inline.content);
                if (!alert) continue;
                const kind = alert[1].toLowerCase();
                inline.content = inline.content.slice(alert[0].length);
                open.attrJoin('class', 'reader-alert reader-alert-' + kind);
                open.meta = alertTitles[kind];
            }
        }
    });

    markdown.renderer.rules.blockquote_open = (tokens, index, options, _env, renderer) => {
        const title = tokens[index].meta;
        return renderer.renderToken(tokens, index, options) + (title ? `<p class="reader-alert-title">${title}</p>\n` : '');
    };

    markdown.core.ruler.after('inline', 'reading_heading_slugs', state => {
        const used = new Set<string>(), suffixes = new Map<string, number>();
        for (let index = 0; index < state.tokens.length; index++) {
            const heading = state.tokens[index];
            if (heading.type !== 'heading_open') continue;
            const base = headingText(state.tokens[index + 1].children || []).trim().toLowerCase()
                .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '').replace(/ /g, '-');
            if (!base) continue;
            let slug = base, suffix = suffixes.get(base) || 0;
            while (used.has(slug)) slug = `${base}-${++suffix}`;
            used.add(slug);
            suffixes.set(base, suffix);
            heading.attrSet('data-reader-slug', slug);
        }
    });
}
