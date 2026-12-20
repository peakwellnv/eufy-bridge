import test from 'node:test';
import assert from 'node:assert/strict';
import { latestRecordingFrame } from './latest-frame.js';
const jpeg = Buffer.from([255,216,1,2,255,217]);
const now = () => Date.parse('2026-12-20T20:00:00Z');
function recs(list) { const r = { downloaded: [], listRecordings: async q => { r.query = q; return { recordings: list }; },
  downloadRecording: async id => { r.downloaded.push(id); return Buffer.from('mp4'); } }; return r; }

test('picks the newest recording and never labels it live', async () => {
  const r = recs([{ id: 'a', startedAt: '2026-12-20T19:50:00Z', endedAt: '2026-12-20T19:50:10Z' },
                  { id: 'b', startedAt: '2026-12-20T19:58:00Z', endedAt: '2026-12-20T19:58:12Z' }]);
  const out = await latestRecordingFrame(r, async () => jpeg, { now });
  assert.deepEqual(r.downloaded, ['b']); assert.equal(out.source, 'recording');
  assert.equal(out.capturedAt, '2026-12-20T19:58:00Z'); assert.equal(r.query.since, '2026-12-20T19:45:00.000Z');
});
test('no recent recording is a 404, not an empty booth', async () => {
  await assert.rejects(latestRecordingFrame(recs([]), async () => jpeg, { now }), e => e.status === 404);
});
test('bad frame and bad bounds rejected', async () => {
  const r = recs([{ id: 'a', startedAt: '2026-12-20T19:58:00Z', endedAt: '2026-12-20T19:58:10Z' }]);
  await assert.rejects(latestRecordingFrame(r, async () => Buffer.from('x'), { now }), /valid JPEG/);
  await assert.rejects(latestRecordingFrame(r, async () => jpeg, { now, maxAgeSeconds: 5 }), e => e.status === 400);
  await assert.rejects(latestRecordingFrame(null, async () => jpeg, { now }), e => e.status === 501);
});
import { spawnSync } from 'node:child_process';
import { frameFromClip } from './frame.js';
test('frame extraction works on a normal (moov-at-end) MP4 too', { skip: spawnSync('ffmpeg', ['-version']).status !== 0 }, async () => {
  const dir = (await import('node:os')).tmpdir() + '/lf-test.mp4';
  spawnSync('ffmpeg', ['-y','-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=red:s=160x90:r=15','-t','2','-c:v','libx264','-pix_fmt','yuv420p', dir]);
  const out = await frameFromClip((await import('node:fs')).readFileSync(dir));
  assert.equal(out[0], 0xff); assert.equal(out.at(-1), 0xd9);
});
