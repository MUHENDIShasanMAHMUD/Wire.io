import { afterEach, describe, expect, it, vi } from "vitest";
import { CONNECTION_STATES, createConnectionManager } from "../src/core/connection-manager.js";
import { encodeCommand } from "../src/core/command-codec.js";

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = FakeWebSocket.CONNECTING;
    this.listeners = new Map();
    this.sent = [];
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type, event = {}) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.emit("open");
  }

  receive(data) {
    this.emit("message", { data });
  }

  drop(event = { code: 1006, reason: "", wasClean: false }) {
    this.readyState = FakeWebSocket.CLOSED;
    this.emit("close", event);
  }

  send(payload) {
    if (this.readyState !== FakeWebSocket.OPEN) throw new Error("Socket is not open.");
    this.sent.push(payload);
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
  }
}

class FakeReader {
  constructor() {
    this.cancelled = false;
    this.released = false;
    this.pendingRead = null;
  }

  read() {
    return new Promise((resolve) => { this.pendingRead = resolve; });
  }

  cancel() {
    this.cancelled = true;
    this.pendingRead?.({ value: undefined, done: true });
    return Promise.resolve();
  }

  finish() {
    this.pendingRead?.({ value: undefined, done: true });
  }

  fail(error) {
    this.pendingRead?.(Promise.reject(error));
  }

  releaseLock() {
    this.released = true;
  }
}

class FakePort {
  constructor() {
    this.openCount = 0;
    this.closeCount = 0;
    this.readers = [];
    this.isOpen = false;
  }

  async open({ baudRate }) {
    this.openCount += 1;
    this.baudRate = baudRate;
    this.isOpen = true;
  }

  get readable() {
    return this.isOpen ? { getReader: () => {
      const reader = new FakeReader();
      this.readers.push(reader);
      return reader;
    } } : null;
  }

  get writable() {
    return null;
  }

  getInfo() {
    return { usbVendorId: 9025, usbProductId: 67 };
  }

  async close() {
    this.closeCount += 1;
    this.isOpen = false;
  }
}

class FakeSerial {
  constructor() {
    this.listeners = new Map();
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }

  disconnect(port) {
    for (const listener of this.listeners.get("disconnect") ?? []) listener({ port });
  }
}

async function flushPromises() {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

function createManager(options = {}) {
  FakeWebSocket.instances = [];
  return createConnectionManager({
    WebSocketCtor: FakeWebSocket,
    retryBaseMs: 1_000,
    retryMaxMs: 5_000,
    ...options
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("connection lifecycle manager", () => {
  it("detects a 15-second stall without closing the socket and clears on new data", async () => {
    vi.useFakeTimers();
    const manager = createManager();
    await manager.connectWebSocket("ws://localhost:8080");
    const [socket] = FakeWebSocket.instances;
    socket.open();
    const firstSessionId = manager.getState().sessionId;
    socket.receive('{"busV":3.3}');
    vi.advanceTimersByTime(15_000);

    expect(manager.getState()).toMatchObject({
      state: CONNECTION_STATES.CONNECTED,
      health: "stalled",
      stalledSeconds: 15
    });
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);
    expect(FakeWebSocket.instances).toHaveLength(1);

    socket.receive('{"busV":3.4}');
    expect(manager.getState()).toMatchObject({ health: "healthy", stalledSeconds: 0 });
    expect(manager.getState().sessionId).toBe(firstSessionId);
    await manager.destroy();
  });

  it("does not mark an intentionally stopped stream as stalled and starts a fresh window on START", async () => {
    vi.useFakeTimers();
    const manager = createManager();
    await manager.connectWebSocket("ws://localhost:8080");
    const [socket] = FakeWebSocket.instances;
    socket.open();
    socket.receive("{}");
    await manager.send(encodeCommand({ value: "STOP", format: "text" }));
    vi.advanceTimersByTime(20_000);
    expect(manager.getState()).toMatchObject({ health: "healthy", intentionalPause: true });

    await manager.send(encodeCommand({ value: "START", format: "text" }));
    vi.advanceTimersByTime(14_999);
    expect(manager.getState().health).toBe("healthy");
    vi.advanceTimersByTime(1);
    expect(manager.getState().health).toBe("stalled");
    await manager.destroy();
  });

  it("reconnects after an unexpected WebSocket close and cancels future retries on user request", async () => {
    vi.useFakeTimers();
    const manager = createManager();
    await manager.connectWebSocket("ws://localhost:8080");
    const firstSocket = FakeWebSocket.instances[0];
    firstSocket.open();
    const firstSessionId = manager.getState().sessionId;
    firstSocket.drop({ code: 1006, reason: "", wasClean: false });
    await flushPromises();
    expect(manager.getState()).toMatchObject({
      state: CONNECTION_STATES.RECONNECTING,
      reason: expect.stringContaining("code 1006"),
      retryDelayMs: 1_000
    });

    vi.advanceTimersByTime(1_000);
    await flushPromises();
    expect(FakeWebSocket.instances).toHaveLength(2);
    const retrySessionId = manager.getState().sessionId;
    expect(retrySessionId).toBeGreaterThan(firstSessionId);
    FakeWebSocket.instances[1].open();
    expect(manager.getState().state).toBe(CONNECTION_STATES.CONNECTED);

    FakeWebSocket.instances[1].drop({ code: 1001, reason: "server restart", wasClean: true });
    await flushPromises();
    await manager.cancel();
    vi.advanceTimersByTime(60_000);
    await flushPromises();
    expect(manager.getState()).toMatchObject({ state: CONNECTION_STATES.DISCONNECTED, userCancelled: true });
    expect(FakeWebSocket.instances).toHaveLength(2);
    await manager.destroy();
  });

  it("uses exponential retries capped at the configured maximum", async () => {
    vi.useFakeTimers();
    const manager = createManager({ retryMaxMs: 2_000 });
    await manager.connectWebSocket("ws://localhost:8080");
    FakeWebSocket.instances[0].drop();
    await flushPromises();
    expect(manager.getState().retryDelayMs).toBe(1_000);

    vi.advanceTimersByTime(1_000);
    await flushPromises();
    FakeWebSocket.instances[1].drop();
    await flushPromises();
    expect(manager.getState().retryDelayMs).toBe(2_000);

    vi.advanceTimersByTime(2_000);
    await flushPromises();
    FakeWebSocket.instances[2].drop();
    await flushPromises();
    expect(manager.getState().retryDelayMs).toBe(2_000);
    await manager.cancel();
    await manager.destroy();
  });

  it("reopens a lost WebSerial device, reports its USB target and releases reader resources", async () => {
    vi.useFakeTimers();
    const serial = new FakeSerial();
    const port = new FakePort();
    const manager = createManager({ serial });
    await manager.connectSerial({ port, baudRate: 115200 });
    await flushPromises();
    expect(manager.getState()).toMatchObject({
      state: CONNECTION_STATES.CONNECTED,
      transport: "WebSerial",
      target: "WebSerial VID 0x2341 / PID 0x0043 · 115200 baud"
    });

    const originalReader = port.readers[0];
    expect(serial.listeners.get("disconnect")?.size).toBe(1);
    serial.disconnect(port);
    await flushPromises();
    expect(manager.getState()).toMatchObject({
      state: CONNECTION_STATES.RECONNECTING,
      reason: expect.stringContaining("unplugged or disconnected")
    });
    expect(originalReader.cancelled).toBe(true);
    expect(originalReader.released).toBe(true);

    vi.advanceTimersByTime(1_000);
    await flushPromises();
    expect(port.openCount).toBe(2);
    expect(manager.getState().state).toBe(CONNECTION_STATES.CONNECTED);
    await manager.cancel();
    expect(port.closeCount).toBe(2);
    await manager.destroy();
  });

  it("reconnects when a WebSerial stream ends or a read rejects", async () => {
    vi.useFakeTimers();
    const serial = new FakeSerial();
    const port = new FakePort();
    const manager = createManager({ serial });
    await manager.connectSerial({ port });
    await flushPromises();

    port.readers[0].finish();
    await flushPromises();
    expect(manager.getState()).toMatchObject({
      state: CONNECTION_STATES.RECONNECTING,
      reason: expect.stringContaining("closed its readable stream")
    });

    vi.advanceTimersByTime(1_000);
    await flushPromises();
    expect(manager.getState().state).toBe(CONNECTION_STATES.CONNECTED);
    port.readers[1].fail(new TypeError("Stream failed."));
    await flushPromises();
    expect(manager.getState()).toMatchObject({
      state: CONNECTION_STATES.RECONNECTING,
      reason: expect.stringContaining("WebSerial read failed (TypeError: Stream failed.)")
    });
    await manager.cancel();
    await manager.destroy();
  });

  it("cleans up stale WebSocket listeners when a newer endpoint replaces the session", async () => {
    const manager = createManager();
    await manager.connectWebSocket("ws://localhost:8080");
    const oldSocket = FakeWebSocket.instances[0];
    const oldSessionId = manager.getState().sessionId;
    await manager.connectWebSocket("ws://localhost:8081");
    const newSocket = FakeWebSocket.instances[1];
    expect(oldSocket.listeners.get("close").size).toBe(0);
    newSocket.open();
    oldSocket.drop();
    expect(manager.getState()).toMatchObject({
      state: CONNECTION_STATES.CONNECTED,
      target: "ws://localhost:8081/"
    });
    expect(manager.getState().sessionId).toBeGreaterThan(oldSessionId);
    await manager.destroy();
  });

  it("publishes cancellation immediately and closes a port whose pending open later completes", async () => {
    let finishOpen;
    class PendingPort extends FakePort {
      open({ baudRate }) {
        this.openCount += 1;
        this.baudRate = baudRate;
        return new Promise((resolve) => {
          finishOpen = () => {
            this.isOpen = true;
            resolve();
          };
        });
      }
    }

    const port = new PendingPort();
    const manager = createManager({ serial: new FakeSerial() });
    const connect = manager.connectSerial({ port });
    await flushPromises();
    const cancel = manager.cancel();
    expect(manager.getState()).toMatchObject({
      state: CONNECTION_STATES.DISCONNECTED,
      userCancelled: true
    });

    finishOpen();
    await Promise.all([connect, cancel]);
    expect(port.closeCount).toBe(1);
    expect(manager.getState().state).toBe(CONNECTION_STATES.DISCONNECTED);
    await manager.destroy();
  });
});
