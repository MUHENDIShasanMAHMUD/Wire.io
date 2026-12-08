let sequence = 0;

export function createParserClient() {
  const worker = new Worker(new URL("../workers/parser.worker.js", import.meta.url), { type: "module" });
  const pending = new Map();
  worker.addEventListener("message", ({ data }) => {
    const callback = pending.get(data.id);
    if (!callback) return;
    pending.delete(data.id);
    callback(data);
  });
  worker.addEventListener("error", (event) => {
    for (const callback of pending.values()) callback({ error: event.message || "Parser worker failed." });
    pending.clear();
  });
  return {
    parseLine(value) {
      if (pending.size >= 512) return Promise.reject(new Error("Parser queue is full; incoming frame dropped."));
      return new Promise((resolve) => {
        const id = ++sequence;
        pending.set(id, resolve);
        worker.postMessage({ id, kind: "line", value });
      });
    },
    parseFile(value, format) {
      return new Promise((resolve) => {
        const id = ++sequence;
        pending.set(id, resolve);
        worker.postMessage({ id, kind: "file", value, format });
      });
    },
    parseStored(value) {
      return new Promise((resolve) => {
        const id = ++sequence;
        pending.set(id, resolve);
        worker.postMessage({ id, kind: "stored", value });
      });
    },
    terminate() {
      worker.terminate();
      for (const callback of pending.values()) callback({ error: "Parser worker stopped." });
      pending.clear();
    }
  };
}
