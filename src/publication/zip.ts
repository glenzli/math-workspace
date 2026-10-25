/** A bounded, UTF-8 ZIP writer using the portable stored-file method; no shell or dependencies. */
const MAX_BYTES = 200 * 1024 * 1024;
export function publicationZip(files: Map<string, any>, modes = new Map<string, number>()): any {
    if (files.size > 10000) throw new Error('The publication package exceeds 10,000 files.');
    const table = Array.from({ length: 256 }, (_, value) => {
        for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ value >>> 1 : value >>> 1;
        return value >>> 0;
    });
    const local: any[] = [], central: any[] = []; let offset = 0, total = 0;
    for (const [name, value] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
        if (!name || name.startsWith('/') || /[\\\u0000-\u001f]/.test(name) || name.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Invalid publication package path.');
        const bytes = Buffer.from(value), encoded = Buffer.from(name, 'utf8'); total += bytes.length;
        if (total > MAX_BYTES || encoded.length > 65535) throw new Error('The publication package exceeds its size limit.');
        let checksum = 0xffffffff;
        for (const byte of bytes) checksum = table[(checksum ^ byte) & 255] ^ checksum >>> 8;
        checksum = (checksum ^ 0xffffffff) >>> 0;
        const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6);
        header.writeUInt16LE(33, 12); header.writeUInt32LE(checksum, 14); header.writeUInt32LE(bytes.length, 18); header.writeUInt32LE(bytes.length, 22); header.writeUInt16LE(encoded.length, 26);
        local.push(header, encoded, bytes);
        const directory = Buffer.alloc(46); directory.writeUInt32LE(0x02014b50); directory.writeUInt16LE(0x0314, 4); directory.writeUInt16LE(20, 6); directory.writeUInt16LE(0x800, 8);
        directory.writeUInt32LE(((0o100000 | (modes.get(name) || 0o644)) << 16) >>> 0, 38);
        directory.writeUInt16LE(33, 14); directory.writeUInt32LE(checksum, 16); directory.writeUInt32LE(bytes.length, 20); directory.writeUInt32LE(bytes.length, 24); directory.writeUInt16LE(encoded.length, 28); directory.writeUInt32LE(offset, 42);
        central.push(directory, encoded); offset += header.length + encoded.length + bytes.length;
    }
    const directory = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.size, 8); end.writeUInt16LE(files.size, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...local, directory, end]);
}

/** Reads only our sealed stored-file archives, never arbitrary compressed input. */
export function publicationZipFiles(bytes: any): Map<string, any> {
    const files = new Map<string, any>(); let offset = 0, total = 0;
    while (offset + 30 <= bytes.length && bytes.readUInt32LE(offset) === 0x04034b50) {
        if (bytes.readUInt16LE(offset + 6) !== 0x800 || bytes.readUInt16LE(offset + 8) !== 0) throw new Error('Unsupported publication ZIP entry.');
        const size = bytes.readUInt32LE(offset + 18), nameSize = bytes.readUInt16LE(offset + 26), extraSize = bytes.readUInt16LE(offset + 28);
        const start = offset + 30 + nameSize + extraSize, end = start + size;
        if (end > bytes.length || total + size > MAX_BYTES || files.size >= 10000) throw new Error('Invalid publication ZIP bounds.');
        const name = bytes.subarray(offset + 30, offset + 30 + nameSize).toString('utf8');
        if (!name || name.startsWith('/') || /[\\\u0000-\u001f]/.test(name) || name.split('/').some(part => !part || part === '.' || part === '..') || files.has(name)) throw new Error('Invalid publication ZIP path.');
        files.set(name, bytes.subarray(start, end)); total += size; offset = end;
    }
    if (!files.size || offset + 4 > bytes.length || bytes.readUInt32LE(offset) !== 0x02014b50) throw new Error('Invalid publication ZIP directory.');
    return files;
}
