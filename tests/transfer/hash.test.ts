import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQuickXorHash } from '../../src/transfer/hash.ts';

function hash(...parts: Uint8Array[]): string {
  const value = createQuickXorHash();
  parts.forEach((part) => value.update(part));
  return value.digest();
}

test('QuickXorHash matches known values and does not depend on how the data is split', () => {
  assert.equal(hash(), 'AAAAAAAAAAAAAAAAAAAAAAAAAAA=');
  assert.equal(hash(Buffer.from('Sg==', 'base64')), 'SgAAAAAAAAAAAAAAAQAAAAAAAAA=');
  assert.equal(hash(Buffer.from('tbQ=', 'base64')), 'taAFAAAAAAAAAAAAAgAAAAAAAAA=');
  const data = Buffer.from(Array.from({ length: 1000 }, (_, i) => (i * 7) % 256));
  assert.equal(hash(data), hash(data.subarray(0, 333), data.subarray(333)));
});
