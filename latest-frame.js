import { createHash } from 'node:crypto';
import { MediaError } from './media.js';

/**
 * A still from the camera's newest motion recording. Fallback for when live view
 * cannot start (weak venue signal) but recordings still transfer. Never labelled
 * live: source is 'recording' and capturedAt is when the recording started.
 */
export async function latestRecordingFrame(recordings, frameFromClip, { maxAgeSeconds = 900, now = Date.now } = {}) {
  if (!recordings) throw new MediaError('Recordings are not enabled on this bridge', 501);
  if (!Number.isInteger(maxAgeSeconds) || maxAgeSeconds < 60 || maxAgeSeconds > 3600)
    throw new MediaError('maxAgeSeconds must be an integer from 60 to 3600', 400);
  const until = new Date(now()).toISOString();
  const since = new Date(now() - maxAgeSeconds * 1000).toISOString();
  const { recordings: list } = await recordings.listRecordings({ since, until, limit: '20' });
  const newest = [...(list || [])].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
  if (!newest) throw new MediaError('No motion recording in the last ' + Math.round(maxAgeSeconds / 60) + ' minutes', 404);
  const clip = await recordings.downloadRecording(newest.id);
  const jpeg = await frameFromClip(clip);
  if (!Buffer.isBuffer(jpeg) || jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg.at(-2) !== 0xff || jpeg.at(-1) !== 0xd9)
    throw new MediaError('Recording did not yield a valid JPEG');
  return { source: 'recording', capturedAt: newest.startedAt, recordingEndedAt: newest.endedAt,
    retrievedAt: new Date(now()).toISOString(), sha256: createHash('sha256').update(jpeg).digest('hex'), jpeg };
}
