import { createHash } from 'node:crypto';

export class MediaError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

export function normalizeSnapshot(value, requestedSource) {
  const jpeg = Buffer.isBuffer(value) ? value : value?.jpeg;
  if (!Buffer.isBuffer(jpeg) || jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg.at(-2) !== 0xff || jpeg.at(-1) !== 0xd9)
    throw new MediaError('Camera did not return a valid JPEG');
  const source = value?.retained ? 'stored' : requestedSource;
  return { jpeg, source, capturedAt: source === 'live' ? new Date().toISOString() : null,
    retrievedAt: new Date().toISOString(), sha256: createHash('sha256').update(jpeg).digest('hex') };
}

/** One media operation at a time; reject overlap instead of piling up battery wakeups. */
export class CameraMedia {
  constructor(getCamera, { frameFromClip, preferClip = false, log = console.log } = {}) {
    this.getCamera = getCamera; this.busy = false; this.frameFromClip = frameFromClip;
    this.preferClip = preferClip; this.log = log;
  }
  async liveFrameFromClip(cam) {
    const clip = await this.recordClip(cam, 2);
    const shot = normalizeSnapshot(await this.frameFromClip(clip), 'live');
    this.lastLiveImageAt = shot.capturedAt;
    return { ...shot, via: 'clip' };
  }
  async exclusive(fn) {
    if (this.busy) {
      // Thrown before the camera is touched: nothing was captured or spoken.
      const error = new MediaError('Camera is busy; retry after the current operation finishes', 409);
      error.code = 'camera_busy';
      throw error;
    }
    this.busy = true;
    try { return await fn(await this.getCamera()); } finally { this.busy = false; }
  }
  async snapshot(mode = 'live') {
    if (!['live', 'stored', 'auto'].includes(mode)) throw new MediaError('mode must be live, stored, or auto', 400);
    return this.exclusive(async cam => {
      if (mode !== 'stored' && this.preferClip && this.frameFromClip && typeof cam.recordFragments === 'function') {
        // EUFY_OBSERVE_MODE=clip: the snapshot path has been failing on this
        // camera while video works, so go straight to a frame from a fresh clip.
        try { return await this.liveFrameFromClip(cam); }
        catch (error) {
          this.log('[observe] clip frame failed: ' + (error?.message || String(error)));
          if (mode === 'live') throw error;
        }
      } else if (mode !== 'stored') {
        try {
          if (typeof cam.snapshotLive !== 'function') throw new MediaError('Live snapshot API unavailable', 501);
          const deadline = Date.now() + 60000;
          let shot;
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const remaining = Math.min(45000, deadline - Date.now());
              if (remaining <= 0) break;
              shot = normalizeSnapshot(await cam.snapshotLive({ signal: AbortSignal.timeout(remaining), timeoutMs: Math.max(1, remaining - 1000) }), 'live');
              if (mode === 'live' && shot.source !== 'live') throw new MediaError('Only a retained image is available; no fresh view');
              break;
            } catch (error) { if (attempt === 1) throw error; }
          }
          if (!shot) throw new MediaError('Camera could not wake for a fresh view', 503);
          if (mode === 'live' && shot.source !== 'live') throw new MediaError('Only a retained image is available; no fresh view');
          if (shot.source === 'live') this.lastLiveImageAt = shot.capturedAt;
          return shot;
        } catch (error) {
          // Logged so a failing snapshot path is diagnosable; messages carry no secrets.
          this.log('[observe] live snapshot failed: ' + (error?.message || String(error)));
          // Video recording can work when the snapshot path does not. Take a
          // frame from a fresh 2-second clip; it is live by construction.
          if (this.frameFromClip && typeof cam.recordFragments === 'function') {
            try {
              const shot = await this.liveFrameFromClip(cam);
              this.log('[observe] used a frame from a fresh clip');
              return shot;
            } catch (fallbackError) {
              this.log('[observe] clip frame fallback failed: ' + (fallbackError?.message || String(fallbackError)));
            }
          }
          if (mode === 'live') throw error;
        }
      }
      if (typeof cam.snapshotStored !== 'function') throw new MediaError('Stored snapshot API unavailable', 501);
      return normalizeSnapshot(await cam.snapshotStored(), 'stored');
    });
  }
  async clip(seconds = 10) {
    if (!Number.isInteger(seconds) || seconds < 2 || seconds > 20) throw new MediaError('seconds must be an integer from 2 to 20', 400);
    return this.exclusive(cam => this.recordClip(cam, seconds));
  }
  async recordClip(cam, seconds) {
    {
      if (typeof cam.recordFragments !== 'function') throw new MediaError('Video/audio recording API unavailable', 501);
      // Confirm live frames and retain the source through recording. A cold
      // cellular connection may fail its first acquisition, as with speech.
      let warm;
      const wakeDeadline = Date.now() + 60000;
      if (typeof cam.live === 'function') {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const remaining = Math.min(45000, wakeDeadline - Date.now());
            if (remaining <= 0) break;
            warm = await this.readyForSpeech(cam, remaining); break;
          } catch { /* Retry only camera acquisition, not a completed clip. */ }
        }
        if (!warm) throw new MediaError('Camera could not wake for video; no clip was captured', 503);
      }
      const controller = new AbortController();
      let stream;
      try { stream = cam.recordFragments({ fragmentSeconds: 1, signal: controller.signal }); }
      catch (error) { warm?.stop(); throw error; }
      const chunks = []; let bytes = 0; let mediaBytes = 0; let initialized = false; let timer;
      const startup = setTimeout(() => controller.abort(new Error('Camera did not start video')), 45000);
      try {
        for await (const fragment of stream) {
          if (fragment.init) { chunks.push(fragment.init); bytes += fragment.init.length; initialized = true; }
          if (fragment.data?.length) {
            if (!timer) { clearTimeout(startup); timer = setTimeout(() => stream.stop(), seconds * 1000); }
            chunks.push(fragment.data); bytes += fragment.data.length; mediaBytes += fragment.data.length;
          }
          if (bytes > 25 * 1024 * 1024) throw new MediaError('Clip exceeded the 25 MB limit');
        }
        if (!initialized || !mediaBytes) throw new MediaError('Camera delivered no playable video');
        return Buffer.concat(chunks);
      } finally { clearTimeout(startup); clearTimeout(timer); controller.abort(); try { stream.stop(); } finally { warm?.stop(); } }
    }
  }
  async readyForSpeech(cam, milliseconds) {
    // A new consumer can be primed with one cached keyframe. Wait for a
    // subsequent frame as evidence that the camera is actually streaming.
    // Keep this consumer alive through speech; avoid JPEG decoding entirely.
    if (typeof cam.live !== 'function') {
      const shot = normalizeSnapshot(await cam.snapshotLive({ signal: AbortSignal.timeout(milliseconds), timeoutMs: Math.max(1, milliseconds - 1000) }), 'live');
      if (shot.source !== 'live') throw new MediaError('No fresh live frame');
      return { stop() {} };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), milliseconds);
    let stream;
    try {
      stream = await cam.live({ signal: controller.signal });
      await new Promise((resolve, reject) => {
        let frames = 0;
        const abort = () => reject(new MediaError('Camera wake timed out'));
        controller.signal.addEventListener('abort', abort, { once: true });
        if (controller.signal.aborted) return abort();
        stream.on('error', reject);
        stream.on('stop', () => reject(new MediaError('Camera stopped before speech')));
        stream.on('video', frame => { if (frame.data?.length && ++frames >= 2) resolve(); });
      });
      return stream;
    } catch (error) { stream?.stop(); throw error; }
    finally { clearTimeout(timer); }
  }
  async speak(aac) {
    if (!Buffer.isBuffer(aac) || !aac.length || aac.length > 512 * 1024) throw new MediaError('Send a nonempty AAC clip up to 512 KB', 400);
    validateAac(aac);
    const startedAt = Date.now();
    return this.exclusive(async cam => {
      if (typeof cam.talkback !== 'function') throw new MediaError('Talkback is not verified for this device by the SDK', 501);
      // The cellular camera must actually be streaming before accepting talkback.
      // SDK talkback attaches a live consumer but does not await the first frame.
      let warm;
      const wakeDeadline = Date.now() + 60000;
      // A failed cellular cold start can recover on a fresh acquisition. Retry
      // only this pre-speech stage, never talkback or audio transmission.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const remaining = Math.min(45000, wakeDeadline - Date.now());
          if (remaining <= 0) break;
          warm = await this.readyForSpeech(cam, remaining);
          break;
        } catch {
          warm = undefined;
        }
      }
      if (!warm) {
        const error = new MediaError('Camera could not wake for speech; nothing was spoken', 503);
        error.code = 'camera_not_ready';
        throw error;
      }
      this.lastLiveFrameAt = new Date().toISOString();
      const wakeMs = Date.now() - startedAt;
      let talk;
      try {
        talk = await cam.talkback();
        await new Promise((resolve, reject) => {
          let finished = false;
          const timer = setTimeout(() => reject(new MediaError('Talkback timed out; playback is unconfirmed')), 45000);
          const fail = err => { clearTimeout(timer); reject(err); };
          talk.on('error', fail);
          talk.on('stop', () => { if (!finished) fail(new MediaError('Talkback stopped early; playback is unconfirmed')); });
          talk.on('finished', () => { finished = true; clearTimeout(timer); resolve(); });
          try { talk.write(aac); talk.end(); } catch (err) { fail(err); }
        });
        return { status: 'transmitted', audibleAtCamera: 'unconfirmed', completedAt: new Date().toISOString(), timing: { wakeMs, totalMs: Date.now() - startedAt } };
      } finally { try { await talk?.stop(); } finally { warm.stop(); } }
    });
  }
}

/** Reject malformed or overly long input before waking the camera. */
export function validateAac(data) {
  let offset = 0, frames = 0;
  while (offset < data.length) {
    if (offset + 7 > data.length) throw new MediaError('Truncated ADTS header', 400);
    const b = data.subarray(offset);
    const length = ((b[3] & 3) << 11) | (b[4] << 3) | (b[5] >> 5);
    const channels = ((b[2] & 1) << 2) | (b[3] >> 6);
    if (b[0] !== 255 || (b[1] & 0xf6) !== 0xf0 || (b[2] >> 6) !== 1 || ((b[2] >> 2) & 15) !== 8 || channels !== 1 || (b[6] & 3) !== 0)
      throw new MediaError('Audio must be AAC-LC, 16 kHz, mono ADTS', 400);
    if (length < ((b[1] & 1) ? 7 : 9) || length > 640 || offset + length > data.length) throw new MediaError('Invalid ADTS frame length', 400);
    offset += length; frames++;
    if (frames * 1024 / 16000 > 30) throw new MediaError('Speech must be at most 30 seconds', 400);
  }
}

/** Keep only connection milestones. Never retain raw SDK payloads, keys, addresses, or identities. */
export function connectionDiagnostics() {
  const counts = {}; let lastEventAt = null;
  const patterns = { cloudLookup: /sendLookups: cloud/, missingCloudLookup: /NO cloud lookup/, peerAddress: /LOOKUP_ADDR ->/,
    checkingPeer: /beginCheckCam ->/, connected: /\] .* connected /, connectTimeout: /P2P connect timeout/,
    relayOffer: /header=f169/, incomingPacket: /<<< .*header=/ };
  const phases = new Set(['warming','media-command','first-video-command','first-video-unit','first-keyframe','video-decode-empty','datagram-gap','warm-timeout','start-failed','first-audio','first-foreign-frame']);
  const record = (message, detail) => {
    if (message === '[live] start trace' && phases.has(detail?.phase)) {
      const key = 'live_' + detail.phase;
      counts[key] = (counts[key] || 0) + 1;
      if (detail.phase === 'media-command' && detail.action === 'start') {
        const mode = detail.level2 ? 'mediaStartL2' : 'mediaStartL1';
        counts[mode] = (counts[mode] || 0) + 1;
      }
      lastEventAt = new Date().toISOString();
    }
    if (String(message).includes('dropped an incomplete access unit')) counts.incompleteVideoUnit = (counts.incompleteVideoUnit || 0) + 1;

    const stage = String(message).match(/relay-step: (\w+)/);
    if (stage) counts[stage[1]] = (counts[stage[1]] || 0) + 1;
    const header = String(message).match(/header=(f1[0-9a-f]{2})/);
    if (header) counts[header[1]] = (counts[header[1]] || 0) + 1;
    for (const [key, pattern] of Object.entries(patterns)) if (pattern.test(String(message))) {
      counts[key] = (counts[key] || 0) + 1; lastEventAt = new Date().toISOString();
    }
  };
  return { logger: { debug: record, info: record, warn: record, error: record },
    snapshot: () => ({ counts: { ...counts }, lastEventAt }) };
}
