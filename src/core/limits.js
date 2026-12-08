export const MAX_SAMPLES = 10_000;
export const MAX_LINE_CHARS = 4_096;
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
export const MAX_PENDING_LINES = 512;
export const MAX_STREAM_RATE = 2_000;
export const MAX_FIELDS = 128;
export const MAX_DEPTH = 12;

export const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);
