import { FORBIDDEN_KEYS, MAX_DEPTH, MAX_FIELDS, MAX_LINE_CHARS } from "./limits.js";

const CHANNEL_ALIASES = {
  voltage: "busV",
  temperature: "temp",
  ax: "axisX",
  ay: "axisY",
  az: "axisZ"
};

function assertSafeObject(value, depth = 0, budget = { fields: 0 }) {
  if (depth > MAX_DEPTH) throw new Error("Input nesting limit exceeded.");
  if (!value || typeof value !== "object") return value;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) throw new Error("Unsafe object key rejected.");
    budget.fields += 1;
    if (budget.fields > MAX_FIELDS) throw new Error("Input field limit exceeded.");
    assertSafeObject(value[key], depth + 1, budget);
  }
  return value;
}

export function parseCsvLine(line, headers) {
  if (line.length > MAX_LINE_CHARS) throw new Error("Input line is too long.");
  const cells = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === "," && !quoted) {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += character;
    }
  }
  if (quoted) throw new Error("Unterminated quoted CSV value.");
  cells.push(cell.trim());
  if (cells.length > MAX_FIELDS) throw new Error("Input field limit exceeded.");
  if (!headers) return cells;
  if (headers.length !== cells.length) throw new Error("CSV row does not match its header.");
  const result = Object.create(null);
  headers.forEach((key, index) => {
    if (FORBIDDEN_KEYS.has(key)) throw new Error("Unsafe CSV header rejected.");
    result[key] = cells[index];
  });
  return result;
}

function normalizeTelemetry(record) {
  assertSafeObject(record);
  if (Array.isArray(record) || !record || typeof record !== "object") {
    throw new Error("Telemetry frame must be an object.");
  }
  const timestampValue = record.timestamp ?? record.ts ?? Date.now();
  const numericTimestamp = Number(timestampValue);
  const timestamp = Number.isFinite(numericTimestamp)
    ? numericTimestamp
    : typeof timestampValue === "string"
      ? Date.parse(timestampValue)
      : Number.NaN;
  if (!Number.isFinite(timestamp) || Math.abs(timestamp) > 8.64e15) throw new Error("Invalid telemetry timestamp.");
  const nestedValues = Object.hasOwn(record, "values");
  if (nestedValues && (!record.values || typeof record.values !== "object" || Array.isArray(record.values))) {
    throw new Error("Telemetry frame values must be an object.");
  }
  const sourceValues = nestedValues ? record.values : record;
  const values = Object.create(null);
  for (const [key, value] of Object.entries(sourceValues)) {
    if (!nestedValues && (key === "timestamp" || key === "ts")) continue;
    if (typeof value === "number" && Number.isFinite(value)) values[key] = value;
    else if (typeof value === "string" && value.length <= 256) {
      const numeric = Number(value);
      if (value.trim() !== "" && Number.isFinite(numeric)) values[key] = numeric;
    }
  }
  for (const [source, channel] of Object.entries(CHANNEL_ALIASES)) {
    if (values[channel] === undefined && values[source] !== undefined) values[channel] = values[source];
  }
  if (Object.keys(values).length === 0) throw new Error("Telemetry frame has no numeric values.");
  return { timestamp, values };
}

export function parseTelemetryLine(line) {
  if (typeof line !== "string" || line.length > MAX_LINE_CHARS) {
    throw new Error("Input line is too long or invalid.");
  }
  const input = line.trim();
  if (!input) return null;
  let parsed;
  if (input.startsWith("{")) {
    parsed = JSON.parse(input);
  } else if (input.includes("=")) {
    const record = Object.create(null);
    for (const entry of input.split(",")) {
      const split = entry.indexOf("=");
      if (split < 1) throw new Error("Invalid key-value telemetry frame.");
      const key = entry.slice(0, split).trim();
      if (FORBIDDEN_KEYS.has(key)) throw new Error("Unsafe object key rejected.");
      record[key] = entry.slice(split + 1).trim();
      if (Object.keys(record).length > MAX_FIELDS) throw new Error("Input field limit exceeded.");
    }
    parsed = record;
  } else {
    throw new Error("Unsupported telemetry frame. Use JSON or key=value pairs.");
  }
  return normalizeTelemetry(parsed);
}

export function parseSessionPayload(payload) {
  if (!payload || typeof payload !== "object") throw new Error("Invalid wire.io session.");
  let frames;
  if (Array.isArray(payload)) {
    frames = payload;
  } else {
    const keys = Object.keys(payload);
    if (keys.some((key) => FORBIDDEN_KEYS.has(key)) || keys.some((key) => !["frames", "format", "version"].includes(key))) {
      throw new Error("Unexpected or unsafe session field.");
    }
    frames = payload.frames;
  }
  if (!Array.isArray(frames) || frames.length > 10_000) throw new Error("Invalid or oversized wire.io session.");
  return frames.map(normalizeTelemetry);
}

export function parseSessionText(text, format = "json") {
  if (typeof text !== "string" || new TextEncoder().encode(text).byteLength > 10 * 1024 * 1024) {
    throw new Error("Session file exceeds the 10 MB limit.");
  }
  if (format === "csv") {
    const lines = text.split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) throw new Error("CSV session needs a header and at least one row.");
    const headers = parseCsvLine(lines.shift());
    if (headers.length > MAX_FIELDS) throw new Error("Input field limit exceeded.");
    return lines.slice(-10_000).map((line) => normalizeTelemetry(parseCsvLine(line, headers)));
  }
  if (format === "ndjson") {
    return text.split(/\r?\n/).filter(Boolean).slice(-10_000).map(parseTelemetryLine).filter(Boolean);
  }
  return parseSessionPayload(JSON.parse(text));
}
