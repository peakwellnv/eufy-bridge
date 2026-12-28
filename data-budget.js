import fs from 'node:fs';
import { MediaError } from './media.js';

/**
 * Daily cap on video pulled from the camera's SD card over its own connection.
 * A cellular camera's data plan is the scarce resource: in Dec 2026 bulk analysis pulled
 * ~8.8 GB in three days and exhausted it twice. The count survives restarts (volume file)
 * and resets at local midnight. dailyBytes <= 0 disables the cap (camera on Wi-Fi).
 */
export class DataBudget {
  constructor({ path, dailyBytes, timeZone = 'America/Los_Angeles', now = Date.now } = {}) {
    this.path = path; this.dailyBytes = dailyBytes; this.timeZone = timeZone; this.now = now;
    this.state = { day: null, bytes: 0 };
    try {
      const saved = JSON.parse(fs.readFileSync(path, 'utf8'));
      if (typeof saved?.day === 'string' && Number.isFinite(saved?.bytes)) this.state = saved;
    } catch { /* no file yet */ }
  }

  today() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(new Date(this.now()));
  }

  used() {
    if (this.state.day !== this.today()) this.state = { day: this.today(), bytes: 0 };
    return this.state.bytes;
  }

  check() {
    if (!(this.dailyBytes > 0)) return;
    if (this.used() >= this.dailyBytes)
      throw new MediaError(`Daily camera data cap reached (${Math.round(this.dailyBytes / 1048576)} MB); resets at midnight`, 429);
  }

  add(bytes) {
    if (!(bytes > 0)) return;
    this.used();
    this.state.bytes += bytes;
    try { fs.writeFileSync(this.path, JSON.stringify(this.state)); } catch { /* counting continues in memory */ }
  }

  status() {
    return { day: this.today(), usedMB: Math.round(this.used() / 104857.6) / 10,
      capMB: this.dailyBytes > 0 ? Math.round(this.dailyBytes / 1048576) : null };
  }
}
