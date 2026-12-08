export const MAX_CONSOLE_ENTRIES = 500;

export class ConsoleLogBuffer {
  #entries;
  #next = 0;
  #size = 0;
  #nextId = 0;

  constructor(capacity = MAX_CONSOLE_ENTRIES) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > MAX_CONSOLE_ENTRIES) {
      throw new RangeError(`Console log capacity must be between 1 and ${MAX_CONSOLE_ENTRIES}.`);
    }
    this.capacity = capacity;
    this.#entries = new Array(capacity);
  }

  get size() {
    return this.#size;
  }

  append({ direction, text, bytes = 0, lines = 1, transport = "", format = "TEXT" }) {
    if (!["RX", "TX"].includes(direction)) throw new Error("Log direction must be RX or TX.");
    const entry = {
      id: ++this.#nextId,
      direction,
      text: String(text).slice(0, 4_096),
      format: String(format).slice(0, 12),
      bytes: Math.max(0, Math.trunc(bytes)),
      lines: Math.max(1, Math.trunc(lines)),
      transport: String(transport).slice(0, 48),
      timestamp: Date.now()
    };
    this.#entries[this.#next] = entry;
    this.#next = (this.#next + 1) % this.capacity;
    this.#size = Math.min(this.#size + 1, this.capacity);
    return entry;
  }

  clear() {
    this.#entries.fill(undefined);
    this.#next = 0;
    this.#size = 0;
  }

  snapshot(filter = "") {
    const query = filter.trim().toLowerCase();
    const oldest = (this.#next - this.#size + this.capacity) % this.capacity;
    const entries = Array.from({ length: this.#size }, (_, index) => this.#entries[(oldest + index) % this.capacity]);
    if (!query) return entries;
    return entries.filter((entry) =>
      `${entry.direction} ${entry.format} ${entry.text} ${entry.transport} ${entry.bytes} ${entry.lines}`
        .toLowerCase()
        .includes(query)
    );
  }
}
