import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventLine, formatBytes, formatTime, jsonSuccess, renderHuman, table } from '../../src/cli/output.ts';

// Expected times below are in this zone; CI runners default to UTC.
process.env.TZ = 'America/Sao_Paulo';

test('table aligns columns and shows null as "-"', () => {
  assert.equal(
    table([
      { id: 'ida', title: 'Design review' },
      { id: 'idbcd', title: null },
    ]),
    'id     title\nida    Design review\nidbcd  -',
  );
});

test('renderHuman renders records as key/value lines and arrays of records as tables', () => {
  assert.equal(renderHuman({ files: 3, folders: 12 }), 'files    3\nfolders  12');
  assert.equal(renderHuman([{ a: 1 }]), 'a\n1');
  assert.equal(renderHuman(undefined), '');
});

test('human timestamps use the process timezone and leave non-ISO fields alone', () => {
  const originalTz = process.env.TZ;
  process.env.TZ = 'America/Sao_Paulo';
  try {
    assert.equal(formatTime('2026-10-27T12:04:00.000Z', 'America/Sao_Paulo'), '2026-10-27 09:04');
    assert.equal(
      renderHuman({ createdAt: '2026-10-27T12:04:00.000Z', updatedAt: 'not a timestamp' }),
      'createdAt  2026-10-27 09:04\nupdatedAt  not a timestamp',
    );
  } finally {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  }
});

test('byte sizes', () => {
  assert.deepEqual([null, 0, 1023, 1536, 5 * 1024 ** 4].map(formatBytes), ['-', '0 B', '1023 B', '1.5 KB', '5.0 TB']);
});

test('json and event envelopes', () => {
  assert.equal(jsonSuccess(undefined), '{"ok":true,"data":null}');
  assert.equal(eventLine('sync.progress', { n: 1 }, new Date(0)), '{"v":1,"type":"sync.progress","at":"1970-01-01T00:00:00.000Z","data":{"n":1}}');
});
