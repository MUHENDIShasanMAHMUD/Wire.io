import { afterEach, describe, expect, it, vi } from "vitest";
import { describeSerialDisconnect, describeWebSocketClose } from "../src/core/disconnect-reasons.js";
import { createToastManager } from "../src/toasts.js";

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.listeners = new Map();
    this.parentNode = null;
    this.textContent = "";
    this.className = "";
    this.classList = {
      add: (name) => { this.className = `${this.className} ${name}`.trim(); },
      toggle: (name, enabled) => {
        const classes = new Set(this.className.split(/\s+/).filter(Boolean));
        if (enabled) classes.add(name);
        else classes.delete(name);
        this.className = [...classes].join(" ");
      }
    };
  }

  append(...elements) {
    for (const element of elements) {
      element.parentNode = this;
      this.children.push(element);
    }
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  dispatch(type, event = {}) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ target: this, ...event });
    }
  }

  contains(element) {
    return this === element || this.children.some((child) => child.contains(element));
  }

  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
    this.parentNode = null;
  }

  setAttribute(name, value) {
    this.attributes[name] = value;
  }

  get childElementCount() {
    return this.children.length;
  }
}

class FakeDocument extends FakeElement {
  constructor() {
    super("#document");
    this.body = new FakeElement("body");
  }

  createElement(tagName) {
    return new FakeElement(tagName);
  }
}

function createPersistentDisconnectToast() {
  const documentRef = new FakeDocument();
  const manager = createToastManager(documentRef);
  manager.notify({
    key: "live-disconnected",
    type: "error",
    title: "WebSocket disconnected",
    message: "Network connection dropped.",
    persistent: true,
    dismissOnOutside: true
  });
  return { documentRef, manager, region: documentRef.body.children[0] };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("live disconnect reasons", () => {
  it("explains WebSocket close codes and includes the server reason", () => {
    expect(describeWebSocketClose({ code: 1000, reason: "maintenance", wasClean: true }))
      .toBe('The WebSocket server closed the connection with code 1000; server reason: "maintenance".');
    expect(describeWebSocketClose({ code: 1006, reason: "", wasClean: false }))
      .toBe("Network connection dropped (WebSocket closed without a close frame, code 1006).");
  });

  it("identifies WebSerial device removal and reports read errors", () => {
    expect(describeSerialDisconnect(null, { deviceRemoved: true }))
      .toBe("The WebSerial device was unplugged or disconnected; its port is no longer available.");
    expect(describeSerialDisconnect({ name: "NetworkError", message: "The device has been lost." }))
      .toBe("The WebSerial device was unplugged or the port was lost (NetworkError: The device has been lost.).");
    expect(describeSerialDisconnect({ name: "TypeError", message: "Stream failed." }))
      .toBe("WebSerial read failed (TypeError: Stream failed.).");
    expect(describeSerialDisconnect({ name: "NotAllowedError", message: "Permission denied." }, { phase: "open" }))
      .toBe("Could not open the WebSerial port (NotAllowedError: Permission denied.).");
  });
});

describe("persistent disconnect toast", () => {
  it("does not auto-dismiss and updates the existing toast for a duplicate disconnect", () => {
    vi.useFakeTimers();
    const { documentRef, manager, region } = createPersistentDisconnectToast();
    manager.notify({
      key: "live-disconnected",
      type: "warning",
      title: "WebSerial disconnected",
      message: "The device was unplugged.",
      persistent: true,
      dismissOnOutside: true
    });

    vi.advanceTimersByTime(60_000);
    expect(region.children).toHaveLength(1);
    expect(region.children[0].children[0].children[0].textContent).toBe("WebSerial disconnected");
    expect(region.children[0].children[0].children[1].textContent).toBe("The device was unplugged.");
    expect(region.children[0].dataset.persistent).toBe("true");
    expect(documentRef.body.children).toHaveLength(1);
  });

  it("dismisses on an outside pointer action without consuming it", () => {
    const { documentRef, region } = createPersistentDisconnectToast();
    const outsideTarget = new FakeElement("button");

    documentRef.dispatch("pointerdown", { target: outsideTarget });

    expect(region.children).toHaveLength(0);
    expect(outsideTarget.parentNode).toBeNull();
  });

  it("keeps clicks inside active and invokes the reconnect action", () => {
    const documentRef = new FakeDocument();
    const manager = createToastManager(documentRef);
    const action = vi.fn();
    manager.notify({
      key: "live-disconnected",
      title: "WebSocket disconnected",
      message: "Retrying.",
      persistent: true,
      dismissOnOutside: true,
      actionLabel: "Cancel reconnect",
      onAction: action
    });
    const region = documentRef.body.children[0];
    const toast = region.children[0];

    documentRef.dispatch("pointerdown", { target: toast.children[1] });
    toast.children[1].dispatch("click");

    expect(region.children).toHaveLength(1);
    expect(action).toHaveBeenCalledOnce();
  });

  it("dismisses from the close button and supports Escape", () => {
    const first = createPersistentDisconnectToast();
    const closeButton = first.region.children[0].children.at(-1);
    closeButton.dispatch("click");
    expect(first.region.children).toHaveLength(0);

    const second = createPersistentDisconnectToast();
    second.documentRef.dispatch("keydown", { key: "Escape" });
    expect(second.region.children).toHaveLength(0);
  });
});
