/** Passive markers carry source positions and snapshot identity, with no diff or prior prose. */
export interface ReaderGitChanges {
    filePath: string;
    sourceHash: string;
    status: 'ready' | 'not-git' | 'ignored' | 'stale' | 'unavailable';
    baseline?: 'HEAD' | 'revision' | 'new-file';
    commit?: string;
    hunks?: ReaderGitHunk[];
    ranges: Array<{ startLine: number; endLine: number }>;
    deletions: Array<{ afterLine: number; count: number }>;
    reviewObjects?: ReaderRevisionObject[];
}

export interface ReaderGitHunk { startLine: number; count: number; beforeStartLine: number; beforeCount: number }
export interface ReaderGitPrevious<Label = unknown, Page = unknown> {
    filePath: string;
    sourceHash: string;
    status: ReaderGitChanges['status'];
    baseline?: ReaderGitChanges['baseline'];
    commit?: string;
    content?: string;
    hunks?: ReaderGitHunk[];
    labels?: Record<string, Label>;
    pages?: Page[];
}

export interface ReaderGitFileChanges {
    status: 'ready' | 'not-git' | 'unavailable';
    revision?: number;
    commit?: string;
    head?: string;
    files: Record<string, 'modified' | 'added'>;
}

export interface ReaderGitRevision {
    id: string;
    date?: string;
    subject?: string;
}

export interface ReaderRevisionReview {
    status: 'ready' | 'not-git' | 'unavailable';
    base?: ReaderGitRevision;
    head?: string;
    revisions: ReaderGitRevision[];
}

export interface ReaderRevisionObject {
    id: string;
    title: string;
    display: string;
    line: number;
    changes: Array<'added' | 'removed' | 'statement' | 'proof'>;
    downstream: Array<{ filePath: string; line: number; title: string; where: 'statement' | 'proof' | 'reference' }>;
}
