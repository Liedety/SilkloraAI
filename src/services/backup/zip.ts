const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array, initial = 0): number {
  let crc = (initial ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const MAX_ZIP32_SIZE = 0xfffffff0;
const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder('utf-8');

interface CentralRecord {
  nameBytes: Uint8Array;
  crc: number;
  size: number;
  offset: number;
  dosTime: number;
  dosDate: number;
}

function toDosDateTime(date = new Date()): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

export class StreamingZipWriter {
  private onChunk: (chunk: Uint8Array) => Promise<void> | void;
  private offset = 0;
  private records: CentralRecord[] = [];
  private finished = false;

  constructor(onChunk: (chunk: Uint8Array) => Promise<void> | void) {
    this.onChunk = onChunk;
  }

  async addFile(name: string, data: Uint8Array): Promise<void> {
    if (this.finished) throw new Error('ZIP writer already finished');
    const nameBytes = utf8Enc.encode(name);
    const size = data.byteLength;
    if (this.offset + 30 + nameBytes.length + size > MAX_ZIP32_SIZE) {
      throw new Error('ZIP archive exceeds 4GB ZIP32 limit');
    }

    const crc = crc32(data);
    const { dosTime, dosDate } = toDosDateTime();

    const header = new Uint8Array(30 + nameBytes.length);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x04034b50, true); // Local file header signature
    view.setUint16(4, 20, true); // Version needed: 2.0
    view.setUint16(6, 0x0800, true); // UTF-8 filename flag
    view.setUint16(8, 0, true); // Method: STORE (0)
    view.setUint16(10, dosTime, true);
    view.setUint16(12, dosDate, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, size, true);
    view.setUint32(22, size, true);
    view.setUint16(26, nameBytes.length, true);
    view.setUint16(28, 0, true);
    header.set(nameBytes, 30);

    const recordOffset = this.offset;
    await this.onChunk(header);
    this.offset += header.byteLength;

    if (size > 0) {
      await this.onChunk(data);
      this.offset += size;
    }

    this.records.push({
      nameBytes,
      crc,
      size,
      offset: recordOffset,
      dosTime,
      dosDate,
    });
  }

  async finish(): Promise<void> {
    if (this.finished) return;
    this.finished = true;

    const cdOffset = this.offset;
    let cdSize = 0;

    for (const rec of this.records) {
      const cd = new Uint8Array(46 + rec.nameBytes.length);
      const view = new DataView(cd.buffer);
      view.setUint32(0, 0x02014b50, true); // Central directory signature
      view.setUint16(4, 20, true); // Version made by
      view.setUint16(6, 20, true); // Version needed
      view.setUint16(8, 0x0800, true); // UTF-8 flag
      view.setUint16(10, 0, true); // STORE
      view.setUint16(12, rec.dosTime, true);
      view.setUint16(14, rec.dosDate, true);
      view.setUint32(16, rec.crc, true);
      view.setUint32(20, rec.size, true);
      view.setUint32(24, rec.size, true);
      view.setUint16(28, rec.nameBytes.length, true);
      view.setUint16(30, 0, true);
      view.setUint16(32, 0, true);
      view.setUint16(34, 0, true);
      view.setUint16(36, 0, true);
      view.setUint32(38, 0, true);
      view.setUint32(42, rec.offset, true);
      cd.set(rec.nameBytes, 46);

      if (this.offset + cd.byteLength + 22 > MAX_ZIP32_SIZE) {
        throw new Error('ZIP archive exceeds 4GB ZIP32 limit');
      }
      await this.onChunk(cd);
      this.offset += cd.byteLength;
      cdSize += cd.byteLength;
    }

    const eocd = new Uint8Array(22);
    const eView = new DataView(eocd.buffer);
    eView.setUint32(0, 0x06054b50, true);
    eView.setUint16(4, 0, true);
    eView.setUint16(6, 0, true);
    eView.setUint16(8, this.records.length, true);
    eView.setUint16(10, this.records.length, true);
    eView.setUint32(12, cdSize, true);
    eView.setUint32(16, cdOffset, true);
    eView.setUint16(20, 0, true);
    await this.onChunk(eocd);
    this.offset += eocd.byteLength;
  }
}

export interface ZipEntryMeta {
  name: string;
  compressionMethod: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export interface ZipSliceSource {
  size: number;
  sliceBytes: (start: number, end: number) => Promise<Uint8Array>;
}

function makeSliceSource(input: Blob | Uint8Array): ZipSliceSource {
  if (input instanceof Uint8Array) {
    return {
      size: input.byteLength,
      sliceBytes: async (start, end) => input.subarray(Math.max(0, start), Math.min(input.byteLength, end)),
    };
  }
  return {
    size: input.size,
    sliceBytes: async (start, end) => {
      const buf = await input.slice(Math.max(0, start), Math.min(input.size, end)).arrayBuffer();
      return new Uint8Array(buf);
    },
  };
}

async function inflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('DEFLATE decompression is not supported in this runtime');
  }
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([compressed as unknown as BlobPart]).stream().pipeThrough(ds);
  const resBuf = await new Response(stream).arrayBuffer();
  return new Uint8Array(resBuf);
}

export async function listZipEntries(input: Blob | Uint8Array): Promise<{
  source: ZipSliceSource;
  entries: Map<string, ZipEntryMeta>;
}> {
  const source = makeSliceSource(input);
  if (source.size < 22) {
    throw new Error('Archive is too small to be a valid ZIP file');
  }

  const tailWindow = Math.min(source.size, 65557);
  const tailStart = source.size - tailWindow;
  const tail = await source.sliceBytes(tailStart, source.size);
  const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);

  let eocdPos = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tailView.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos === -1) {
    throw new Error('ZIP End-of-Central-Directory record not found');
  }

  const entryCount = tailView.getUint16(eocdPos + 10, true);
  const cdSize = tailView.getUint32(eocdPos + 12, true);
  const cdOffset = tailView.getUint32(eocdPos + 16, true);
  const cdBytes = await source.sliceBytes(cdOffset, cdOffset + cdSize);
  const cdView = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);

  const entries = new Map<string, ZipEntryMeta>();
  let cursor = 0;
  for (let idx = 0; idx < entryCount && cursor + 46 <= cdBytes.byteLength; idx++) {
    if (cdView.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('Corrupt ZIP central directory signature');
    }
    const compressionMethod = cdView.getUint16(cursor + 10, true);
    const entryCrc = cdView.getUint32(cursor + 16, true);
    const compressedSize = cdView.getUint32(cursor + 20, true);
    const uncompressedSize = cdView.getUint32(cursor + 24, true);
    const nameLen = cdView.getUint16(cursor + 28, true);
    const extraLen = cdView.getUint16(cursor + 30, true);
    const commentLen = cdView.getUint16(cursor + 32, true);
    const localHeaderOffset = cdView.getUint32(cursor + 42, true);
    const name = utf8Dec.decode(cdBytes.subarray(cursor + 46, cursor + 46 + nameLen));

    entries.set(name, {
      name,
      compressionMethod,
      crc32: entryCrc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  return { source, entries };
}

export async function readZipEntryBytes(
  source: ZipSliceSource,
  meta: ZipEntryMeta
): Promise<Uint8Array> {
  const localHdr = await source.sliceBytes(meta.localHeaderOffset, meta.localHeaderOffset + 30);
  if (localHdr.byteLength < 30) {
    throw new Error(`Truncated local header for ${meta.name}`);
  }
  const view = new DataView(localHdr.buffer, localHdr.byteOffset, localHdr.byteLength);
  if (view.getUint32(0, true) !== 0x04034b50) {
    throw new Error(`Invalid local header signature for ${meta.name}`);
  }
  const nameLen = view.getUint16(26, true);
  const extraLen = view.getUint16(28, true);
  const dataStart = meta.localHeaderOffset + 30 + nameLen + extraLen;
  const rawPayload = await source.sliceBytes(dataStart, dataStart + meta.compressedSize);

  let out: Uint8Array;
  if (meta.compressionMethod === 0) {
    out = rawPayload;
  } else if (meta.compressionMethod === 8) {
    out = await inflateRaw(rawPayload);
  } else {
    throw new Error(`Unsupported ZIP compression method ${meta.compressionMethod} for ${meta.name}`);
  }

  if (crc32(out) !== meta.crc32) {
    throw new Error(`CRC32 mismatch while extracting ${meta.name}`);
  }
  return out;
}
