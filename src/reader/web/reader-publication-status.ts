import type { ReaderPage } from './formal-renderer';

/** The plus belongs to the working manuscript, never to the immutable version/tag itself. */
export function readerPublishedVersion(page: ReaderPage | undefined): string {
    const publication = page?.lifecycle?.publication;
    if (!publication) return '';
    const label = publication.label.trim();
    const version = /^\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?$/.test(label) ? 'v' + label : label;
    return version + (page!.lifecycle!.changedSincePublication ? '+' : '');
}

export function readerPublicationCoverage(pages: ReaderPage[]): { total: number; published: number; updated: number; versions: string[] } {
    const formal = pages.filter(page => page.documentMode !== 'draft');
    const children = formal.filter(page => page.kind !== 'volume' && page.kind !== 'book');
    const documents = children.length ? children : formal;
    const published = documents.filter(page => !!page.lifecycle?.publication);
    return { total: documents.length, published: published.length,
        updated: published.filter(page => page.lifecycle?.changedSincePublication).length,
        versions: [...new Set(published.map(page => page.lifecycle!.publication!.label))] };
}

export function readerPublicationCoverageText(coverage: ReturnType<typeof readerPublicationCoverage>, language: 'zh' | 'en'): string {
    if (!coverage.published) return '';
    return coverage.published === coverage.total ? language === 'zh' ? '已发布' : 'Published'
        : language === 'zh' ? '部分已发布' : 'Partly published';
}

export function readerPublicationCoverageDescription(coverage: ReturnType<typeof readerPublicationCoverage>, language: 'zh' | 'en'): string {
    const prefix = language === 'zh' ? `${coverage.published}/${coverage.total} 篇有发布记录` : `${coverage.published}/${coverage.total} documents have publication records`;
    const changes = coverage.updated ? language === 'zh' ? ' · 当前稿有更新' : ' · Current manuscript has updates' : '';
    return prefix + (coverage.versions.length ? ' · ' + coverage.versions.join(', ') : '') + changes;
}
