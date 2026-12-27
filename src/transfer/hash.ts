import type { FileHandle } from 'node:fs/promises';

const BYTES = 20;

/**
 * QuickXorHash, the content hash OneDrive reports, in base64: every byte is XORed into a 160-bit ring,
 * 11 bits further than the previous one, and the length goes into the last 8 bytes.
 */
export function createQuickXorHash() {
  const ring = new Uint8Array(BYTES);
  let bit = 0;
  let length = 0;
  return {
    update(data: Uint8Array): void {
      for (let i = 0; i < data.length; i++) {
        const index = bit >> 3;
        const shifted = data[i]! << (bit & 7);
        ring[index]! ^= shifted & 0xff;
        ring[index + 1 === BYTES ? 0 : index + 1]! ^= shifted >> 8;
        bit = (bit + 11) % (BYTES * 8);
      }
      length += data.length;
    },
    digest(): string {
      const result = Buffer.from(ring);
      const size = Buffer.alloc(8);
      size.writeBigUInt64LE(BigInt(length));
      size.forEach((byte, i) => { result[BYTES - 8 + i]! ^= byte; });
      return result.toString('base64');
    },
  };
}

export async function hashFile(file: FileHandle): Promise<string> {
  const hash = createQuickXorHash();
  const buffer = Buffer.alloc(1024 * 1024);
  for (let position = 0; ; ) {
    const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0) return hash.digest();
    hash.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
  }
}
