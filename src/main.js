import { TelemetryBuffer } from "./core/ring-buffer.js";
import { MAX_IMPORT_BYTES, MAX_LINE_CHARS, MAX_PENDING_LINES, MAX_SAMPLES, MAX_STREAM_RATE } from "./core/limits.js";
import { createParserClient } from "./core/worker-client.js";
import { loadSession, saveSession } from "./core/storage.js";
import { evaluateRules } from "./core/rules.js";
import { validateWebSocketUrl } from "./core/websocket-url.js";
import { CHART_CHANNELS, missingChartChannels } from "./core/telemetry-mapping.js";
import { interpolateValueTransition } from "./core/chart-interpolation.js";
import { CONNECTION_STATES, createConnectionManager } from "./core/connection-manager.js";
import { createToastManager } from "./toasts.js";

const $ = (selector) => document.querySelector(selector);
const buffer = new TelemetryBuffer();
const parser = createParserClient();
const canvas = $("#scope");
const context = canvas.getContext("2d", { alpha: false });
const sourceStatus = $("#source-status");
const statusDot = $("#status-dot");
const notice = $("#notice");
const mappingStatus = $("#mapping-status");
const consoleToggle = $("#console-toggle");
const autoOpenButton = $("#console-auto-open");
const toastManager = createToastManager();
const samples = () => buffer.toArray();
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const hardwareCores = navigator.hardwareConcurrency || 2;
const AUTO_OPEN_KEY = "wire.io.console.auto-open-rx.v1";
let performanceMode = reducedMotion || hardwareCores <= 4;
let autoOpenOnRx = true;
let simulatorPaused = false;
let importedSession = false;
let selectedIndex = null;
let spatialView = null;
let commandConsole = null;
let consoleMounting = null;
let consoleDismissed = false;
let mappingWarning = "";
let latestSampleOrigin = "simulator";
const chartTransitions = new Map();
let simFrame = 0;
let chartFrame = 0;
let lastSampleAt = 0;
let uiDrawAt = 0;
let lastUiRenderAt = 0;
let streamWindowAt = Date.now();
let streamWindowCount = 0;
let pendingLines = 0;
let lastPersistAt = 0;
let lastSampleReceivedAt = 0;
let decoder = new TextDecoder();
const encoder = new TextEncoder();
let serialText = "";
let voltageAlarmActive = false;
const safetyRules = [{ id: "bus-voltage-high", label: "Bus voltage above 3.50 V", field: "busV", operator: ">", threshold: 3.5 }];

$("#core-count").textContent = String(hardwareCores);
$("#performance-toggle").setAttribute("aria-pressed", String(performanceMode));
document.body.classList.toggle("performance-mode", performanceMode);
$("#performance-toggle").textContent = `PERFORMANCE: ${performanceMode ? "ULTRA-LITE" : "NORMAL"}`;

try {
  const savedAutoOpen = localStorage.getItem(AUTO_OPEN_KEY);
  if (savedAutoOpen !== null) autoOpenOnRx = savedAutoOpen === "true";
} catch {
  autoOpenOnRx = true;
}
autoOpenButton.setAttribute("aria-pressed", String(autoOpenOnRx));
autoOpenButton.textContent = `Auto-open console on RX · ${autoOpenOnRx ? "ON" : "OFF"}`;

function message(text) {
  notice.textContent = text;
}

let dismissedIncidentId = null;
let dismissedStallSessionId = null;
let renderedSessionId = 0;
const connectionManager = createConnectionManager({
  onData: handleTransportData,
  onStateChange: renderConnectionState,
  onError: (error) => {
    message(error.message);
    toastManager.notify({
      key: "connection-operation-error",
      type: "error",
      title: "Connection operation failed",
      message: error.message
    });
  }
});

function currentTransport() {
  const state = connectionManager.getState();
  if (state.state !== CONNECTION_STATES.CONNECTED) {
    return state.state === CONNECTION_STATES.DISCONNECTED
      ? "OFFLINE · SIMULATOR"
      : `${state.state} · ${state.transport ?? "LIVE LINK"}`;
  }
  return `${state.transport.toUpperCase()} · CONNECTED`;
}

function spatialSourceLabel() {
  const state = connectionManager.getState();
  if (selectedIndex !== null) return "TIME TRAVEL / RECORDED";
  if (state.state === CONNECTION_STATES.CONNECTED) return `LIVE STREAM · ${state.transport.toUpperCase()} · SIMULATOR PAUSED`;
  if (state.state === CONNECTION_STATES.CONNECTING || state.state === CONNECTION_STATES.RECONNECTING) return `${state.state} · SIMULATOR PAUSED`;
  if (importedSession) return "RECORDED SESSION";
  if (simulatorPaused) return "SIMULATOR PAUSED · NO LIVE LINK";
  return "SIMULATOR";
}

function refreshSpatialView(frame = null) {
  if (!spatialView) return;
  const selectedFrame = selectedIndex !== null && buffer.size
    ? buffer.at(Math.min(selectedIndex, buffer.size - 1))
    : frame ?? (buffer.size ? buffer.at(buffer.size - 1) : null);
  let origin = selectedIndex === null ? latestSampleOrigin : "recorded";
  if (origin === "live" && connectionManager.getState().state !== CONNECTION_STATES.CONNECTED) origin = "recorded";
  spatialView.update({
    sample: selectedFrame,
    source: spatialSourceLabel(),
    origin,
    historical: selectedIndex !== null
  });
}

function renderConnectionState(state) {
  if (state.sessionId !== renderedSessionId) {
    serialText = "";
    decoder = new TextDecoder();
    renderedSessionId = state.sessionId;
  }
  const statusText = state.state === CONNECTION_STATES.CONNECTED
    ? `CONNECTED · ${state.transport.toUpperCase()} · ${state.intentionalPause ? "PAUSED" : state.health.toUpperCase()}${state.health === "stalled" ? ` · ${state.stalledSeconds}s` : ""}`
    : state.state === CONNECTION_STATES.RECONNECTING
      ? `RECONNECTING · ${state.transport.toUpperCase()} · ${state.retryDelayMs > 0 ? `RETRY IN ${Math.ceil(state.retryDelayMs / 1_000)}s` : "RETRYING"}`
      : state.state === CONNECTION_STATES.CONNECTING
        ? `CONNECTING · ${state.transport.toUpperCase()}`
        : importedSession
          ? "RECORDED SESSION · NO LIVE LINK"
          : simulatorPaused ? "SIMULATOR PAUSED · NO LIVE LINK" : "SIMULATOR ACTIVE · NO LIVE LINK";
  sourceStatus.textContent = statusText;
  sourceStatus.dataset.state = state.state.toLowerCase();
  sourceStatus.dataset.health = state.health;
  statusDot.dataset.state = state.state.toLowerCase();
  statusDot.dataset.health = state.health;
  statusDot.classList.toggle("offline", state.state !== CONNECTION_STATES.CONNECTED || state.health === "stalled");
  const targetLabel = state.state === CONNECTION_STATES.DISCONNECTED ? "LAST TARGET" : "TARGET";
  $("#connection-target").textContent = state.target ? `${targetLabel} · ${state.target}` : "TARGET · NONE";
  const cancelButton = $("#connection-cancel");
  cancelButton.hidden = state.state === CONNECTION_STATES.DISCONNECTED;
  cancelButton.textContent = state.state === CONNECTION_STATES.CONNECTING
    ? "Cancel connection"
    : state.state === CONNECTION_STATES.RECONNECTING ? "Cancel reconnect" : "Disconnect";
  commandConsole?.setTransport(currentTransport());
  refreshSpatialView();

  if (state.state === CONNECTION_STATES.CONNECTED) {
    importedSession = false;
    toastManager.dismiss("live-disconnected");
    dismissedIncidentId = null;
  }
  if (state.health === "healthy") dismissedStallSessionId = null;
  if (state.health === "stalled" && state.state === CONNECTION_STATES.CONNECTED && dismissedStallSessionId !== state.sessionId) {
    toastManager.notify({
      key: "live-stalled",
      type: "warning",
      title: "STREAM STALLED",
      message: `Warning: No data received for 15s · ${state.stalledSeconds}s since the last data.`,
      persistent: true,
      onDismiss: () => { dismissedStallSessionId = state.sessionId; }
    });
  } else {
    toastManager.dismiss("live-stalled");
  }
  if (state.state === CONNECTION_STATES.RECONNECTING && state.incidentId > 0 && dismissedIncidentId !== state.incidentId) {
    const retryStatus = state.retryDelayMs > 0
      ? `Retry ${state.retryAttempt + 1} in ${Math.ceil(state.retryDelayMs / 1_000)}s.`
      : `Retry attempt ${state.retryAttempt + 1} is in progress.`;
    toastManager.notify({
      key: "live-disconnected",
      type: "error",
      title: `${state.transport} disconnected`,
      message: `${state.reason} Target: ${state.target}. ${retryStatus}`,
      persistent: true,
      dismissOnOutside: true,
      actionLabel: "Cancel reconnect",
      onAction: () => { void connectionManager.cancel(); },
      onDismiss: () => { dismissedIncidentId = state.incidentId; }
    });
  } else if (state.state === CONNECTION_STATES.DISCONNECTED) {
    toastManager.dismiss("live-disconnected");
  }
}

async function sendConsoleCommand(command) {
  const result = await connectionManager.send(command);
  if (!result.sent) return { ...result, message: `${result.message} Connect WebSerial or WebSocket; simulator mode does not transmit.` };
  return result;
}

async function ensureConsole() {
  if (commandConsole) return commandConsole;
  if (!consoleMounting) {
    consoleMounting = import("./console.js").then(({ mountConsole }) => {
      commandConsole = mountConsole({
        onSend: sendConsoleCommand,
        onClose: () => {
          consoleDismissed = true;
          consoleToggle.setAttribute("aria-expanded", "false");
        }
      });
      commandConsole.setTransport(currentTransport());
      return commandConsole;
    }).catch((error) => {
      message(`Command console unavailable: ${error.message}`);
      toastManager.notify({
        key: "console-load-error",
        type: "error",
        title: "Console unavailable",
        message: "The TX/RX console could not be loaded."
      });
      return null;
    }).finally(() => {
      consoleMounting = null;
    });
  }
  return consoleMounting;
}

function maybeAutoOpenConsole(instance) {
  if (!autoOpenOnRx || consoleDismissed || instance.isPaused() || instance.isVisible()) return;
  instance.show({ focus: false });
  consoleToggle.setAttribute("aria-expanded", "true");
}

function recordRx(text, bytes, lines, link, format = "TEXT") {
  if (commandConsole) {
    commandConsole.logRx(text, bytes, lines, link, format);
    maybeAutoOpenConsole(commandConsole);
    return;
  }
  void ensureConsole().then((instance) => {
    if (!instance) return;
    instance.logRx(text, bytes, lines, link, format);
    maybeAutoOpenConsole(instance);
  });
}

function isActiveLink(link, sessionId) {
  return connectionManager.isActive(link, sessionId);
}

renderConnectionState(connectionManager.getState());

function setMappingWarning(text) {
  if (mappingWarning === text) return;
  mappingWarning = text;
  mappingStatus.hidden = false;
  mappingStatus.textContent = text;
  toastManager.notify({
    key: "telemetry-mapping-mismatch",
    type: "warning",
    title: "CHART MAPPING WARNING",
    message: text,
    persistent: true,
    pulse: !reducedMotion
  });
}

function clearMappingWarning() {
  if (!mappingWarning) return;
  mappingWarning = "";
  mappingStatus.hidden = true;
  mappingStatus.textContent = "";
  toastManager.dismiss("telemetry-mapping-mismatch");
}

function pushSample(sample, origin = "simulator") {
  const previous = buffer.size ? buffer.at(buffer.size - 1) : null;
  const receivedAt = performance.now();
  const sampleInterval = previous ? sample.timestamp - previous.timestamp : 0;
  const transitionDuration = Math.max(80, Math.min(500, sampleInterval > 0 ? sampleInterval : 120));
  for (const channel of CHART_CHANNELS) {
    const target = sample.values?.[channel];
    if (!Number.isFinite(target)) {
      chartTransitions.delete(channel);
      continue;
    }
    const existing = chartTransitions.get(channel);
    const current = existing
      ? interpolateValueTransition(existing, receivedAt)
      : previous?.values?.[channel];
    chartTransitions.set(channel, {
      from: Number.isFinite(current) ? current : target,
      to: target,
      startedAt: receivedAt,
      duration: transitionDuration
    });
  }
  lastSampleReceivedAt = receivedAt;
  if (buffer.size === buffer.capacity && selectedIndex !== null) {
    selectedIndex = Math.max(0, selectedIndex - 1);
  }
  buffer.push(sample);
  latestSampleOrigin = origin;
  refreshSpatialView(sample);
  const voltageAlarm = evaluateRules(sample, safetyRules).length > 0;
  if (voltageAlarm && !voltageAlarmActive) message("Rule triggered: bus voltage above 3.50 V.");
  voltageAlarmActive = voltageAlarm;
  if (selectedIndex === null && Date.now() - lastUiRenderAt >= 100) {
    lastUiRenderAt = Date.now();
    renderLatest();
    $("#buffer-count").textContent = `${buffer.size.toLocaleString()} / ${MAX_SAMPLES.toLocaleString()}`;
    $("#time-scrubber").value = String(Math.max(0, buffer.size - 1));
  }
  $("#time-scrubber").max = String(Math.max(0, buffer.size - 1));
  if (Date.now() - lastPersistAt > 5_000 && buffer.size > 0) {
    lastPersistAt = Date.now();
    saveSession(samples()).catch(() => {
      $("#storage-status").textContent = "Unavailable";
    });
  }
}

function valueFor(sample, key) {
  const value = sample?.values?.[key];
  return Number.isFinite(value) ? value : null;
}

function format(value, digits = 2) {
  return Number.isFinite(value) ? value.toFixed(digits) : "—";
}

function renderLatest() {
  if (!buffer.size) return;
  const index = selectedIndex === null ? buffer.size - 1 : Math.min(selectedIndex, buffer.size - 1);
  const frame = buffer.at(index);
  refreshSpatialView(frame);
  const voltage = valueFor(frame, "busV");
  const temperature = valueFor(frame, "temp");
  const axisX = valueFor(frame, "axisX");
  const axisY = valueFor(frame, "axisY");
  const axisZ = valueFor(frame, "axisZ");
  $("#voltage-value").textContent = format(voltage);
  $("#temperature-value").textContent = format(temperature, 1);
  $("#axis-x-value").textContent = format(axisX, 3);
  $("#axis-y-value").textContent = format(axisY, 3);
  $("#axis-z-value").textContent = format(axisZ, 3);
  $("#voltage-bar").style.width = `${Math.max(0, Math.min(100, (voltage ?? 0) / 15 * 100))}%`;
  $("#temperature-bar").style.width = `${Math.max(0, Math.min(100, (temperature ?? 0) / 80 * 100))}%`;
  $("#axis-x-bar").style.width = `${Math.max(0, Math.min(100, ((axisX ?? -2) + 2) / 4 * 100))}%`;
  $("#axis-y-bar").style.width = `${Math.max(0, Math.min(100, ((axisY ?? -2) + 2) / 4 * 100))}%`;
  $("#axis-z-bar").style.width = `${Math.max(0, Math.min(100, ((axisZ ?? -2) + 2) / 4 * 100))}%`;
  $("#time-readout").textContent = selectedIndex === null ? "LIVE" : new Date(frame.timestamp).toLocaleTimeString();
  $("#packet-count").textContent = `${buffer.size} FRAMES`;
  const rows = $("#packet-rows");
  const recent = Array.from({ length: Math.min(5, buffer.size) }, (_, index) => buffer.at(buffer.size - index - 1));
  rows.replaceChildren(...recent.map((item) => {
    const row = document.createElement("tr");
    const values = [
      new Date(item.timestamp).toLocaleTimeString(),
      format(valueFor(item, "busV")),
      format(valueFor(item, "temp"), 1),
      format(valueFor(item, "axisX"), 3),
      format(valueFor(item, "axisY"), 3),
      format(valueFor(item, "axisZ"), 3)
    ];
    for (const value of values) {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    }
    return row;
  }));
}

function resizeCanvas() {
  const rect = canvas.getBoundingClientRect();
  const scale = Math.min(window.devicePixelRatio || 1, performanceMode ? 1 : 2);
  canvas.width = Math.max(1, Math.floor(rect.width * scale));
  canvas.height = Math.max(1, Math.floor(rect.height * scale));
  context.setTransform(scale, 0, 0, scale, 0, 0);
}

function drawChart(now) {
  if (now - uiDrawAt < (performanceMode ? 100 : 1000 / 60)) return;
  uiDrawAt = now;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  context.clearRect(0, 0, width, height);
  context.strokeStyle = "#183035";
  context.lineWidth = 1;
  for (let index = 1; index < 5; index += 1) {
    const y = (height / 5) * index;
    context.beginPath();
    context.moveTo(0, y);
    context.lineTo(width, y);
    context.stroke();
  }
  const end = selectedIndex === null ? buffer.size : Math.min(selectedIndex + 1, buffer.size);
  if (!end) return;
  const latest = buffer.at(end - 1);
  const chartEnd = selectedIndex === null
    ? latest.timestamp + (lastSampleReceivedAt ? Math.max(0, now - lastSampleReceivedAt) : 0)
    : latest.timestamp;
  const chartStart = chartEnd - 10_000;
  let visibleStart = Math.max(0, end - 600);
  while (visibleStart < end - 1 && buffer.at(visibleStart).timestamp < chartStart) visibleStart += 1;
  const visible = Array.from({ length: end - visibleStart }, (_, index) => buffer.at(visibleStart + index));
  if (selectedIndex === null && visible.length) {
    const newest = visible[visible.length - 1];
    const values = { ...newest.values };
    for (const channel of CHART_CHANNELS) {
      const animated = interpolateValueTransition(chartTransitions.get(channel), now);
      if (Number.isFinite(animated) && Number.isFinite(values[channel])) values[channel] = animated;
    }
    visible[visible.length - 1] = { timestamp: chartEnd, values };
  }
  const chartDuration = Math.max(1, chartEnd - chartStart);
  const channels = [
    { key: "busV", color: "#53f5c7", min: 0, max: 15 },
    { key: "temp", color: "#ffbf68", min: 10, max: 55 },
    { key: "axisX", color: "#66b9ff", min: -2, max: 2 },
    { key: "axisY", color: "#ff718d", min: -2, max: 2 },
    { key: "axisZ", color: "#b697ff", min: -2, max: 2 }
  ];
  for (const channel of channels) {
    context.beginPath();
    context.strokeStyle = channel.color;
    context.lineWidth = 1.5;
    context.lineCap = "round";
    context.lineJoin = "round";
    let hasPrevious = false;
    visible.forEach((frame) => {
      const value = valueFor(frame, channel.key);
      if (value === null) {
        hasPrevious = false;
        return;
      }
      const x = Math.max(0, Math.min(width, ((frame.timestamp - chartStart) / chartDuration) * width));
      const y = height - Math.max(0, Math.min(1, (value - channel.min) / (channel.max - channel.min))) * (height - 10) - 5;
      if (!hasPrevious) context.moveTo(x, y);
      else context.lineTo(x, y);
      hasPrevious = true;
    });
    context.stroke();
  }
  $("#render-load").textContent = performanceMode ? "LITE · 10 FPS" : "NOMINAL · 60 FPS";
}

function requestRedraw(time) {
  drawChart(time);
  chartFrame = requestAnimationFrame(requestRedraw);
}

function simulate(time) {
  if (!simulatorPaused && time - lastSampleAt >= 1000 / 60) {
    lastSampleAt = time;
    const seconds = time / 1000;
    const noise = (Math.random() - 0.5) * 0.08;
    pushSample({
      timestamp: Date.now(),
      values: {
        busV: 3.3 + Math.sin(seconds * 1.4) * 0.18 + noise,
        temp: 32 + Math.sin(seconds * 0.18) * 5 + noise * 4,
        axisZ: Math.sin(seconds * 2.2) * 0.8 + noise
      }
    });
  }
  simFrame = requestAnimationFrame(simulate);
}

function acceptStreamText(text, byteLength = encoder.encode(text).byteLength, link = "", shouldLog = true, sessionId = null) {
  if (shouldLog) {
    const lines = Math.max(1, text.split(/\r\n|\r|\n/).length);
    const trimmed = text.trimStart();
    const format = trimmed.startsWith("{") || trimmed.startsWith("[") ? "JSON" : "TEXT";
    recordRx(text, byteLength, lines, link, format);
  }
  if (text.length > MAX_LINE_CHARS) {
    message("Frame rejected: line exceeds the 4 KB limit.");
    if (isActiveLink(link, sessionId)) setMappingWarning("Incoming frame exceeds the 4 KB limit and cannot be plotted.");
    return;
  }
  const now = Date.now();
  if (now - streamWindowAt >= 1000) {
    streamWindowAt = now;
    streamWindowCount = 0;
  }
  streamWindowCount += 1;
  if (streamWindowCount > MAX_STREAM_RATE || pendingLines >= MAX_PENDING_LINES) {
    message("Incoming stream is over the safety limit; excess frames are being dropped.");
    return;
  }
  pendingLines += 1;
  parser.parseLine(text).then((response) => {
    if (link && !isActiveLink(link, sessionId)) return;
    if (response.error) {
      message(`Frame rejected: ${response.error}`);
      if (isActiveLink(link, sessionId)) setMappingWarning(`Incoming frame is not supported telemetry: ${response.error}`);
      return;
    }
    if (response.result) {
      if (link && isActiveLink(link, sessionId)) {
        const missing = missingChartChannels(response.result.values);
        if (missing.length) {
          setMappingWarning(`Frame parsed, but chart channels are missing numeric fields: ${missing.join(", ")}.`);
        } else {
          clearMappingWarning();
        }
      }
      pushSample(response.result, link ? "live" : "recorded");
    }
  }).catch((error) => {
    if (link && !isActiveLink(link, sessionId)) return;
    message(`Frame rejected: ${error.message}`);
    if (isActiveLink(link, sessionId)) setMappingWarning("Incoming frame could not be parsed as supported telemetry.");
  }).finally(() => { pendingLines = Math.max(0, pendingLines - 1); });
}

function handleTransportData({ transport, data, sessionId }) {
  if (transport === "WebSerial") {
    serialText += decoder.decode(data, { stream: true });
    if (serialText.length > MAX_LINE_CHARS * 2) {
      serialText = "";
      message("Serial input overflow; partial frame discarded.");
      return;
    }
    let newline;
    while ((newline = serialText.indexOf("\n")) !== -1) {
      const line = serialText.slice(0, newline).replace(/\r$/, "");
      serialText = serialText.slice(newline + 1);
      acceptStreamText(line, encoder.encode(line).byteLength + 1, transport, true, sessionId);
    }
    return;
  }
  if (typeof data === "string") {
    acceptStreamText(data, encoder.encode(data).byteLength, transport, true, sessionId);
  } else if (data instanceof ArrayBuffer && data.byteLength <= MAX_LINE_CHARS) {
    const bytes = new Uint8Array(data);
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join(" ");
    recordRx(`[HEX] ${hex}`, bytes.length, 1, "WebSocket", "HEX");
    acceptStreamText(decoder.decode(data), bytes.length, "WebSocket", false, sessionId);
  } else {
    message("Unsupported or oversized WebSocket frame dropped.");
    setMappingWarning("WebSocket frame is unsupported or exceeds the 4 KB limit.");
  }
}

function connectSocket(endpoint) {
  try {
    const url = validateWebSocketUrl(endpoint);
    importedSession = false;
    simulatorPaused = true;
    $("#simulator-toggle").textContent = "Resume simulator";
    void connectionManager.connectWebSocket(url.href).catch((error) => message(`Could not connect WebSocket: ${error.message}`));
  } catch (error) {
    message(error.message || "Invalid WebSocket endpoint.");
    toastManager.notify({
      key: "websocket-connect-error",
      type: "error",
      title: "WebSocket endpoint rejected",
      message: error.message || "Use a permitted ws:// or wss:// endpoint."
    });
  }
}

consoleToggle.addEventListener("click", async () => {
  const instance = await ensureConsole();
  if (!instance) return;
  if (instance.isVisible()) {
    instance.hide();
  } else {
    consoleDismissed = false;
    instance.show();
    consoleToggle.setAttribute("aria-expanded", "true");
  }
});
autoOpenButton.addEventListener("click", () => {
  autoOpenOnRx = !autoOpenOnRx;
  autoOpenButton.setAttribute("aria-pressed", String(autoOpenOnRx));
  autoOpenButton.textContent = `Auto-open console on RX · ${autoOpenOnRx ? "ON" : "OFF"}`;
  if (autoOpenOnRx) consoleDismissed = false;
  try {
    localStorage.setItem(AUTO_OPEN_KEY, String(autoOpenOnRx));
  } catch {
    message("Auto-open preference changed for this session but could not be saved.");
  }
});

$("#simulator-toggle").addEventListener("click", () => {
  importedSession = false;
  simulatorPaused = !simulatorPaused;
  $("#simulator-toggle").textContent = simulatorPaused ? "Resume simulator" : "Pause simulator";
  if (connectionManager.getState().state === CONNECTION_STATES.DISCONNECTED) {
    renderConnectionState(connectionManager.getState());
  }
});
$("#serial-connect").addEventListener("click", () => {
  importedSession = false;
  simulatorPaused = true;
  $("#simulator-toggle").textContent = "Resume simulator";
  void connectionManager.connectSerial().catch((error) => message(`Could not connect serial device: ${error.message}`));
});
$("#connection-cancel").addEventListener("click", () => { void connectionManager.cancel(); });
$("#socket-form").addEventListener("submit", (event) => {
  event.preventDefault();
  connectSocket($("#socket-url").value.trim());
});
$("#time-scrubber").addEventListener("input", (event) => {
  selectedIndex = Number(event.target.value);
  renderLatest();
});
$("#live-button").addEventListener("click", () => {
  selectedIndex = null;
  $("#time-scrubber").value = String(Math.max(0, buffer.size - 1));
  renderLatest();
});
$("#performance-toggle").addEventListener("click", (event) => {
  performanceMode = !performanceMode;
  document.body.classList.toggle("performance-mode", performanceMode);
  event.currentTarget.setAttribute("aria-pressed", String(performanceMode));
  event.currentTarget.textContent = `PERFORMANCE: ${performanceMode ? "ULTRA-LITE" : "NORMAL"}`;
  resizeCanvas();
  if (spatialView) spatialView.setPerformanceMode(performanceMode);
});
$("#export-button").addEventListener("click", () => {
  if (!buffer.size) {
    message("There are no telemetry frames to export.");
    return;
  }
  if (!window.confirm("Export local telemetry as .wire.json? Source URLs, credentials, and connection settings are not included.")) return;
  const content = JSON.stringify({ format: "wire.io", version: 1, frames: samples() });
  const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "wire-session.wire.json";
  anchor.click();
  URL.revokeObjectURL(url);
});
$("#copy-config").addEventListener("click", async () => {
  const snippet = JSON.stringify({ app: "wire.io", version: 1, source: "simulator", view: "scope" }, null, 2);
  try {
    await navigator.clipboard.writeText(snippet);
    message("Safe embed configuration copied. It contains no endpoint or credentials.");
  } catch {
    message("Clipboard access is unavailable. Use Export .wire.json to share local telemetry.");
  }
});
$("#import-file").addEventListener("change", async (event) => {
  const [file] = event.currentTarget.files ?? [];
  event.currentTarget.value = "";
  if (!file) return;
  if (file.size > MAX_IMPORT_BYTES) {
    message("Import rejected: file exceeds the 10 MB limit.");
    return;
  }
  const format = file.name.toLowerCase().endsWith(".csv") ? "csv" : file.name.toLowerCase().endsWith(".ndjson") ? "ndjson" : "json";
  try {
    const response = await parser.parseFile(await file.text(), format);
    if (response.error) throw new Error(response.error);
    await connectionManager.cancel();
    simulatorPaused = true;
    importedSession = true;
    buffer.replace(response.result);
    selectedIndex = null;
    latestSampleOrigin = "recorded";
    sourceStatus.textContent = "SESSION IMPORTED";
    renderConnectionState(connectionManager.getState());
    renderLatest();
    $("#time-scrubber").value = String(Math.max(0, buffer.size - 1));
    $("#buffer-count").textContent = `${buffer.size} / ${MAX_SAMPLES.toLocaleString()}`;
    await saveSession(samples());
    message(`Imported ${buffer.size} local telemetry frames.`);
  } catch (error) {
    message(`Import failed: ${error.message}`);
  }
});
$("#spatial-toggle").addEventListener("click", async () => {
  const button = $("#spatial-toggle");
  if (spatialView) {
    spatialView.dispose();
    spatialView = null;
    button.textContent = "Enable spatial view";
    button.setAttribute("aria-pressed", "false");
    return;
  }
  try {
    const { mountSpatialView } = await import("./spatial-view.js");
    spatialView = await mountSpatialView(performanceMode, () => {
      spatialView = null;
      button.textContent = "Enable spatial view";
      button.setAttribute("aria-pressed", "false");
    });
    refreshSpatialView();
    button.textContent = "Disable spatial view";
    button.setAttribute("aria-pressed", "true");
  } catch (error) {
    message(`Spatial view unavailable: ${error.message}`);
  }
});

window.addEventListener("resize", resizeCanvas, { passive: true });
window.addEventListener("beforeunload", () => {
  cancelAnimationFrame(simFrame);
  cancelAnimationFrame(chartFrame);
  parser.terminate();
  if (spatialView) spatialView.dispose();
  void connectionManager.destroy();
});

resizeCanvas();
chartFrame = requestAnimationFrame(requestRedraw);
requestAnimationFrame(simulate);
loadSession().then(async (frames) => {
  if (frames.length) {
    const response = await parser.parseStored(frames);
    if (response.error) {
      $("#storage-status").textContent = "Invalid local data";
      message(`Saved session was rejected: ${response.error}`);
      return;
    }
    buffer.replace(response.result);
    latestSampleOrigin = "recorded";
    $("#buffer-count").textContent = `${buffer.size} / ${MAX_SAMPLES.toLocaleString()}`;
    renderLatest();
  }
}).catch(() => {
  $("#storage-status").textContent = "Unavailable";
});
