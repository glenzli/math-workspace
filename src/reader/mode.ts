/** Shared admission contract for the local server and Reader controls. */
export type ReaderMode = 'workspace' | 'reading';

export function isReadingMode(value: { mode?: string } | undefined): boolean {
    return value?.mode === 'reading';
}

export function readingRouteAllowed(route: string): boolean {
    return ['/api/page', '/api/search', '/api/asset', '/api/formula-runtime', '/api/plugin-context', '/api/reading/directory'].includes(route);
}
