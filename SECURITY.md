# Security review

## Findings and remediation

| Severity | Finding | Remediation |
|---|---|---|
| Medium | Plain `ws://` to a non-loopback host could expose URL query parameters to network observers. | WebSocket validation now permits plaintext only for localhost/loopback and requires `wss://` for other hosts. Userinfo credentials are rejected. |

The review also confirmed that imported and streamed data is bounded and parsed without HTML insertion, prototype-related keys are rejected, and the dependency audit is clean. Session exports contain telemetry frames only; they do not contain source URLs or connection settings.

The TX/RX console validates HEX and decimal bytes, limits encoded commands to 4 KB, and caps its in-memory log at 500 entries. All displayed payloads are assigned with `textContent`-backed text nodes. Command history is memory-only; custom quick macros are written to `localStorage` only after a confirmation warning and are excluded from telemetry exports.

## Residual deployment risks

- The included CSP meta policy cannot enforce `frame-ancestors`. `public/_headers` sets it and other response headers on compatible static hosts; verify deployed response headers because local Vite preview does not apply the host configuration.
- Custom WebSocket endpoints are user-selected. Remote endpoints must support TLS (`wss://`); users should avoid putting secrets in endpoint query parameters even when TLS is enabled.
- WebSerial requires a supported browser and secure context. This workspace has no browser automation setup, so hardware, real WebSocket, and WebGL runtime behavior require a browser/device smoke test after deployment.
