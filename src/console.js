import { ConsoleLogBuffer, MAX_CONSOLE_ENTRIES } from "./core/console-log.js";
import { encodeCommand, MAX_COMMAND_BYTES } from "./core/command-codec.js";

const MAX_HISTORY = 100;
const MAX_MACROS = 12;
const MAX_MACRO_VALUE = 256;
const MACRO_KEY = "wire.io.console.macros.v1";

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function option(value, label) {
  const node = element("option", "", label);
  node.value = value;
  return node;
}

function makeLabel(text, control) {
  const label = element("label", "console-field");
  label.append(element("span", "", text), control);
  return label;
}

function readMacros() {
  try {
    const raw = localStorage.getItem(MACRO_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_MACROS).filter((macro) =>
      macro && typeof macro.label === "string" && macro.label.length <= 32
      && typeof macro.value === "string" && macro.value.length <= MAX_MACRO_VALUE
      && ["text", "hex", "decimal"].includes(macro.format)
      && ["none", "lf", "crlf", "cr"].includes(macro.lineEnding)
    );
  } catch {
    return [];
  }
}

export function mountConsole({ onSend, onClose = () => {} }) {
  const log = new ConsoleLogBuffer();
  const history = [];
  let historyIndex = 0;
  let historyDraft = "";
  let macros = readMacros();
  let paused = false;
  let autoScroll = true;
  let renderFrame = 0;
  let activityFrame = 0;
  let renderedThroughId = 0;
  let rxCount = 0;
  let txCount = 0;
  let dragging = null;
  let dragSize = { width: 0, height: 0 };
  let positioned = false;

  const panel = element("section", "wire-console");
  panel.hidden = true;
  panel.setAttribute("aria-label", "Interactive TX/RX console");
  const header = element("header", "console-header");
  const heading = element("div", "console-heading");
  heading.append(element("span", "console-eyebrow", "LOCAL LINK / TX-RX"), element("h2", "", "Command Console"));
  const transport = element("span", "console-transport", "OFFLINE · SIMULATOR");
  const activity = element("span", "console-activity", "RX 0 · TX 0");
  activity.setAttribute("aria-label", "Received and transmitted frame counts");
  const resetPositionButton = element("button", "console-icon-button console-reset-button", "↺");
  resetPositionButton.type = "button";
  resetPositionButton.setAttribute("aria-label", "Center command console");
  resetPositionButton.title = "Center command console";
  const closeButton = element("button", "console-icon-button", "×");
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", "Close command console");
  header.title = "Drag to move · double-click to center";
  header.append(heading, transport, activity, resetPositionButton, closeButton);

  const toolbar = element("div", "console-toolbar");
  const filter = element("input", "console-filter");
  filter.type = "search";
  filter.placeholder = "Filter RX / TX…";
  filter.setAttribute("aria-label", "Filter console messages");
  const autoButton = element("button", "console-tool-button", "Auto-scroll: ON");
  const pauseButton = element("button", "console-tool-button", "Pause view");
  const clearButton = element("button", "console-tool-button", "Clear");
  for (const button of [autoButton, pauseButton, clearButton]) button.type = "button";
  toolbar.append(filter, autoButton, pauseButton, clearButton);

  const output = element("ol", "console-output");
  output.setAttribute("aria-label", "TX and RX message log");
  output.setAttribute("aria-live", "off");
  const emptyState = element("li", "console-empty", "No messages yet · incoming stream frames appear here.");
  output.append(emptyState);

  const compose = element("form", "console-compose");
  const commandInput = element("textarea", "console-command");
  commandInput.placeholder = "Enter a command, e.g. PING or AA 55 01 0A";
  commandInput.setAttribute("aria-label", "Command to send");
  commandInput.maxLength = MAX_COMMAND_BYTES;
  const controls = element("div", "console-controls");
  const formatSelect = element("select", "console-select");
  formatSelect.setAttribute("aria-label", "Command format");
  formatSelect.append(option("text", "ASCII / Text"), option("hex", "HEX bytes"), option("decimal", "Decimal bytes"));
  const endingSelect = element("select", "console-select");
  endingSelect.setAttribute("aria-label", "Line ending");
  endingSelect.append(option("none", "No ending"), option("lf", "\\n · LF"), option("crlf", "\\r\\n · CRLF"), option("cr", "\\r · CR"));
  const sendButton = element("button", "console-send", "Send ↗");
  sendButton.type = "submit";
  controls.append(makeLabel("FORMAT", formatSelect), makeLabel("LINE ENDING", endingSelect), sendButton);
  const sendStatus = element("p", "console-status", "Commands are session-only. Offline mode will not transmit.");
  sendStatus.setAttribute("role", "status");
  sendStatus.setAttribute("aria-live", "polite");
  compose.append(commandInput, controls, sendStatus);

  const macrosSection = element("section", "console-macros");
  const macrosHeading = element("div", "console-macros-heading");
  macrosHeading.append(element("span", "console-eyebrow", "QUICK COMMANDS"), element("span", "console-macro-disclaimer", "Saved only in this browser"));
  const macroList = element("div", "console-macro-list");
  const macroForm = element("form", "console-macro-form");
  const macroName = element("input", "console-macro-input");
  macroName.type = "text";
  macroName.maxLength = 32;
  macroName.placeholder = "Macro name";
  macroName.setAttribute("aria-label", "Quick command macro name");
  const macroValue = element("input", "console-macro-input");
  macroValue.type = "text";
  macroValue.maxLength = MAX_MACRO_VALUE;
  macroValue.placeholder = "Command to save";
  macroValue.setAttribute("aria-label", "Quick command macro payload");
  const saveMacro = element("button", "console-tool-button", "Save macro");
  saveMacro.type = "submit";
  macroForm.append(macroName, macroValue, saveMacro);
  macrosSection.append(macrosHeading, macroList, macroForm);

  panel.append(header, toolbar, output, compose, macrosSection);
  document.body.append(panel);

  function makeEntry(entry) {
    const row = element("li", `console-entry console-${entry.direction.toLowerCase()}`);
    const badge = element("span", "console-direction", entry.direction);
    const format = element("span", "console-format", entry.format);
    const time = element("time", "console-time", new Date(entry.timestamp).toLocaleTimeString());
    time.dateTime = new Date(entry.timestamp).toISOString();
    const payload = element("code", "console-payload", entry.text);
    const meta = element("span", "console-meta", `${entry.bytes} B · ${entry.lines} line${entry.lines === 1 ? "" : "s"}${entry.transport ? ` · ${entry.transport}` : ""}`);
    row.append(badge, format, time, payload, meta);
    return row;
  }

  function renderAll() {
    cancelAnimationFrame(renderFrame);
    renderFrame = 0;
    renderedThroughId = 0;
    const previousScrollTop = output.scrollTop;
    const entries = log.snapshot(filter.value);
    const fragment = document.createDocumentFragment();
    if (!entries.length) fragment.append(element("li", "console-empty", filter.value ? "No messages match this filter." : "No messages yet · incoming stream frames appear here."));
    for (const entry of entries) fragment.append(makeEntry(entry));
    output.replaceChildren(fragment);
    renderedThroughId = entries.at(-1)?.id ?? 0;
    if (autoScroll) output.scrollTop = output.scrollHeight;
    else output.scrollTop = previousScrollTop;
  }

  function scheduleRender() {
    if (paused || renderFrame) return;
    renderFrame = requestAnimationFrame(() => {
      renderFrame = 0;
      if (paused) return;
      if (filter.value) {
        renderAll();
        return;
      }
      const entries = log.snapshot();
      const newest = entries.filter((entry) => entry.id > renderedThroughId);
      if (output.firstElementChild?.classList.contains("console-empty")) {
        output.replaceChildren();
        renderedThroughId = entries.length ? entries[0].id - 1 : renderedThroughId;
      }
      const fragment = document.createDocumentFragment();
      for (const entry of newest) fragment.append(makeEntry(entry));
      output.append(fragment);
      renderedThroughId = entries.at(-1)?.id ?? renderedThroughId;
      while (output.childElementCount > MAX_CONSOLE_ENTRIES) output.firstElementChild.remove();
      if (autoScroll) output.scrollTop = output.scrollHeight;
    });
  }

  function append(direction, text, bytes, lines, link, format) {
    const entry = log.append({ direction, text, bytes, lines, transport: link, format });
    if (direction === "RX") rxCount += 1;
    else txCount += 1;
    if (!activityFrame) {
      activityFrame = requestAnimationFrame(() => {
        activityFrame = 0;
        activity.textContent = `RX ${rxCount.toLocaleString()} · TX ${txCount.toLocaleString()}`;
        activity.title = `${rxCount.toLocaleString()} frames received · ${txCount.toLocaleString()} frames sent`;
      });
    }
    scheduleRender();
    return entry;
  }

  function clampPosition(left, top) {
    const margin = 8;
    panel.style.width = `${Math.min(dragSize.width, Math.max(1, window.innerWidth - margin * 2))}px`;
    panel.style.height = `${Math.min(dragSize.height, Math.max(1, window.innerHeight - margin * 2))}px`;
    const rect = panel.getBoundingClientRect();
    const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
    const maxTop = Math.max(margin, window.innerHeight - rect.height - margin);
    panel.style.left = `${Math.max(margin, Math.min(left, maxLeft))}px`;
    panel.style.top = `${Math.max(margin, Math.min(top, maxTop))}px`;
  }

  function centerPanel() {
    dragging = null;
    positioned = false;
    panel.classList.add("wire-console-centered");
    panel.classList.remove("wire-console-positioned");
    panel.style.removeProperty("left");
    panel.style.removeProperty("top");
    panel.style.removeProperty("right");
    panel.style.removeProperty("bottom");
    panel.style.removeProperty("width");
    panel.style.removeProperty("height");
    panel.style.removeProperty("transform");
  }

  function renderMacros() {
    const fragment = document.createDocumentFragment();
    for (const macro of macros) {
      const chip = element("button", "console-macro-chip", macro.label);
      chip.type = "button";
      chip.title = `Load ${macro.label} command`;
      chip.addEventListener("click", () => {
        commandInput.value = macro.value;
        formatSelect.value = macro.format;
        endingSelect.value = macro.lineEnding;
        commandInput.focus();
        sendStatus.textContent = `Loaded local macro: ${macro.label}. Press Send when ready.`;
      });
      fragment.append(chip);
    }
    macroList.replaceChildren(fragment);
  }

  closeButton.addEventListener("click", () => {
    panel.hidden = true;
    onClose();
  });
  resetPositionButton.addEventListener("click", centerPanel);
  header.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button > 0) return;
    if (event.target instanceof Element && event.target.closest("button, a, input, select, textarea")) return;
    const rect = panel.getBoundingClientRect();
    panel.classList.remove("wire-console-centered");
    panel.classList.add("wire-console-positioned");
    panel.style.left = `${rect.left}px`;
    panel.style.top = `${rect.top}px`;
    panel.style.right = "auto";
    panel.style.bottom = "auto";
    panel.style.transform = "none";
    dragSize = { width: rect.width, height: rect.height };
    positioned = true;
    dragging = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      left: rect.left,
      top: rect.top
    };
    header.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  header.addEventListener("pointermove", (event) => {
    if (!dragging || dragging.pointerId !== event.pointerId) return;
    event.preventDefault();
    clampPosition(
      dragging.left + event.clientX - dragging.startX,
      dragging.top + event.clientY - dragging.startY
    );
  });
  function stopDragging(event) {
    if (!dragging || dragging.pointerId !== event.pointerId) return;
    dragging = null;
    if (header.hasPointerCapture(event.pointerId)) header.releasePointerCapture(event.pointerId);
  }
  header.addEventListener("pointerup", stopDragging);
  header.addEventListener("pointercancel", stopDragging);
  header.addEventListener("dblclick", (event) => {
    if (event.target instanceof Element && event.target.closest("button, a, input, select, textarea")) return;
    centerPanel();
  });
  window.addEventListener("resize", () => {
    if (positioned) clampPosition(Number.parseFloat(panel.style.left), Number.parseFloat(panel.style.top));
  }, { passive: true });
  filter.addEventListener("input", renderAll);
  autoButton.addEventListener("click", () => {
    autoScroll = !autoScroll;
    autoButton.textContent = `Auto-scroll: ${autoScroll ? "ON" : "OFF"}`;
    if (autoScroll) output.scrollTop = output.scrollHeight;
  });
  output.addEventListener("scroll", () => {
    const atBottom = output.scrollHeight - output.scrollTop - output.clientHeight <= 16;
    if (autoScroll !== atBottom) {
      autoScroll = atBottom;
      autoButton.textContent = `Auto-scroll: ${autoScroll ? "ON" : "OFF"}`;
    }
  }, { passive: true });
  pauseButton.addEventListener("click", () => {
    paused = !paused;
    pauseButton.textContent = paused ? "Resume view" : "Pause view";
    if (!paused) renderAll();
  });
  clearButton.addEventListener("click", () => {
    cancelAnimationFrame(renderFrame);
    renderFrame = 0;
    cancelAnimationFrame(activityFrame);
    activityFrame = 0;
    rxCount = 0;
    txCount = 0;
    activity.textContent = "RX 0 · TX 0";
    activity.title = "0 frames received · 0 frames sent";
    log.clear();
    renderedThroughId = 0;
    output.replaceChildren(element("li", "console-empty", "Console cleared."));
  });
  commandInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      compose.requestSubmit();
      return;
    }
    if (event.key === "ArrowUp" && history.length) {
      event.preventDefault();
      if (historyIndex === history.length) historyDraft = commandInput.value;
      historyIndex = Math.max(0, historyIndex - 1);
      commandInput.value = history[historyIndex].value;
      formatSelect.value = history[historyIndex].format;
      endingSelect.value = history[historyIndex].lineEnding;
    } else if (event.key === "ArrowDown" && historyIndex < history.length) {
      event.preventDefault();
      historyIndex += 1;
      if (historyIndex === history.length) commandInput.value = historyDraft;
      else {
        commandInput.value = history[historyIndex].value;
        formatSelect.value = history[historyIndex].format;
        endingSelect.value = history[historyIndex].lineEnding;
      }
    }
  });
  compose.addEventListener("submit", async (event) => {
    event.preventDefault();
    let command;
    try {
      command = encodeCommand({
        value: commandInput.value,
        format: formatSelect.value,
        lineEnding: endingSelect.value
      });
      sendButton.disabled = true;
      const result = await onSend(command);
      if (!result?.sent) {
        sendStatus.textContent = result?.message ?? "No writable connection; command was not sent.";
        return;
      }
      append("TX", command.display, command.bytes.length, command.lines, result.transport, formatSelect.value.toUpperCase());
      sendStatus.textContent = `Sent ${command.bytes.length} bytes via ${result.transport}.`;
      history.push({ value: commandInput.value, format: formatSelect.value, lineEnding: endingSelect.value });
      if (history.length > MAX_HISTORY) history.shift();
      historyIndex = history.length;
      historyDraft = "";
    } catch (error) {
      sendStatus.textContent = error instanceof Error ? error.message : "Command could not be sent.";
    } finally {
      sendButton.disabled = false;
    }
  });
  macroForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const label = macroName.value.trim();
    const value = macroValue.value;
    if (!label || !value.trim()) {
      sendStatus.textContent = "Enter a macro name and command first.";
      return;
    }
    if (macros.length >= MAX_MACROS) {
      sendStatus.textContent = `Quick macros are limited to ${MAX_MACROS}. Remove one to add another.`;
      return;
    }
    if (!window.confirm("Save this command in localStorage on this browser? Macro text may contain secrets; it is not included in session exports or sent to a server.")) return;
    macros.push({ label, value, format: formatSelect.value, lineEnding: endingSelect.value });
    try {
      localStorage.setItem(MACRO_KEY, JSON.stringify(macros));
      renderMacros();
      macroName.value = "";
      macroValue.value = "";
      sendStatus.textContent = "Macro saved locally in this browser.";
    } catch {
      macros.pop();
      sendStatus.textContent = "Could not save this macro in browser storage.";
    }
  });

  renderMacros();

  return {
    show({ focus = true } = {}) {
      panel.hidden = false;
      renderAll();
      if (focus) commandInput.focus();
    },
    hide() {
      panel.hidden = true;
      onClose();
    },
    toggle() {
      if (panel.hidden) this.show();
      else this.hide();
    },
    logRx(text, bytes, lines = 1, link = "", format = "TEXT") {
      return append("RX", text, bytes, lines, link, format);
    },
    logTx(text, bytes, lines = 1, link = "", format = "TEXT") {
      return append("TX", text, bytes, lines, link, format);
    },
    isVisible() {
      return !panel.hidden;
    },
    isPaused() {
      return paused;
    },
    setTransport(value) {
      transport.textContent = value;
      transport.classList.toggle("console-transport-active", /OPEN|WRITABLE|CONNECTED/.test(value));
    }
  };
}
