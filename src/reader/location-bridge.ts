import * as fs from 'node:fs/promises';
import { mathWorkspaceStatePath, withReaderStateLock, writeReaderState } from './local-state';
import type { ReaderMode } from './mode';

const http = require('node:http');
const { URL } = require('node:url');

export interface ReaderSourceLocation {
    filePath: string;
    line?: number;
    column?: number;
}

export interface ReaderInstanceRecord {
    rootPath: string;
    mode?: ReaderMode;
    url: string;
    token: string;
    pid: number;
    updatedAt: string;
}

export interface ReaderLocationDispatch {
    url: string;
    delivered: number;
}

interface ReaderInstanceState {
    version: 1;
    instances: ReaderInstanceRecord[];
}

const MAX_READER_INSTANCES = 64;

export function defaultReaderInstancesPath(): string {
    return process.env.MATH_WORKSPACE_READER_INSTANCES || mathWorkspaceStatePath('reader-instances.json');
}

export function readerLocationUrl(baseUrl: string, location: ReaderSourceLocation): string {
    const url = new URL('/', baseUrl);
    url.searchParams.set('path', location.filePath);
    if (location.line) url.searchParams.set('line', String(location.line));
    if (location.column) url.searchParams.set('column', String(location.column));
    return url.toString();
}

async function readState(stateFilePath: string): Promise<ReaderInstanceState> {
    try {
        const parsed = JSON.parse(await fs.readFile(stateFilePath, 'utf8'));
        if (!Array.isArray(parsed?.instances)) return { version: 1, instances: [] };
        return {
            version: 1,
            instances: parsed.instances.filter((item: any) => (
                typeof item?.rootPath === 'string'
                && typeof item?.url === 'string'
                && typeof item?.token === 'string'
                && Number.isInteger(item?.pid)
                && typeof item?.updatedAt === 'string'
            ))
        };
    } catch (error: any) {
        if (error?.code === 'ENOENT') return { version: 1, instances: [] };
        return { version: 1, instances: [] };
    }
}

async function updateInstances(stateFilePath: string, update: (instances: ReaderInstanceRecord[]) => ReaderInstanceRecord[]): Promise<void> {
    await withReaderStateLock(stateFilePath, async () => {
        const { instances } = await readState(stateFilePath);
        const next = update(instances);
        if (next.length === instances.length && next.every((item, index) => item === instances[index])) return;
        await writeReaderState(stateFilePath, { version: 1, instances: next });
    });
}

export async function registerReaderInstance(
    record: Omit<ReaderInstanceRecord, 'pid' | 'updatedAt'>,
    stateFilePath = defaultReaderInstancesPath()
): Promise<void> {
    const next: ReaderInstanceRecord = {
        ...record,
        pid: process.pid,
        updatedAt: new Date().toISOString()
    };
    await updateInstances(stateFilePath, instances => [next, ...instances.filter(item => item.url !== record.url)].slice(0, MAX_READER_INSTANCES));
}

export async function unregisterReaderInstance(
    url: string,
    stateFilePath = defaultReaderInstancesPath()
): Promise<void> {
    await updateInstances(stateFilePath, instances => instances.filter(item => item.url !== url));
}

function postLocation(record: ReaderInstanceRecord, location: ReaderSourceLocation): Promise<number> {
    return new Promise((resolve, reject) => {
        const body = JSON.stringify(location);
        const endpoint = new URL('/api/open-location', record.url);
        const request = http.request({
            hostname: endpoint.hostname,
            port: endpoint.port,
            path: endpoint.pathname,
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(body),
                'x-math-workspace-bridge-token': record.token
            }
        }, (response: any) => {
            let responseBody = '';
            response.on('data', (chunk: unknown) => { responseBody += String(chunk); });
            response.on('end', () => {
                if (response.statusCode !== 200) {
                    reject(new Error(`Reader rejected the location with status ${response.statusCode}.`));
                    return;
                }
                try {
                    const parsed = JSON.parse(responseBody);
                    resolve(Number.isInteger(parsed?.delivered) ? parsed.delivered : 0);
                } catch (error) {
                    reject(error);
                }
            });
        });
        request.setTimeout(1200, () => request.destroy(new Error('Reader location request timed out.')));
        request.once('error', reject);
        request.end(body);
    });
}

export async function dispatchReaderLocation(
    rootPath: string,
    location: ReaderSourceLocation,
    stateFilePath = defaultReaderInstancesPath(),
    mode?: ReaderMode
): Promise<ReaderLocationDispatch | undefined> {
    const state = await readState(stateFilePath);
    const matching = state.instances.filter(item => item.rootPath === rootPath && (!mode || item.mode === mode));
    const failed = new Set<string>();
    for (const record of matching) {
        try {
            const delivered = await postLocation(record, location);
            if (failed.size) await updateInstances(stateFilePath, instances => instances.filter(item => !failed.has(item.token)));
            return { url: readerLocationUrl(record.url, location), delivered };
        } catch (_error) {
            failed.add(record.token);
        }
    }
    if (failed.size) await updateInstances(stateFilePath, instances => instances.filter(item => !failed.has(item.token)));
    return undefined;
}
