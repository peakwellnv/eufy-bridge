import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { CameraMedia } from './media.js';
import { frameFromClip } from './frame.js';

const jpeg = Buffer.from([255,216,1,2,255,217]);
// A camera whose snapshot path fails but whose clip path works.
function camera({ snapshotFails = true } = {}) {
  const calls = { snapshot: 0, record: 0 };
  return { calls, cam: {
    snapshotLive: async () => { calls.snapshot++; if (snapshotFails) throw Error('snapshot timed out'); return { jpeg }; },
    recordFragments: () => { calls.record++; const stream = (async function* () {
      yield { init: Buffer.from('init') }; yield { data: Buffer.from('frame') };
    })(); stream.stop = () => {}; return stream; },
  } };
}

test('failed live snapshot falls back to a fresh clip frame and logs why', async () => {
  const { cam, calls } = camera(); const logs = [];
  const media = new CameraMedia(async () => cam, { frameFromClip: async () => jpeg, log: m => logs.push(m) });
  const shot = await media.snapshot('live');
  assert.equal(shot.source, 'live'); assert.equal(shot.via, 'clip'); assert.ok(shot.capturedAt);
  assert.equal(calls.snapshot, 2); assert.equal(calls.record, 1);
  assert.ok(logs.some(l => /live snapshot failed: snapshot timed out/.test(l)));
  assert.equal(media.busy, false);
});

test('preferClip skips the snapshot path entirely', async () => {
  const { cam, calls } = camera();
  const media = new CameraMedia(async () => cam, { frameFromClip: async () => jpeg, preferClip: true, log: () => {} });
  const shot = await media.snapshot('live');
  assert.equal(shot.via, 'clip'); assert.equal(calls.snapshot, 0); assert.equal(calls.record, 1);
});

test('original error is kept when the clip fallback also fails', async () => {
  const { cam } = camera();
  const media = new CameraMedia(async () => cam, { frameFromClip: async () => { throw Error('no frame'); }, log: () => {} });
  await assert.rejects(media.snapshot('live'), /snapshot timed out/); assert.equal(media.busy, false);
});

test('a bad frame from the clip is rejected, never passed on', async () => {
  const { cam } = camera();
  const media = new CameraMedia(async () => cam, { frameFromClip: async () => Buffer.from('nope'), preferClip: true, log: () => {} });
  await assert.rejects(media.snapshot('live'), /valid JPEG/);
});

test('frameFromClip extracts a real JPEG from an MP4', { skip: spawnSync('ffmpeg', ['-version']).status !== 0 }, async () => {
  const mp4 = spawnSync('ffmpeg', ['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=blue:s=160x90:r=15','-t','2',
    '-c:v','libx264','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'], { maxBuffer: 1e8 }).stdout;
  const out = await frameFromClip(mp4);
  assert.equal(out[0], 0xff); assert.equal(out[1], 0xd8); assert.equal(out.at(-2), 0xff); assert.equal(out.at(-1), 0xd9);
});
