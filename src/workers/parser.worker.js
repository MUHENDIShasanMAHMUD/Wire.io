import { parseSessionPayload, parseSessionText, parseTelemetryLine } from "../core/parser.js";

self.addEventListener("message", (event) => {
  const { id, kind, value, format } = event.data ?? {};
  try {
    const result = kind === "file"
      ? parseSessionText(value, format)
      : kind === "stored"
        ? parseSessionPayload(value)
        : parseTelemetryLine(value);
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : "Input could not be parsed." });
  }
});
