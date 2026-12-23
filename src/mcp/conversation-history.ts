import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { exchangeText, type LogicalConversation } from '../desktop/conversation';

export async function readConversationHistory(store: string, root: string, id: string, exchange: number, offset = 0, limit = 12000): Promise<Record<string, unknown>> {
    if (!/^(?:agy:)?[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error('Invalid conversation ID.');
    const directory = createHash('sha256').update(root).digest('hex');
    const filename = createHash('sha256').update(id).digest('hex') + '.json';
    const bytes = await fs.readFile(path.join(store, directory, filename), 'utf8').catch((error: { code?: string }) => {
        if (error.code === 'ENOENT') throw new Error('Conversation is unavailable in this project.');
        throw error;
    });
    const record = JSON.parse(bytes) as LogicalConversation & { root: string };
    if (record.root !== root || record.id !== id) throw new Error('Conversation is unavailable in this project.');
    if (!Number.isSafeInteger(exchange) || exchange < 1 || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 16000) throw new Error('Invalid conversation history range.');
    const turn = record.exchanges[exchange - 1];
    if (!turn) throw new Error('No such exchange.');
    const characters = Array.from(exchangeText(turn));
    const text = characters.slice(offset, offset + limit).join('');
    return { conversationId: id, exchange, totalExchanges: record.exchanges.length, runtime: turn.runtime, model: turn.model, status: turn.status,
        offset, nextOffset: offset + limit < characters.length ? offset + limit : null, text };
}
