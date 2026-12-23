import type { ReaderGitHunk } from '../git-change-types';

export interface PassageDiffLine {
    kind: 'remove' | 'add';
    line: number;
    text: string;
    changed?: { before: string; value: string; after: string };
}

/** Git supplies the exact changed ranges. Only single-line replacements receive an inline emphasis. */
export function passageDiffLines(before: string, after: string, hunk: ReaderGitHunk): PassageDiffLine[] {
    const old = before.split(/\r?\n/), next = after.split(/\r?\n/);
    const removed = hunk.beforeCount ? old.slice(hunk.beforeStartLine - 1, hunk.beforeStartLine - 1 + hunk.beforeCount) : [];
    const added = hunk.count ? next.slice(hunk.startLine - 1, hunk.startLine - 1 + hunk.count) : [];
    const deleted: PassageDiffLine[] = removed.map((text, index) => ({ kind: 'remove', line: hunk.beforeStartLine + index, text }));
    const inserted: PassageDiffLine[] = added.map((text, index) => ({ kind: 'add', line: hunk.startLine + index, text }));
    if (deleted.length === 1 && inserted.length === 1) {
        const left = Array.from(deleted[0].text), right = Array.from(inserted[0].text);
        let prefix = 0, suffix = 0;
        while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) prefix++;
        while (suffix < left.length - prefix && suffix < right.length - prefix && left[left.length - suffix - 1] === right[right.length - suffix - 1]) suffix++;
        const fragments = (text: string[]) => ({ before: text.slice(0, prefix).join(''), value: text.slice(prefix, text.length - suffix).join(''), after: text.slice(text.length - suffix).join('') });
        deleted[0].changed = fragments(left); inserted[0].changed = fragments(right);
    }
    return [...deleted, ...inserted];
}

export function renderPassageDiff(before: string, after: string, hunks: ReaderGitHunk[], title: string): HTMLElement {
    const details = document.createElement('details'); details.className = 'desktop-passage-diff';
    const summary = document.createElement('summary'); summary.textContent = title; details.append(summary);
    // Build source lines only on explicit expansion; the normal comparison remains rendered mathematics.
    details.addEventListener('toggle', () => {
        if (!details.open || details.childElementCount > 1) return;
        const body = document.createElement('div'); body.className = 'desktop-passage-diff-body';
        for (const hunk of hunks) {
            const header = document.createElement('div'); header.className = 'desktop-diff-hunk'; header.textContent = `@@ −${hunk.beforeStartLine},${hunk.beforeCount} +${hunk.startLine},${hunk.count} @@`; body.append(header);
            for (const line of passageDiffLines(before, after, hunk)) {
                const row = document.createElement('div'); row.className = `desktop-diff-line is-${line.kind}`;
                const number = document.createElement('span'); number.className = 'desktop-diff-number'; number.textContent = String(line.line);
                const sign = document.createElement('span'); sign.textContent = line.kind === 'remove' ? '−' : '+';
                const content = document.createElement('code');
                if (line.changed) {
                    const changed = document.createElement('mark'); changed.textContent = line.changed.value;
                    content.append(document.createTextNode(line.changed.before), changed, document.createTextNode(line.changed.after));
                } else content.textContent = line.text || ' ';
                row.append(number, sign, content); body.append(row);
            }
        }
        details.append(body);
    });
    return details;
}
