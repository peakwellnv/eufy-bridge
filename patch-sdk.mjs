// Build-time patch: the SDK hardcodes a 20s live-stream warm-up deadline and does not
// pass a warmTimeoutMs through live(). Over a weak venue cell link the camera
// delivers video but its keyframe can take longer, so every live start failed with
// "warm-timeout at awaiting-keyframe". Make the deadline configurable
// (EUFY_WARM_TIMEOUT_MS, default 40000). Fails the build if the SDK changes shape.
import { readFileSync, writeFileSync } from 'node:fs';
const file = new URL('./node_modules/@mega-yfue/eufy-sdk/dist/index.js', import.meta.url);
const from = 'this.warmTimeoutMs = opts.warmTimeoutMs ?? 2e4;';
const to = 'this.warmTimeoutMs = opts.warmTimeoutMs ?? (Number(process.env.EUFY_WARM_TIMEOUT_MS) || 4e4);';
const src = readFileSync(file, 'utf8');
if (src.includes(to)) process.exit(0);
if (src.split(from).length !== 2) { console.error('patch-sdk: expected exactly one warm-timeout line; SDK changed'); process.exit(1); }
writeFileSync(file, src.replace(from, to));
console.log('patch-sdk: live warm-up deadline now EUFY_WARM_TIMEOUT_MS (default 40000ms)');
