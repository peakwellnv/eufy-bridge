import { spawn } from 'node:child_process';
import { MediaError } from './media.js';

/** Extract one JPEG frame from the camera's MP4 fragments (first decodable frame of a fresh short clip). */
export function frameFromClip(input) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.FFMPEG_PATH || 'ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'pipe',
      '-f', 'mp4', '-i', 'pipe:0', '-map', '0:v:0',
      '-frames:v', '1', '-q:v', '3', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1',
    ], { stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks = []; let size = 0;
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new MediaError('Frame extraction timed out')); }, 15000);
    child.stdout.on('data', c => { size += c.length; if (size > 8 * 1024 * 1024) child.kill('SIGKILL'); else chunks.push(c); });
    child.on('error', () => { clearTimeout(timer); reject(new MediaError('Frame extractor unavailable')); });
    child.on('close', code => {
      clearTimeout(timer);
      const jpeg = Buffer.concat(chunks);
      code === 0 && jpeg.length ? resolve(jpeg) : reject(new MediaError('Could not extract a frame from the clip'));
    });
    child.stdin.on('error', () => {}); child.stdin.end(input);
  });
}
