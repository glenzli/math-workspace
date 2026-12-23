import { startReaderServer, type FormalReaderServer } from '../reader/server';

let reader: FormalReaderServer | undefined;
let closing = false;

async function close(): Promise<void> {
    if (closing) return;
    closing = true;
    try { await reader?.close(); } finally { process.exit(0); }
}

function argument(name: string): string | undefined {
    const index = process.argv.indexOf(name);
    return index >= 0 ? process.argv[index + 1] : undefined;
}

async function start(): Promise<void> {
    try {
        reader = await startReaderServer({ rootPath: argument('--project'), staticRoot: argument('--static-root') });
        console.log(JSON.stringify({ kind: 'ready', url: reader.url }));
    } catch (error) {
        console.log(JSON.stringify({ kind: 'error', message: error instanceof Error ? error.message : String(error) }));
        process.exit(1);
    }
}
process.stdin.on('end', () => { void close(); });
process.stdin.resume();
process.once('SIGINT', () => { void close(); });
process.once('SIGTERM', () => { void close(); });
void start();
