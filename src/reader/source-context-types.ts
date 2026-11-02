/** Source checkout identity is distinct from manuscript editions and publication versions. */
export interface ReaderSourceContext {
    projectRoot: string;
    status: 'ready' | 'not-git' | 'unavailable';
    repositoryName?: string;
    repositoryRoot?: string;
    worktreeRoot?: string;
    worktree?: 'main' | 'linked';
    branch?: string;
    commit?: string;
}
