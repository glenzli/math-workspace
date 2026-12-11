export interface ManuscriptLocation {
    filePath: string;
    line: number;
    title: string;
}

export interface ManuscriptObject extends ManuscriptLocation {
    id: string;
    kind: string;
    display: string;
}

export interface ManuscriptSourceSelection {
    filePath: string;
    startLine: number;
    endLine: number;
    sourceHash: string;
}

export interface ManuscriptSourceRecord {
    id: string;
    targetId: string;
    recordedAt: string;
    source: ManuscriptSourceSelection & { excerpt: string; commit?: string };
}

export interface ManuscriptSourceRelation extends ManuscriptSourceRecord {
    sourceTitle: string;
    currentSource?: ManuscriptLocation;
    target?: ManuscriptObject;
}

export interface ManuscriptExampleRelation {
    example: ManuscriptObject;
    target: ManuscriptObject;
    referenceLine: number;
    context: string;
}

export interface ManuscriptRelations {
    filePath: string;
    targets: ManuscriptObject[];
    sources: ManuscriptSourceRelation[];
    examples: ManuscriptExampleRelation[];
}
