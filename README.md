# wire.io — Local Telemetry Studio

wire.io is a browser-only telemetry workspace. Simulator data, imported sessions, and saved history stay on the device; there is no login, backend, or automatic telemetry upload.

## Run locally

Requires Node.js 22.12 or newer.

```sh
npm ci
npm run dev
npm test
npm run lint
npm run build
```

The production build is written to `dist/`. Deploy that directory to a static host configured to apply the included `public/_headers` file. The application is intended for `https://wire.hasantechlab.com/`; its canonical URL and organization metadata point to Hasan Tech Lab at `https://hasantechlab.com/`.

## Use

- The virtual source starts automatically and samples at approximately 60 Hz. The oscilloscope redraws at up to 60 Hz (10 Hz in performance mode), uses a fixed 10-second time window, and eases the newest channel values between sparse frames.
- WebSerial requires a supported Chromium browser and a secure context (HTTPS or localhost). Serial input accepts one JSON or `key=value` frame per line.
- WebSocket input accepts `wss://` endpoints for remote/LAN hosts; plaintext `ws://` is restricted to loopback. Connection settings are not persisted or included in exports.
- Live telemetry accepts JSON frames with numeric fields such as `voltage`, `temperature`, `ax`, `ay`, and `az`; ISO `timestamp` strings are converted to epoch milliseconds. These fields feed the voltage, temperature, and X/Y/Z channel cards and oscilloscope traces. Existing `busV`, `temp`, and `axisZ` fields remain supported.
- Import accepts `.wire.json`/JSON (`{ "frames": [...] }`), CSV with a header row, or NDJSON. Imports are capped at 10 MB and 10,000 frames.
- The ring buffer holds up to 10,000 samples. The latest local session is persisted in IndexedDB when available.
- Export writes a `.wire.json` file after confirmation. The copied embed configuration contains only a fixed simulator/scope selection; neither helper includes endpoint credentials.
- The optional spatial topology is loaded on demand, so Three.js is excluded from the initial JavaScript bundle.
- The Spatial Telemetry panel labels simulator, live WebSocket/WebSerial, paused, and recorded-session sources separately. Only complete `ax`/`ay`/`az` live or recorded triplets move the field; partial/missing axes show `UNAVAILABLE`, simulator axes are marked placeholder, and the bounded raw-axis offset is not calibrated orientation or physical position.
- The TX/RX console is lazy-loaded from the top bar. It sends UTF-8 text or raw HEX/decimal bytes over an open WebSerial/WebSocket transport, keeps a bounded 500-entry local log, and stores custom macros only in localStorage after confirmation. Command history is memory-only for the current page session.
- Connection, mismatch, and error notifications stay at the lower-left and avoid repeated per-frame activity toasts. Live RX/TX counts remain in the console header and its bounded log. The console can auto-open on RX (configurable in the source controls); manual close and paused-view choices are respected. Its header supports pointer/touch dragging, viewport clamping, and a center/reset control. Linked telemetry with invalid structure or missing chart channels raises a persistent mapping warning that clears when a complete mapped frame arrives.

## Connection lifecycle

`src/core/connection-manager.js` owns the WebSocket/WebSerial resource, lifecycle state, retry and stall timers, and emits state snapshots through `subscribe()`. It exposes `connectWebSocket()`, `connectSerial()`, `send()`, `setIntentionalPause()`, `cancel()`, and `destroy()`. Each connection attempt gets a monotonic session token; callbacks from older attempts are ignored. Unexpected failures retry with a 1s, 2s, 4s, then capped 5s delay. The 15s no-data threshold only changes health to `stalled`; it never closes an otherwise-open transport, and the warning clears on new input.

The source badge shows the transport state and target endpoint or available USB vendor/product IDs plus baud rate. Its persistent reconnect alert includes the failure reason and retry countdown, and offers both dismissal and cancellation. `STOP`/`START` text commands pause/resume stall detection without affecting link state.

Teardown removes per-WebSocket listeners before closing the socket and uses the WebSocket close event's code/reason for unexpected-close messaging. WebSerial teardown invalidates the session before awaiting `reader.cancel()`, releases the reader lock, and closes an opened port; a device `disconnect` event and a completed/erroring `read()` enter the same retry path. This order, together with the session token, prevents late `read()`/`open()` completions from reviving a cancelled or replaced connection.

## Security and hosting notes

Input size, nesting, field count, pending parser work, and stream rate are bounded. Parsed records reject prototype-related keys and rendered stream values are inserted as text. WebSocket protocols are checked and URLs with embedded username/password are rejected.

The document includes a CSP meta policy. `public/_headers` supplies response security headers on static hosts that support the `_headers` convention; verify the deployed response headers on the selected host, because a local Vite preview does not apply deployment header files. CSP must continue to permit custom WebSocket connections for the user-selected `ws:`/`wss:` endpoint. WebSerial additionally requires browser support and HTTPS.

See [SECURITY.md](./SECURITY.md) for the controls and audit limitations.
