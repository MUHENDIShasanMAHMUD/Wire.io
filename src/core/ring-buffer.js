import { MAX_SAMPLES } from "./limits.js";

export class TelemetryBuffer {
  #items;
  #next = 0;
  #size = 0;

  constructor(capacity = MAX_SAMPLES) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > MAX_SAMPLES) {
      throw new RangeError(`Buffer capacity must be between 1 and ${MAX_SAMPLES}.`);
    }
    this.#items = new Array(capacity);
  }

  get capacity() { return this.#items.length; }
  get size() { return this.#size; }

  push(sample) {
    this.#items[this.#next] = sample;
    this.#next = (this.#next + 1) % this.capacity;
    this.#size = Math.min(this.#size + 1, this.capacity);
  }

  at(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this.#size) return undefined;
    const oldest = (this.#next - this.#size + this.capacity) % this.capacity;
    return this.#items[(oldest + index) % this.capacity];
  }

  toArray() {
    return Array.from({ length: this.#size }, (_, index) => this.at(index));
  }

  replace(samples) {
    this.#next = 0;
    this.#size = 0;
    for (const sample of samples.slice(-this.capacity)) this.push(sample);
  }
}
