import { PublicationStore, sha256 } from './store';
import type { PublicationArtifact, PublicationBuild } from './types';
export interface PublicationFileBytes { artifact: PublicationArtifact; bytes: any; sha256: string }
export async function publicArtifactBytes(store: PublicationStore, build: PublicationBuild): Promise<PublicationFileBytes[]> {
    const names = build.publicArtifacts || ['publication.pdf' as const];
    if (new Set(names).size !== names.length || names.includes('manifest.json') || !names.includes('publication.pdf')) throw new Error('Invalid public artifact set.');
    const files: PublicationFileBytes[] = [];
    for (const artifact of names) { const bytes = await store.artifact(build.profileId, build.id, artifact); files.push({ artifact, bytes, sha256: sha256(bytes) }); }
    return files;
}
