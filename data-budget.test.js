import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DataBudget } from './data-budget.js';

const MB = 1048576;

test('cap refuses once spent, survives restart, resets at local midnight', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-'));
  const file = path.join(dir, 'b.json');
  let now = Date.parse('2026-12-29T20:00:00Z'); // noon Pacific
  const b = new DataBudget({ path: file, dailyBytes: 10 * MB, now: () => now });
  b.check();
  b.add(6 * MB); b.check();
  b.add(5 * MB);
  assert.throws(() => b.check(), { status: 429 });
  const again = new DataBudget({ path: file, dailyBytes: 10 * MB, now: () => now });
  assert.throws(() => again.check(), /Daily camera data cap reached \(10 MB\)/);
  assert.deepEqual(again.status(), { day: '2026-12-29', usedMB: 11, capMB: 10 });
  now = Date.parse('2026-12-30T08:30:00Z'); // 12:30 AM Pacific next day
  again.check();
  assert.equal(again.status().usedMB, 0);
});

test('zero disables the cap', () => {
  const b = new DataBudget({ path: '/nonexistent/dir/b.json', dailyBytes: 0 });
  b.add(500 * MB);
  b.check();
  assert.equal(b.status().capMB, null);
});
