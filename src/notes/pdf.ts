import MarkdownIt from 'markdown-it';

const markdown = new MarkdownIt({ html: false });
const latex = (text: string) => '```{=latex}\n' + text + '\n```';
const label = /^(?:注|Note|Remark)(?:[ \t]*[（(][^\n]*[）)])?$/i;

/** Recognize an explicit note heading, never prose such as "Note that ...". */
function noteHeading(content: string): { bold: boolean; titleEnd: number } | undefined {
    const strong = /^(\*\*|__)([^\n]+?)\1/.exec(content);
    if (strong && label.test(strong[2].replace(/[:：]\s*$/, '').trim())) return { bold: true, titleEnd: strong[0].length };
    const plain = /^(?:注|Note|Remark)(?:[ \t]*[（(][^\n]*?[）)])?[ \t]*[:：]/i.exec(content);
    if (plain) return { bold: false, titleEnd: plain[0].length - 1 };
    return;
}

/**
 * PDF presentation only: the outer quote marks continue to own the note's semantic extent in
 * source/portable Markdown. Ordinary quotations, nested notes and literal examples stay intact.
 * No minipage is used, so long notes, displays and lists can flow across pages normally.
 */
export function noteMarkdownForPdf(source: string): string {
    const lines = source.split('\n'), tokens = markdown.parse(source, {});
    const changes: Array<{ start: number; end: number; text: string }> = [];
    for (let index = 0; index < tokens.length - 2; index++) {
        const quote = tokens[index], paragraph = tokens[index + 1], inline = tokens[index + 2];
        if (quote.type !== 'blockquote_open' || quote.level !== 0 || !quote.map
            || paragraph.type !== 'paragraph_open' || inline.type !== 'inline' || !inline.map || !noteHeading(inline.content)) continue;
        const [start, end] = quote.map;
        const body = lines.slice(start, end).map(line => line.replace(/^ {0,3}>[ \t]?/, ''));
        const first = inline.map[0] - start;
        const indent = /^\s*/.exec(body[first])[0], heading = noteHeading(body[first].slice(indent.length));
        if (!heading) continue;
        if (!heading.bold) {
            const text = body[first].slice(indent.length);
            body[first] = indent + '**' + text.slice(0, heading.titleEnd).trimEnd() + '**' + text.slice(heading.titleEnd);
        }
        changes.push({ start, end, text: [
            latex('\\par\\addvspace{0.6\\baselineskip}\n\\begingroup\\normalfont\\normalsize\n\\setlength{\\parindent}{0pt}\n\\setlength{\\parskip}{0.3\\baselineskip}'),
            body.join('\n'),
            latex('\\par\\endgroup\n\\addvspace{0.6\\baselineskip}')
        ].join('\n\n') });
    }
    for (const change of changes.reverse()) lines.splice(change.start, change.end - change.start, change.text);
    return lines.join('\n');
}
