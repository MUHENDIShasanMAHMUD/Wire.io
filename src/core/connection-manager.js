import { describeSerialDisconnect, describeWebSocketClose } from "./disconnect-reasons.js";
import { validateWebSocketUrl } from "./websocket-url.js";

export const CONNECTION_STATES = Object.freeze({
  DISCONNECTED: "DISCONNECTED",
  CONNECTING: "CONNECTING",
  CONNECTED: "CONNECTED",
  RECONNECTING: "RECONNECTING"
});

/**
 * @typedef {Object} ConnectionSnapshot
 * @property {"DISCONNECTED"|"CONNECTING"|"CONNECTED"|"RECONNECTING"} state
 * @property {"WebSocket"|"WebSerial"|null} transport
 * @property {string} target
 * @property {"healthy"|"stalled"} health
 * @property {number|null} lastDataReceivedAt
 * @property {number} stalledSeconds
 * @property {boolean} intentionalPause
 * @property {boolean} userCancelled
 * @property {string} reason
 * @property {number} retryAttempt
 * @property {number} retryDelayMs
 * @property {number} incidentId
 * @property {number} sessionId Monotonic token; stale callbacks are ignored.
 */

const DEFAULT_RETRY_BASE_MS = 1_000;
const DEFAULT_RETRY_MAX_MS = 5_000;
const DEFAULT_STALL_THRESHOLD_MS = 15_000;
const DEFAULT_MONITOR_INTERVAL_MS = 250;

function errorText(error) {
  if (error instanceof Error) return error.message || error.name;
  return String(error);
}

function serialTarget(port, baudRate) {
  const info = port.getInfo?.() ?? {};
  const ids = [];
  if (Number.isInteger(info.usbVendorId)) ids.push(`VID 0x${info.usbVendorId.toString(16).padStart(4, "0")}`);
  if (Number.isInteger(info.usbProductId)) ids.push(`PID 0x${info.usbProductId.toString(16).padStart(4, "0")}`);
  return `WebSerial ${ids.length ? ids.join(" / ") : "device"} · ${baudRate} baud`;
}

/**
 * Owns one live transport and publishes immutable snapshots through subscribe().
 * Call connectWebSocket/connectSerial from their user gesture, send for commands,
 * setIntentionalPause for STOP/START, and cancel to stop retries and release resources.
 */
export function createConnectionManager({
  WebSocketCtor = globalThis.WebSocket,
  serial = globalThis.navigator?.serial,
  now = () => Date.now(),
  setTimeoutFn = globalThis.setTimeout.bind(globalThis),
  clearTimeoutFn = globalThis.clearTimeout.bind(globalThis),
  setIntervalFn = globalThis.setInterval.bind(globalThis),
  clearIntervalFn = globalThis.clearInterval.bind(globalThis),
  retryBaseMs = DEFAULT_RETRY_BASE_MS,
  retryMaxMs = DEFAULT_RETRY_MAX_MS,
  stallThresholdMs = DEFAULT_STALL_THRESHOLD_MS,
  monitorIntervalMs = DEFAULT_MONITOR_INTERVAL_MS,
  onData = () => {},
  onStateChange = () => {},
  onError = () => {}
} = {}) {
  let epoch = 0;
  let active = null;
  let config = null;
  let retryTimer = null;
  let monitorTimer = null;
  let retryScheduledAt = 0;
  let cleanupChain = Promise.resolve();
  let retryAttempt = 0;
  let incidentActive = false;
  let intentionalPause = false;
  let destroyed = false;
  let writeQueue = Promise.resolve();
  const subscribers = new Set();
  let state = {
    state: CONNECTION_STATES.DISCONNECTED,
    transport: null,
    target: "",
    health: "healthy",
    lastDataReceivedAt: null,
    stalledSeconds: 0,
    intentionalPause: false,
    userCancelled: false,
    reason: "",
    retryAttempt: 0,
    retryDelayMs: 0,
    incidentId: 0,
    sessionId: 0
  };

  function snapshot() {
    return { ...state };
  }

  function publish(patch) {
    state = { ...state, ...patch };
    const current = snapshot();
    try {
      onStateChange(current);
    } catch (error) {
      reportError(error);
    }
    for (const listener of subscribers) {
      try {
        listener(current);
      } catch (error) {
        reportError(error);
      }
    }
  }

  function isCurrent(sessionId, resource = null) {
    return !destroyed && epoch === sessionId && (!resource || active === resource);
  }

  function reportError(error) {
    onError(error instanceof Error ? error : new Error(errorText(error)));
  }

  function clearRetryTimer() {
    if (retryTimer !== null) clearTimeoutFn(retryTimer);
    retryTimer = null;
    retryScheduledAt = 0;
  }

  function stopMonitor() {
    if (monitorTimer !== null) clearIntervalFn(monitorTimer);
    monitorTimer = null;
  }

  function startMonitor() {
    stopMonitor();
    monitorTimer = setIntervalFn(monitor, monitorIntervalMs);
  }

  function monitor() {
    if (destroyed) return;
    if (state.state === CONNECTION_STATES.CONNECTED && state.lastDataReceivedAt !== null) {
      const elapsedMs = Math.max(0, now() - state.lastDataReceivedAt);
      const stalledSeconds = Math.floor(elapsedMs / 1_000);
      const health = !intentionalPause && elapsedMs >= stallThresholdMs ? "stalled" : "healthy";
      if (state.health !== health || state.stalledSeconds !== (health === "stalled" ? stalledSeconds : 0)) {
        publish({ health, stalledSeconds: health === "stalled" ? stalledSeconds : 0 });
      }
      return;
    }
    if (state.state === CONNECTION_STATES.RECONNECTING && retryTimer !== null) {
      const retryDelayMs = Math.max(0, retryScheduledAt - now());
      if (Math.ceil(state.retryDelayMs / 1_000) !== Math.ceil(retryDelayMs / 1_000)) {
        publish({ retryDelayMs });
      }
    }
  }

  function markConnected(sessionId, resource) {
    if (!isCurrent(sessionId, resource)) return;
    incidentActive = false;
    retryAttempt = 0;
    publish({
      state: CONNECTION_STATES.CONNECTED,
      transport: resource.transport,
      target: resource.target,
      health: "healthy",
      lastDataReceivedAt: now(),
      stalledSeconds: 0,
      intentionalPause,
      userCancelled: false,
      reason: "",
      retryAttempt: 0,
      retryDelayMs: 0,
      sessionId
    });
  }

  function receive(sessionId, resource, data) {
    if (!isCurrent(sessionId, resource) || state.state !== CONNECTION_STATES.CONNECTED) return;
    const receivedAt = now();
    const recovering = state.health === "stalled";
    state = {
      ...state,
      lastDataReceivedAt: receivedAt,
      health: "healthy",
      stalledSeconds: 0
    };
    if (recovering) publish({ health: "healthy", stalledSeconds: 0 });
    try {
      onData({ transport: resource.transport, data, sessionId });
    } catch (error) {
      reportError(error);
    }
  }

  async function cleanupResource(resource) {
    if (!resource) return;
    for (const [type, listener] of resource.listeners) {
      resource.connection?.removeEventListener(type, listener);
    }
    resource.listeners.length = 0;
    if (resource.connection) {
      try {
        if (resource.connection.readyState === WebSocketCtor?.CONNECTING
          || resource.connection.readyState === WebSocketCtor?.OPEN) {
          resource.connection.close();
        }
      } catch (error) {
        reportError(error);
      }
    }
    if (resource.reader) {
      try {
        await resource.reader.cancel();
      } catch (error) {
        if (error?.name !== "InvalidStateError") reportError(error);
      }
      try {
        resource.reader.releaseLock();
      } catch (error) {
        reportError(error);
      }
      resource.reader = null;
    }
    if (resource.port && resource.opened) {
      try {
        await resource.port.close();
      } catch (error) {
        reportError(error);
      } finally {
        resource.opened = false;
      }
    }
  }

  function scheduleRetry(sessionId, delay) {
    retryScheduledAt = now() + delay;
    publish({
      state: CONNECTION_STATES.RECONNECTING,
      retryAttempt,
      retryDelayMs: delay,
      sessionId
    });
    retryTimer = setTimeoutFn(() => {
      retryTimer = null;
      retryScheduledAt = 0;
      if (!isCurrent(sessionId) || state.userCancelled) return;
      void attempt(sessionId, true);
    }, delay);
  }

  /**
   * The only resource teardown path. It invalidates listeners before awaiting cleanup,
   * then either publishes DISCONNECTED or schedules the next bounded reconnect attempt.
   */
  async function teardownConnection({
    sessionId,
    reason = "",
    keepDisconnectBanner = false,
    allowAutoReconnect = false,
    userCancelled = false,
    expectedResource = null,
    publishState = true
  }) {
    if (!isCurrent(sessionId)) return;
    if (expectedResource && active !== expectedResource) return;
    const resource = active;
    active = null;
    clearRetryTimer();
    if (!allowAutoReconnect) stopMonitor();
    const finalTransition = publishState && (!allowAutoReconnect || userCancelled);
    if (finalTransition) {
      retryAttempt = 0;
      incidentActive = false;
      publish({
        state: CONNECTION_STATES.DISCONNECTED,
        health: "healthy",
        stalledSeconds: 0,
        lastDataReceivedAt: null,
        reason: keepDisconnectBanner ? reason : "",
        intentionalPause,
        userCancelled,
        retryAttempt: 0,
        retryDelayMs: 0,
        sessionId
      });
    }

    const cleanup = cleanupChain.then(() => cleanupResource(resource));
    cleanupChain = cleanup.catch((error) => reportError(error));
    await cleanup;
    if (!isCurrent(sessionId)) return;
    if (publishState && allowAutoReconnect && !userCancelled) {
      if (!incidentActive) {
        incidentActive = true;
        state = { ...state, incidentId: state.incidentId + 1 };
      }
      retryAttempt += 1;
      const delay = Math.min(retryMaxMs, retryBaseMs * (2 ** (retryAttempt - 1)));
      publish({
        state: CONNECTION_STATES.RECONNECTING,
        health: "healthy",
        stalledSeconds: 0,
        lastDataReceivedAt: null,
        reason: keepDisconnectBanner ? reason : "",
        userCancelled: false,
        retryAttempt,
        retryDelayMs: delay,
        sessionId
      });
      scheduleRetry(sessionId, delay);
      return;
    }
    if (publishState && !finalTransition) {
      publish({
        state: CONNECTION_STATES.DISCONNECTED,
        health: "healthy",
        stalledSeconds: 0,
        lastDataReceivedAt: null,
        reason: keepDisconnectBanner ? reason : "",
        userCancelled,
        retryAttempt: 0,
        retryDelayMs: 0,
        sessionId
      });
      retryAttempt = 0;
      incidentActive = false;
    }
  }

  function unexpectedDisconnect(sessionId, resource, reason) {
    if (!isCurrent(sessionId, resource)) return;
    void teardownConnection({
      sessionId,
      reason,
      keepDisconnectBanner: true,
      allowAutoReconnect: true,
      expectedResource: resource
    });
  }

  async function attempt(sessionId, reconnecting) {
    if (!isCurrent(sessionId) || !config) return;
    const attemptId = ++epoch;
    startMonitor();
    publish({
      state: reconnecting ? CONNECTION_STATES.RECONNECTING : CONNECTION_STATES.CONNECTING,
      sessionId: attemptId,
      retryDelayMs: 0,
      transport: config.transport,
      target: config.target
    });
    const currentConfig = config;

    if (currentConfig.transport === "WebSocket") {
      let connection;
      try {
        connection = new WebSocketCtor(currentConfig.endpoint);
      } catch (error) {
        unexpectedDisconnect(attemptId, null, `Could not create WebSocket connection: ${errorText(error)}.`);
        return;
      }
      const resource = {
        transport: "WebSocket",
        target: currentConfig.endpoint,
        connection,
        listeners: [],
        hadError: false,
        sessionId: attemptId
      };
      active = resource;
      resource.listeners.push(["open", () => markConnected(attemptId, resource)]);
      resource.listeners.push(["message", (event) => receive(attemptId, resource, event.data)]);
      resource.listeners.push(["error", () => {
        if (!isCurrent(attemptId, resource)) return;
        resource.hadError = true;
        unexpectedDisconnect(attemptId, resource, "The browser reported a WebSocket network or server error.");
      }]);
      resource.listeners.push(["close", (event) => {
        if (!isCurrent(attemptId, resource)) return;
        unexpectedDisconnect(attemptId, resource, describeWebSocketClose(event, resource.hadError));
      }]);
      for (const [type, listener] of resource.listeners) connection.addEventListener(type, listener);
      connection.binaryType = "arraybuffer";
      return;
    }

    const resource = {
      transport: "WebSerial",
      target: currentConfig.target,
      port: currentConfig.port,
      reader: null,
      listeners: [],
      sessionId: attemptId,
      opened: false
    };
    active = resource;
    try {
      await resource.port.open({ baudRate: currentConfig.baudRate });
      resource.opened = true;
      if (!isCurrent(attemptId, resource)) {
        await cleanupResource(resource);
        return;
      }
      resource.target = serialTarget(resource.port, currentConfig.baudRate);
      publish({ target: resource.target, sessionId: attemptId });
      if (!resource.port.readable) throw new Error("The WebSerial port opened without a readable stream.");
      resource.reader = resource.port.readable.getReader();
      markConnected(attemptId, resource);
      void readSerial(attemptId, resource);
    } catch (error) {
      if (!isCurrent(attemptId, resource)) return;
      unexpectedDisconnect(
        attemptId,
        resource,
        describeSerialDisconnect(error, {
          deviceRemoved: error?.name === "NetworkError",
          phase: resource.reader ? "read" : "open"
        })
      );
    }
  }

  async function readSerial(sessionId, resource) {
    try {
      while (isCurrent(sessionId, resource)) {
        const { value, done } = await resource.reader.read();
        if (!isCurrent(sessionId, resource)) return;
        if (done) {
          unexpectedDisconnect(sessionId, resource, describeSerialDisconnect(null, { streamEnded: true }));
          return;
        }
        if (value?.byteLength) receive(sessionId, resource, value);
      }
    } catch (error) {
      if (isCurrent(sessionId, resource)) {
        unexpectedDisconnect(
          sessionId,
          resource,
          describeSerialDisconnect(error, { deviceRemoved: error?.name === "NetworkError" })
        );
      }
    }
  }

  function beginSession(nextConfig) {
    clearRetryTimer();
    stopMonitor();
    const sessionId = ++epoch;
    config = nextConfig;
    intentionalPause = false;
    retryAttempt = 0;
    incidentActive = false;
    publish({
      state: CONNECTION_STATES.CONNECTING,
      transport: nextConfig.transport,
      target: nextConfig.target,
      health: "healthy",
      lastDataReceivedAt: null,
      stalledSeconds: 0,
      intentionalPause: false,
      userCancelled: false,
      reason: "",
      retryAttempt: 0,
      retryDelayMs: 0,
      sessionId
    });
    const ready = teardownConnection({
      sessionId,
      reason: "",
      keepDisconnectBanner: false,
      allowAutoReconnect: false,
      publishState: false
    });
    return { sessionId, ready };
  }

  async function connectWebSocket(endpoint) {
    if (destroyed) throw new Error("Connection manager has been destroyed.");
    const validatedEndpoint = validateWebSocketUrl(endpoint).href;
    const session = beginSession({ transport: "WebSocket", endpoint: validatedEndpoint, target: validatedEndpoint });
    await session.ready;
    if (isCurrent(session.sessionId)) await attempt(session.sessionId, false);
    return session.sessionId;
  }

  async function connectSerial({ port = null, baudRate = 115200 } = {}) {
    if (destroyed) throw new Error("Connection manager has been destroyed.");
    if (!serial) throw new Error("WebSerial is not supported in this browser.");
    if (!Number.isInteger(baudRate) || baudRate <= 0) throw new RangeError("WebSerial baud rate must be a positive integer.");
    const portPromise = port ? Promise.resolve(port) : serial.requestPort();
    const session = beginSession({
      transport: "WebSerial",
      port,
      baudRate,
      target: port ? serialTarget(port, baudRate) : "Selecting WebSerial device"
    });
    try {
      const selectedPort = await portPromise;
      if (!isCurrent(session.sessionId)) return session.sessionId;
      config = { ...config, port: selectedPort, target: serialTarget(selectedPort, baudRate) };
      publish({ target: config.target, sessionId: session.sessionId });
      await session.ready;
      if (isCurrent(session.sessionId)) await attempt(session.sessionId, false);
    } catch (error) {
      if (!isCurrent(session.sessionId)) return session.sessionId;
      const cancelled = error?.name === "AbortError" || error?.name === "NotFoundError";
      if (!cancelled) reportError(error);
      config = null;
      await teardownConnection({
        sessionId: session.sessionId,
        reason: cancelled ? "WebSerial device selection was cancelled." : `WebSerial device selection failed: ${errorText(error)}.`,
        keepDisconnectBanner: false,
        allowAutoReconnect: false,
        userCancelled: cancelled
      });
    }
    return session.sessionId;
  }

  async function cancel() {
    if (destroyed) return;
    const sessionId = ++epoch;
    config = null;
    intentionalPause = false;
    await teardownConnection({
      sessionId,
      reason: "",
      keepDisconnectBanner: false,
      allowAutoReconnect: false,
      userCancelled: true
    });
  }

  function setIntentionalPause(paused) {
    intentionalPause = Boolean(paused);
    const lastDataReceivedAt = !intentionalPause && state.state === CONNECTION_STATES.CONNECTED ? now() : state.lastDataReceivedAt;
    publish({
      intentionalPause,
      health: "healthy",
      stalledSeconds: 0,
      lastDataReceivedAt
    });
  }

  async function send(command) {
    const resource = active;
    const sessionId = epoch;
    if (!resource || state.state !== CONNECTION_STATES.CONNECTED) {
      return { sent: false, message: "No writable live connection is active." };
    }
    try {
      if (resource.transport === "WebSocket") {
        const payload = command.textPayload !== null ? command.textPayload : command.bytes;
        resource.connection.send(payload);
      } else {
        const write = writeQueue.then(async () => {
          if (!isCurrent(sessionId, resource) || !resource.port.writable) {
            throw new Error("WebSerial writable stream is no longer available.");
          }
          const writer = resource.port.writable.getWriter();
          try {
            await writer.write(command.bytes);
          } finally {
            writer.releaseLock();
          }
        });
        writeQueue = write.catch(() => {});
        await write;
      }
      if (!isCurrent(sessionId, resource)) return { sent: false, message: "Connection changed before the command completed." };
      const text = command.textPayload?.trim().toUpperCase();
      const operation = text?.match(/^(START|STOP)(?:\s|$)/)?.[1];
      if (operation === "STOP") setIntentionalPause(true);
      if (operation === "START") setIntentionalPause(false);
      return { sent: true, transport: resource.transport };
    } catch (error) {
      if (isCurrent(sessionId, resource)) {
        unexpectedDisconnect(sessionId, resource, `${resource.transport} command failed: ${errorText(error)}.`);
      }
      throw error;
    }
  }

  function isActive(transport, sessionId = state.sessionId) {
    return state.state === CONNECTION_STATES.CONNECTED
      && active?.transport === transport
      && active.sessionId === sessionId;
  }

  const serialDisconnectListener = (event) => {
    if (active?.transport !== "WebSerial" || active.port !== event.port) return;
    unexpectedDisconnect(
      active.sessionId,
      active,
      describeSerialDisconnect(null, { deviceRemoved: true })
    );
  };
  serial?.addEventListener?.("disconnect", serialDisconnectListener);

  /** Subscribe to lifecycle/health snapshots; use onData for each incoming transport payload. */
  function subscribe(listener) {
    subscribers.add(listener);
    return () => subscribers.delete(listener);
  }

  async function destroy() {
    if (destroyed) return;
    await cancel();
    destroyed = true;
    stopMonitor();
    clearRetryTimer();
    serial?.removeEventListener?.("disconnect", serialDisconnectListener);
    subscribers.clear();
  }

  return {
    getState: snapshot,
    subscribe,
    connectWebSocket,
    connectSerial,
    cancel,
    send,
    setIntentionalPause,
    isActive,
    destroy
  };
}
