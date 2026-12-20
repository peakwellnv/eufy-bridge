import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MediaError } from './media.js';

/**
 * Extract one JPEG frame from an MP4 (a fresh live clip or a saved recording).
 * Written to a private temp file, not piped: a saved recording may keep its index
 * at the end of the file, which ffmpeg cannot read from a pipe.
 */
export async function frameFromClip(input) {
  const directory = await mkdtemp(join(tmpdir(), 'sage-booth-frame-'));
  const source = join(directory, 'clip.mp4');
  try {
    await writeFile(source, input);
    return await new Promise((resolve, reject) => {
      const child = spawn(process.env.FFMPEG_PATH || 'ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-i', source, '-map', '0:v:0',
        '-frames:v', '1', '-q:v', '3', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1',
      ], { stdio: ['ignore', 'pipe', 'ignore'] });
      const chunks = []; let size = 0;
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new MediaError('Frame extraction timed out')); }, 15000);
      child.stdout.on('data', c => { size += c.length; if (size > 8 * 1024 * 1024) child.kill('SIGKILL'); else chunks.push(c); });
      child.on('error', () => { clearTimeout(timer); reject(new MediaError('Frame extractor unavailable')); });
      child.on('close', code => {
        clearTimeout(timer);
        const jpeg = Buffer.concat(chunks);
        code === 0 && jpeg.length ? resolve(jpeg) : reject(new MediaError('Could not extract a frame from the clip'));
      });
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
}
