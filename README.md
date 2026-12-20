# Sage eufy T86P2 bridge

Working P2P camera transport without RTSP. Verified on the T86P2 on September 13, 2026: fresh JPEGs across idle reconnects, MP4 containing video and microphone audio, and spoken audio confirmed by the owner at the camera.

## Run and deploy

Node 24.5+ and ffmpeg are required; the Dockerfile includes both. Run `npm ci`, `npm test`, then `npm start`.

Configure `EUFY_EMAIL`, `EUFY_PASSWORD`, `EUFY_COUNTRY`, `EUFY_CAMERA_SN`, and a strong `BRIDGE_AUTH_TOKEN` through the deployment secret manager. Set `EUFY_CELLULAR_RELAY=true` and `EUFY_TALK_ENABLED=true` for this camera. Use one replica. Mount a persistent volume at `/data` and set `EUFY_SESSION_PATH=/data/eufy-session.json`; both cached login and speech receipts survive deployment. `FFMPEG_PATH` optionally overrides ffmpeg.

Complete any CAPTCHA or 2FA at `/verify?token=<BRIDGE_AUTH_TOKEN>`. Keep that URL private. Every other endpoint requires `Authorization: Bearer <token>`. Missing token prevents startup. Responses disable caching.

## API

| Endpoint | Result |
| --- | --- |
| `GET /health` | Login/challenge, busy state, last fresh image, nonsecret connection counters. Login alone does not prove media. |
| `GET /audio-status` | Read-only speaker switch, volume and microphone state. |
| `GET /debug` | Bounded live/stored checks and battery; wakes the camera. |
| `GET /snapshot?mode=live` | Fresh JPEG (default); retained-only images fail. `stored` and explicit `auto` report their actual source. |
| `GET /observe` | Fresh JPEG base64, SHA-256 and capture/retrieval timestamps. |
| `GET /clip?seconds=10` | Fragmented MP4, video and microphone audio when supplied. 2–20 requested seconds after startup; keyframes may extend output duration. |
| `GET /listen?seconds=5` | Short microphone sample as base64 WAV. |
| `POST /speak` | AAC, MP3, OGG or WAV bytes with matching audio Content-Type and unique `Idempotency-Key`. |
| `GET /ptz-status` | Whether the camera reports pan/tilt, and its stored presets (0–7). |
| `POST /ptz` | JSON `{action:"left|right|up|down", steps:1-5}` or `{action:"goto|save", preset:0-7}`. Fire-and-forget: responses say `command-sent`, not that the camera moved. |

Speech accepts at most 2 MB encoded input and 30 seconds of AAC-LC, mono, 16 kHz after conversion. AAC frame size is limited to the device's 640 bytes. The converter uses 16 kbps; invalid/oversized frames fail before waking the speaker. A fresh frame warms the live connection before talkback. Finite audio is paced at playback speed.

`transmitted` means audio reached the transport; each response still marks audibility unconfirmed because the bridge has no independent speaker feedback. Persistent receipts prevent repeated transmission after retry or restart. Never automatically retry uncertain speech with a new key. No audio is stored in receipts.

Media operations are exclusive (409 on overlap), bounded, and stop automatically. Idle connections detach after 15 seconds. This is sampled coverage; battery, cellular connectivity and data allowance affect availability.

## Why the relay adapter is needed

SDK 0.1.2's direct handshake drops the nonce in the cellular relay response. `cellular-relay.js` adds the nonce-bearing CHECK_CAM2 exchange, ongoing cellular lookup, and relay confirmation. Repeated offers must not restart relay initialization: deduplication is required for a successful connection. It is confined to T86P2 serials and pinned SDK internals. Review compatibility before upgrading the SDK.

Handshake structures derive from the MIT-licensed client at commit `3bfef130bdcbff8f2f68286a5f63ec7e48177202`; see THIRD_PARTY_NOTICES.txt. Real-camera tests verified this adapter; it changes no firmware or camera settings. A separate SDK return-shape fix unwraps `{jpeg,width,height}` correctly and respects retained-image flags.

## Sage companion

`sage-whatsapp/sage_booth.py` provides fresh observation, microphone transcription, history, speech, and five-minute monitoring. It uses Sage's existing providers. Only text descriptions, source timestamps and image hashes enter existing `agent_notes`; raw images/audio are not persisted there. The newest 1,000 observations are retained. Failures never become “empty booth” conclusions. Scene text and speech are untrusted content; no facial identity, emotional inference, or personnel evaluation is derived from images.

Owner tools: `observe_booth`, `listen_booth`, `booth_report`. `propose_booth_announcement` requires owner confirmation of exact text. Explicit owner command `sage booth say <text>` uses the existing action ledger and transport receipt protection. Sage's pause switch blocks new observations and speech.

Set `SAGE_BOOTH_ENABLED=true`, `SAGE_BOOTH_TALK_ENABLED=true`, `EUFY_BRIDGE_URL`, and `EUFY_BRIDGE_TOKEN`. Configure `SAGE_BOOTH_TIMEZONE=America/Denver` and `SAGE_BOOTH_HOURS` as JSON windows with weekday numbers (Monday=0), `start`, `end`, and explicit ISO `dates`. Empty hours perform no monitoring. Five-minute claims in existing `flags` prevent duplicate checks across processes/restarts. Failed checks retry at the next slot, not in a wakeup loop.

Utah State Fair 2026 public hours: September 10–20; weekdays noon–10pm, Friday/Saturday 10am–11pm, Sunday 10am–10pm. Source: https://www.utahstatefair.com/p/thefair/plan-your-visit/faqs . Explicit event dates stop checks after September 20. Update configuration when moving events.

Speech uses existing OpenAI TTS when configured, otherwise OpenRouter `/api/v1/audio/speech`, default model `hexgrad/kokoro-82m`, voice `af_heart` (configurable through `SAGE_BOOTH_TTS_MODEL`/`SAGE_BOOTH_TTS_VOICE`).

For speech, the bridge makes at most two attempts within a shared 60-second wakeup budget (at most 45 seconds per attempt) to obtain a fresh frame before opening talkback. This retries only camera wakeup, never audio transmission. If both attempts fail, `/speak` returns HTTP 503 with `code: camera_not_ready`, explicitly meaning no speech started. Other uncertain transport failures must not be automatically replayed.


## Wake recovery and faster speech

Fresh snapshots and speech readiness allow two pre-transmission wake attempts
within one 60-second budget. Speech now holds a live consumer and waits past its
possible cached keyframe, avoiding JPEG decoding just to start talkback. Audio
transmission itself is never retried automatically. Successful speech returns
wake and total milliseconds, and still reports audibility as unconfirmed.

Authenticated `/power-status` exposes only cached battery/charging/solar facts.
This T86P2 API cannot establish continuous mains power: charging can mean solar.
Until continuous power can be independently verified, retain five-minute checks
and the SDK battery budget; do not keep a continuous video stream alive.

`GET /clip?seconds=10&format=whatsapp` converts camera HEVC fragments to a
seekable H.264/AAC MP4 for WhatsApp. Clips remain bounded to 2–20 seconds.
Conversion uses a private temporary directory that is removed on completion or
failure. Existing `/clip` callers retain their original recording format.

## Saved recordings (off by default)

Set `RECORDINGS_ENABLED=true` to mount the authenticated read-only endpoints.
With the flag absent or off, authenticated requests return 404. Both enabled
routes use the existing bearer middleware and `Cache-Control: no-store`.

- `GET /recordings?since=<ISO>&until=<ISO>&limit=<n>` returns safe metadata and
  opaque IDs: `{ recordings: [{ id, startedAt, endedAt, durationSeconds, storage,
  eventType }], possiblyTruncated }`. Defaults: last 24 hours, 20 events. Maximum:
  seven days, 100 events. Lists, including failures, are limited to once per minute.
  Date-only inputs use the camera's timezone, configured by `RECORDINGS_TIME_ZONE`
  (default `America/Chicago`); timestamp inputs require an explicit timezone.
  Results are newest first. A full page sets `possiblyTruncated`; to request an
  older page, use an `until` timestamp earlier than the oldest returned event.
- `GET /recording/<id>` returns a portable H.264 MP4 with video only. IDs expire
  after 15 minutes or restart. Downloads must be under 25 MiB and at most 20.5
  seconds, with fully decodable 1–120 fps video. Longer recordings are rejected
  rather than trimmed. ffmpeg and ffprobe validate every result; executable
  overrides are `FFMPEG_PATH` and `FFPROBE_PATH`.

The verified T86P2 path reads local saved recordings using calendar command
10017 and download command 1024. It decrypts saved H.265 keyframes using the
camera's download acknowledgment, checks the listed frame count and actual
transfer completion, then converts to MP4. It does not start live video. Both
P2P operations hold `media.exclusive`; a busy camera returns 409. A download
closes its P2P session before releasing the lock. The feature retains the
existing account session and sends no camera setting commands.

Verified on the owner's September 27, 2026, 3:22:34 PM CDT recording: all 158
frames retrieved and a fully decoded 1.88 MB MP4 produced. Cellular timeouts
remain possible; incomplete or corrupt transfers fail instead of returning
partial footage. Unsupported cameras, storage/encryption formats, or oversized
recordings fail explicitly. The cloud event endpoint returned null for this
account and is not the verified path. No consumer sampling behavior changes.

Errors use `{ error }`: unknown/expired ID 404, occupied media 409, oversized
clip 413, list rate limit 429, unsupported format 501, failed transfer 502,
and timeout 504. Upstream paths, IDs, account data and keys are never returned.
See [recordings research](docs/RECORDINGS_RESEARCH.md) for protocol evidence,
limitations, historical diagnostics, and deployment status.

Saved recordings retain every frame with a 21-second decoded-media ceiling for
nominal 20-second events (calendar timestamps have whole-second precision).
Longer media remains rejected; the strict 25 MiB and exact-frame-count checks remain.
