import { TelemetryBuffer } from "./core/ring-buffer.js";
import { MAX_IMPORT_BYTES, MAX_LINE_CHARS, MAX_PENDING_LINES, MAX_SAMPLES, MAX_STREAM_RATE } from "./core/limits.js";
import { createParserClient } from "./core/worker-client.js";
import { loadSession, saveSession } from "./core/storage.js";
import { evaluateRules } from "./core/rules.js";
import { validateWebSocketUrl } from "./core/websocket-url.js";
import { CHART_CHANNELS, missingChartChannels } from "./core/telemetry-mapping.js";
import { interpolateValueTransition } from "./core/chart-interpolation.js";
import { describeSerialDisconnect, describeWebSocketClose } from "./core/disconnect-reasons.js";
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
let selectedIndex = null;
let socket = null;
let serialPort = null;
let serialReader = null;
let serialLoop = null;
let serialWriteQueue = Promise.resolve();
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
const decoder = new TextDecoder();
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

function notifyLiveDisconnect(transport, reason, type = "warning") {
  toastManager.notify({
    key: "live-disconnected",
    type,
    title: `${transport} disconnected`,
    message: reason,
    persistent: true,
    dismissOnOutside: true
  });
}

function clearLiveDisconnect() {
  toastManager.dismiss("live-disconnected");
}

function currentTransport() {
  if (serialPort?.writable) return "WEBSERIAL · WRITABLE";
  if (socket?.readyState === WebSocket.OPEN) return "WEBSOCKET · OPEN";
  return simulatorPaused ? "OFFLINE · PAUSED" : "SIMULATOR · RX ONLY";
}

function spatialSourceLabel() {
  if (selectedIndex !== null) return "TIME TRAVEL / RECORDED";
  if (serialPort?.readable) return "LIVE STREAM · WEBSERIAL · SIMULATOR PAUSED";
  if (socket?.readyState === WebSocket.OPEN) return "LIVE STREAM · WEBSOCKET · SIMULATOR PAUSED";
  if (socket?.readyState === WebSocket.CONNECTING || sourceStatus.textContent.includes("CONNECTING")) {
    return "CONNECTING · SIMULATOR PAUSED";
  }
  if (sourceStatus.textContent === "SESSION IMPORTED") return "RECORDED SESSION";
  if (simulatorPaused) return "SIMULATOR PAUSED · NO LIVE LINK";
  return "SIMULATOR";
}

function refreshSpatialView(frame = null) {
  if (!spatialView) return;
  const selectedFrame = selectedIndex !== null && buffer.size
    ? buffer.at(Math.min(selectedIndex, buffer.size - 1))
    : frame ?? (buffer.size ? buffer.at(buffer.size - 1) : null);
  let origin = selectedIndex === null ? latestSampleOrigin : "recorded";
  if (origin === "live" && !serialPort?.readable && socket?.readyState !== WebSocket.OPEN) origin = "recorded";
  spatialView.update({
    sample: selectedFrame,
    source: spatialSourceLabel(),
    origin,
    historical: selectedIndex !== null
  });
}

function setSource(name, connected) {
  if (sourceStatus) sourceStatus.textContent = name;
  if (statusDot) statusDot.classList.toggle("offline", !connected);
  commandConsole?.setTransport(currentTransport());
  refreshSpatialView();
}

async function sendConsoleCommand(command) {
  if (serialPort?.writable) {
    const port = serialPort;
    const write = serialWriteQueue.then(async () => {
      if (serialPort !== port || !port.writable) throw new Error("WebSerial writable stream is no longer available.");
      const writer = port.writable.getWriter();
      try {
        await writer.write(command.bytes);
      } finally {
        writer.releaseLock();
      }
    });
    serialWriteQueue = write.catch(() => {});
    await write;
    return { sent: true, transport: "WebSerial" };
  }
  if (socket?.readyState === WebSocket.OPEN) {
    if (command.textPayload !== null) socket.send(command.textPayload);
    else socket.send(command.bytes);
    return { sent: true, transport: "WebSocket" };
  }
  return {
    sent: false,
    message: "No writable link is active. Connect WebSerial or WebSocket; simulator mode does not transmit."
  };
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

function isActiveLink(link) {
  return (link === "WebSocket" && socket?.readyState === WebSocket.OPEN)
    || (link === "WebSerial" && Boolean(serialPort?.readable));
}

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

function acceptStreamText(text, byteLength = encoder.encode(text).byteLength, link = "", shouldLog = true) {
  if (shouldLog) {
    const lines = Math.max(1, text.split(/\r\n|\r|\n/).length);
    const trimmed = text.trimStart();
    const format = trimmed.startsWith("{") || trimmed.startsWith("[") ? "JSON" : "TEXT";
    recordRx(text, byteLength, lines, link, format);
  }
  if (text.length > MAX_LINE_CHARS) {
    message("Frame rejected: line exceeds the 4 KB limit.");
    if (isActiveLink(link)) setMappingWarning("Incoming frame exceeds the 4 KB limit and cannot be plotted.");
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
    if (response.error) {
      message(`Frame rejected: ${response.error}`);
      if (isActiveLink(link)) setMappingWarning(`Incoming frame is not supported telemetry: ${response.error}`);
      return;
    }
    if (response.result) {
      if (isActiveLink(link)) {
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
    message(`Frame rejected: ${error.message}`);
    if (isActiveLink(link)) setMappingWarning("Incoming frame could not be parsed as supported telemetry.");
  }).finally(() => { pendingLines = Math.max(0, pendingLines - 1); });
}

function stopSocket({ notify = false } = {}) {
  const connection = socket;
  if (!connection) return;
  const wasOpen = connection.readyState === WebSocket.OPEN;
  socket = null;
  connection.close();
  if (notify && wasOpen) notifyLiveDisconnect("WebSocket", "You disconnected the WebSocket link.", "info");
}

async function disconnectSerial({ notify = false } = {}) {
  const port = serialPort;
  const reader = serialReader;
  const loop = serialLoop;
  const wasConnected = Boolean(port && reader);
  serialPort = null;
  serialReader = null;
  serialLoop = null;
  if (reader) {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (loop) {
    await loop.catch(() => {});
  }
  if (port) {
    await port.close().catch((error) => message(`Serial close failed: ${error.message}`));
  }
  if (notify && wasConnected) {
    notifyLiveDisconnect("WebSerial", "You disconnected the WebSerial device.", "info");
  }
}

async function startSerial() {
  if (!("serial" in navigator)) {
    message("WebSerial is not supported in this browser. Try a Chromium-based browser over HTTPS.");
    return;
  }
  stopSocket();
  await disconnectSerial();
  try {
    serialPort = await navigator.serial.requestPort();
    await serialPort.open({ baudRate: 115200 });
    const reader = serialPort.readable.getReader();
    const port = serialPort;
    serialReader = reader;
    setSource("WEBSERIAL CONNECTED", true);
    clearLiveDisconnect();
    toastManager.notify({
      key: "serial-connected",
      type: "success",
      title: "WebSerial connected",
      message: "Local serial telemetry is active."
    });
    $("#simulator-toggle").textContent = "Resume simulator";
    simulatorPaused = true;
    serialLoop = (async () => {
      let readError = null;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          serialText += decoder.decode(value, { stream: true });
          if (serialText.length > MAX_LINE_CHARS * 2) {
            serialText = "";
            message("Serial input overflow; partial frame discarded.");
            continue;
          }
          let newline;
          while ((newline = serialText.indexOf("\n")) !== -1) {
            const line = serialText.slice(0, newline).replace(/\r$/, "");
            serialText = serialText.slice(newline + 1);
            acceptStreamText(line, encoder.encode(line).byteLength + 1, "WebSerial");
          }
        }
      } catch (error) {
        readError = error;
        message(`Serial read failed: ${error.message}`);
      } finally {
        if (serialReader === reader) {
          serialPort = null;
          reader.releaseLock();
          serialReader = null;
          serialLoop = null;
          setSource("SIMULATOR PAUSED", false);
          notifyLiveDisconnect("WebSerial", describeSerialDisconnect(readError, { streamEnded: !readError }), readError ? "error" : "warning");
          void port.close().catch((error) => message(`Serial close failed: ${error.message}`));
        }
      }
    })();
  } catch (error) {
    message(`Could not connect serial device: ${error.message}`);
    toastManager.notify({
      key: "serial-connect-error",
      type: "error",
      title: "WebSerial connection failed",
      message: error.message
    });
    await disconnectSerial();
  }
}

function connectSocket(endpoint) {
  let url;
  try {
    url = validateWebSocketUrl(endpoint);
  } catch (error) {
    message(error.message || "Invalid WebSocket endpoint.");
    toastManager.notify({
      key: "websocket-connect-error",
      type: "error",
      title: "WebSocket endpoint rejected",
      message: error.message || "Use a permitted ws:// or wss:// endpoint."
    });
    return;
  }
  stopSocket();
  disconnectSerial().catch((error) => message(`Serial disconnect failed: ${error.message}`));
  simulatorPaused = true;
  $("#simulator-toggle").textContent = "Resume simulator";
  setSource("WEBSOCKET CONNECTING", false);
  try {
    const connection = new WebSocket(url.href);
    socket = connection;
    connection.binaryType = "arraybuffer";
    connection.addEventListener("open", () => {
      if (socket === connection && connection.readyState === WebSocket.OPEN) {
        setSource("WEBSOCKET CONNECTED", true);
        clearLiveDisconnect();
        message("WebSocket connected. Stream stays in this browser.");
        toastManager.notify({
          key: "websocket-connected",
          type: "success",
          title: "WebSocket connected",
          message: "The local telemetry link is open."
        });
      }
    });
    connection.addEventListener("message", (event) => {
      if (socket !== connection) return;
      if (typeof event.data === "string") acceptStreamText(event.data, encoder.encode(event.data).byteLength, "WebSocket");
      else if (event.data instanceof ArrayBuffer && event.data.byteLength <= MAX_LINE_CHARS) {
        const bytes = new Uint8Array(event.data);
        const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join(" ");
        recordRx(`[HEX] ${hex}`, bytes.length, 1, "WebSocket", "HEX");
        acceptStreamText(decoder.decode(event.data), bytes.length, "WebSocket", false);
      } else {
        message("Unsupported or oversized WebSocket frame dropped.");
        setMappingWarning("WebSocket frame is unsupported or exceeds the 4 KB limit.");
      }
    });
    let hadError = false;
    connection.addEventListener("error", () => {
      if (socket === connection) {
        hadError = true;
        message("WebSocket error. Check the endpoint and local network permissions.");
        notifyLiveDisconnect("WebSocket", "The browser reported a network or server error; waiting for close details.", "error");
      }
    });
    connection.addEventListener("close", (event) => {
      if (socket !== connection) return;
      socket = null;
      setSource("WEBSOCKET DISCONNECTED", false);
      notifyLiveDisconnect("WebSocket", describeWebSocketClose(event, hadError), event.wasClean ? "warning" : "error");
    });
  } catch {
    message("Could not create WebSocket connection.");
    setSource("SIMULATOR PAUSED", false);
    toastManager.notify({
      key: "websocket-create-error",
      type: "error",
      title: "WebSocket unavailable",
      message: "The browser could not create a WebSocket connection."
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

$("#simulator-toggle").addEventListener("click", async () => {
  stopSocket({ notify: true });
  if (serialPort) await disconnectSerial({ notify: true });
  simulatorPaused = !simulatorPaused;
  $("#simulator-toggle").textContent = simulatorPaused ? "Resume simulator" : "Pause simulator";
  setSource(simulatorPaused ? "SIMULATOR PAUSED" : "SIMULATOR ACTIVE", !simulatorPaused);
});
$("#serial-connect").addEventListener("click", startSerial);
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
    stopSocket();
    await disconnectSerial();
    simulatorPaused = true;
    buffer.replace(response.result);
    selectedIndex = null;
    latestSampleOrigin = "recorded";
    setSource("SESSION IMPORTED", false);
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
if (navigator.serial) {
  navigator.serial.addEventListener("disconnect", (event) => {
    if (serialPort !== event.port) return;
    const reader = serialReader;
    serialPort = null;
    serialReader = null;
    serialLoop = null;
    setSource("WEBSERIAL DISCONNECTED", false);
    notifyLiveDisconnect("WebSerial", describeSerialDisconnect(null, { deviceRemoved: true }), "error");
    if (reader) {
      void reader.cancel().catch(() => {}).finally(() => reader.releaseLock());
    }
  });
}
window.addEventListener("beforeunload", () => {
  cancelAnimationFrame(simFrame);
  cancelAnimationFrame(chartFrame);
  parser.terminate();
  if (spatialView) spatialView.dispose();
  stopSocket();
  disconnectSerial().catch(() => {});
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
