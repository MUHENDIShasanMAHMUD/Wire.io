import { describe, expect, it } from "vitest";
import { parseCsvLine, parseSessionPayload, parseSessionText, parseTelemetryLine } from "../src/core/parser.js";
import { TelemetryBuffer } from "../src/core/ring-buffer.js";
import { evaluateRules } from "../src/core/rules.js";
import { validateWebSocketUrl } from "../src/core/websocket-url.js";
import { encodeCommand, MAX_COMMAND_BYTES } from "../src/core/command-codec.js";
import { ConsoleLogBuffer, MAX_CONSOLE_ENTRIES } from "../src/core/console-log.js";
import { CHART_CHANNELS, missingChartChannels } from "../src/core/telemetry-mapping.js";
import { interpolateValueTransition } from "../src/core/chart-interpolation.js";
import { describeSpatialData, updateSpatialTargets } from "../src/core/spatial-status.js";

describe("telemetry parser", () => {
  it("parses JSON and key-value frames into finite numeric values", () => {
    expect(parseTelemetryLine('{"timestamp":10,"busV":"3.3","label":"ok"}')).toEqual({
      timestamp: 10,
      values: { busV: 3.3 }
    });

    expect(parseTelemetryLine("temp=24.5,axisZ=-0.2").values).toEqual({ temp: 24.5, axisZ: -0.2 });
  });

  it("normalizes ISO timestamps and common voltage, temperature, and IMU channel names", () => {
    const frame = parseTelemetryLine('{"type":"telemetry","timestamp":"2026-12-08T13:48:27.802Z","voltage":11.984,"temperature":24.3,"ax":0.725,"ay":-0.283,"az":1.079}');
    expect(frame.timestamp).toBe(Date.parse("2026-12-08T13:48:27.802Z"));
    expect(frame.values).toMatchObject({
      voltage: 11.984,
      busV: 11.984,
      temperature: 24.3,
      temp: 24.3,
      ax: 0.725,
      axisX: 0.725,
      ay: -0.283,
      axisY: -0.283,
      az: 1.079,
      axisZ: 1.079
    });
    expect(() => parseTelemetryLine('{"timestamp":"not-a-time","voltage":3.3}')).toThrow("timestamp");
    expect(missingChartChannels(frame.values)).toEqual([]);
    expect(missingChartChannels({ busV: 3.3, temp: 24 })).toEqual(["axisX", "axisY", "axisZ"]);
    expect(CHART_CHANNELS).toContain("axisZ");
  });

  it("handles quoted CSV cells and rejects malformed rows", () => {
    expect(parseCsvLine('"busV","temp"')).toEqual(["busV", "temp"]);
    expect(parseCsvLine('"3.3","2,4"', ["busV", "temp"])).toEqual({ busV: "3.3", temp: "2,4" });
    expect(() => parseCsvLine('"unterminated')).toThrow("Unterminated");
    expect(() => parseSessionText("busV,temp\n3.3", "csv")).toThrow("does not match");
  });

  it("rejects prototype keys, malformed data, oversized lines, and non-numeric frames", () => {
    expect(() => parseTelemetryLine('{"__proto__":{"polluted":true},"busV":3}')).toThrow("Unsafe");
    expect(() => parseTelemetryLine('{"constructor":1,"busV":3}')).toThrow("Unsafe");
    expect(() => parseTelemetryLine('{"busV":')).toThrow();
    expect(() => parseTelemetryLine("x".repeat(4_097))).toThrow("too long");
    expect(() => parseTelemetryLine('{"label":"not numeric"}')).toThrow("no numeric");
  });

  it("bounds and validates session imports", () => {
    expect(parseSessionText('{"frames":[{"timestamp":1,"busV":3}]}')).toHaveLength(1);
    expect(parseSessionPayload([{ timestamp: 2, values: { busV: 3.2, temp: 24 } }])).toEqual([
      { timestamp: 2, values: { busV: 3.2, temp: 24 } }
    ]);
    expect(parseSessionText('{"frames":[{"timestamp":2,"values":{"busV":3.2,"temp":24}}]}')).toHaveLength(1);
    expect(() => parseSessionPayload([{ timestamp: 2, values: "__proto__" }])).toThrow("must be an object");
    expect(() => parseSessionText('{"frames":[{"timestamp":1,"__proto__":{},"busV":3}]}')).toThrow("Unsafe");
    expect(() => parseSessionText("not-json")).toThrow();
    expect(() => parseTelemetryLine('{"timestamp":1e100,"busV":3}')).toThrow("timestamp");
    const manyFrames = JSON.stringify({ frames: Array.from({ length: 130 }, (_, timestamp) => ({ timestamp, busV: 3, temp: 20, axisZ: 0 })) });
    expect(parseSessionText(manyFrames)).toHaveLength(130);
  });
});

describe("spatial telemetry status", () => {
  it("labels complete live axes as telemetry-driven", () => {
    const state = describeSpatialData({ axisX: 0.2, axisY: -0.3, axisZ: 1 }, "live");
    expect(state.label).toBe("TELEMETRY-DRIVEN (ax, ay, az)");
    expect(state.drivesField).toBe(true);
    expect(state.axes).toEqual({ ax: 0.2, ay: -0.3, az: 1 });
  });

  it("marks partial and missing live axes unavailable instead of treating them as zero", () => {
    const partial = describeSpatialData({ ax: 0.4, az: 1.1 }, "live");
    expect(partial.label).toBe("NON-SPATIAL / PARTIAL DATA · MISSING ay");
    expect(partial.axes.ay).toBeNull();
    expect(partial.drivesField).toBe(false);
    expect(describeSpatialData({}, "live").label).toBe("NO SPATIAL AXES (ax/ay/az missing)");
  });

  it("identifies simulator axes as placeholder and recorded axes as not live", () => {
    const simulated = describeSpatialData({ axisZ: 0.2 }, "simulator");
    expect(simulated.label).toBe("SIMULATED / PLACEHOLDER · NON-SPATIAL / PARTIAL DATA · MISSING ax, ay");
    expect(simulated.drivesField).toBe(false);
    const recorded = describeSpatialData({ ax: 0.1, ay: 0.2, az: 0.3 }, "recorded");
    expect(recorded.label).toBe("RECORDED AXES (ax, ay, az) · NOT LIVE");
    expect(recorded.drivesField).toBe(true);
  });

  it("maps complete axes to bounded position and orientation targets", () => {
    const position = { values: null, set(x, y, z) { this.values = [x, y, z]; } };
    const rotation = { values: null, set(x, y, z) { this.values = [x, y, z]; } };
    const axes = { ax: 3, ay: 0, az: 1 };
    updateSpatialTargets(position, rotation, axes, {}, true);
    expect(position.values).toEqual([0.65, 0, 0.325]);
    expect(rotation.values[0]).toBeCloseTo(-Math.atan2(3, 1));
    expect(rotation.values.slice(1)).toEqual([0, 0]);
  });

  it("keeps partial axes neutral while accepting finite explicit Euler values", () => {
    const position = { values: null, set(x, y, z) { this.values = [x, y, z]; } };
    const rotation = { values: null, set(x, y, z) { this.values = [x, y, z]; } };
    updateSpatialTargets(position, rotation, { ax: 0.4, ay: null, az: 1 }, { roll: 4, yaw: -0.5 }, false);
    expect(position.values).toEqual([0, 0, 0]);
    expect(rotation.values).toEqual([0, -0.5, Math.PI]);
  });
});

describe("WebSocket URL validation", () => {
  it("allows TLS endpoints and plaintext loopback endpoints", () => {
    expect(validateWebSocketUrl("wss://telemetry.example/socket").protocol).toBe("wss:");
    expect(validateWebSocketUrl("ws://localhost:8080").hostname).toBe("localhost");
    expect(validateWebSocketUrl("ws://127.0.0.1:8080").hostname).toBe("127.0.0.1");
    expect(validateWebSocketUrl("ws://[::1]:8080").hostname).toBe("[::1]");
  });

  it("rejects plaintext remote hosts, unsafe schemes, and embedded credentials", () => {
    expect(() => validateWebSocketUrl("ws://telemetry.example/socket")).toThrow("Use wss://");
    expect(() => validateWebSocketUrl("javascript:alert(1)")).toThrow("must use ws:// or wss://");
    expect(() => validateWebSocketUrl("wss://user:secret@telemetry.example/socket")).toThrow("credentials");
  });
});

describe("telemetry ring buffer", () => {
  it("retains chronological order and drops only the oldest values at capacity", () => {
    const buffer = new TelemetryBuffer(3);
    buffer.push("a");
    buffer.push("b");
    buffer.push("c");
    buffer.push("d");
    expect(buffer.size).toBe(3);
    expect(buffer.toArray()).toEqual(["b", "c", "d"]);
    expect(buffer.at(0)).toBe("b");
    expect(buffer.at(3)).toBeUndefined();
  });

  it("rejects invalid capacities and imports only the newest capacity entries", () => {
    expect(() => new TelemetryBuffer(0)).toThrow(RangeError);
    const buffer = new TelemetryBuffer(2);
    buffer.replace([1, 2, 3]);
    expect(buffer.toArray()).toEqual([2, 3]);
  });
});

describe("chart value interpolation", () => {
  it("smoothly eases sparse sample values and clamps before and after the transition", () => {
    const transition = { from: 2, to: 12, startedAt: 100, duration: 500 };
    expect(interpolateValueTransition(transition, 50)).toBe(2);
    expect(interpolateValueTransition(transition, 350)).toBe(7);
    expect(interpolateValueTransition(transition, 700)).toBe(12);
    expect(interpolateValueTransition(null, 350)).toBeNull();
  });
});

describe("telemetry rules", () => {
  const rules = [{ id: "hot", field: "temp", operator: ">=", threshold: 70 }];

  it("triggers matching rules and ignores missing or non-numeric fields", () => {
    expect(evaluateRules({ values: { temp: 70 } }, rules)).toEqual(rules);
    expect(evaluateRules({ values: { temp: 69.9 } }, rules)).toEqual([]);
    expect(evaluateRules({ values: { temp: "70" } }, rules)).toEqual([]);
  });

  describe("command encoding", () => {
    it("encodes UTF-8 text and exact selected line endings", () => {
      expect(encodeCommand({ value: "PING", format: "text", lineEnding: "none" })).toMatchObject({
        bytes: new TextEncoder().encode("PING"),
        textPayload: "PING",
        lines: 1
      });
      expect(Array.from(encodeCommand({ value: "STATUS", lineEnding: "lf" }).bytes)).toEqual([83, 84, 65, 84, 85, 83, 10]);
      expect(Array.from(encodeCommand({ value: "PING", lineEnding: "crlf" }).bytes)).toEqual([80, 73, 78, 71, 13, 10]);
      expect(Array.from(encodeCommand({ value: "PING", lineEnding: "cr" }).bytes)).toEqual([80, 73, 78, 71, 13]);
    });

    it("parses HEX and decimal bytes and supports byte-mode line endings", () => {
      expect(Array.from(encodeCommand({ value: "AA 55 01 0A", format: "hex" }).bytes)).toEqual([0xaa, 0x55, 1, 10]);
      expect(Array.from(encodeCommand({ value: "0xAA, 0x55, 01, 0A", format: "hex" }).bytes)).toEqual([0xaa, 0x55, 1, 10]);
      expect(Array.from(encodeCommand({ value: "170,85,1,10", format: "decimal", lineEnding: "lf" }).bytes)).toEqual([170, 85, 1, 10, 10]);
      expect(Array.from(encodeCommand({ value: "170 85 1 10", format: "decimal" }).bytes)).toEqual([170, 85, 1, 10]);
    });

    it("rejects malformed, out-of-range, empty, and oversized commands", () => {
      for (const value of ["A", "GG", "AA,,55", "  ", "0xAA55"]) {
        expect(() => encodeCommand({ value, format: "hex" })).toThrow();
      }
      for (const value of ["256", "-1", "1.5", "1,,2"]) {
        expect(() => encodeCommand({ value, format: "decimal" })).toThrow();
      }
      expect(() => encodeCommand({ value: "", format: "text", lineEnding: "lf" })).toThrow("Enter a command");
      expect(() => encodeCommand({ value: "x".repeat(MAX_COMMAND_BYTES + 1) })).toThrow("4 KB");
      expect(() => encodeCommand({ value: "😀".repeat(1_500), format: "text" })).toThrow("Encoded command exceeds");
      expect(() => encodeCommand({ value: "F".repeat(4_097), format: "hex" })).toThrow("4 KB");
      expect(() => encodeCommand({ value: "PING", lineEnding: "bogus" })).toThrow("line ending");
    });
  });

  describe("console log buffer", () => {
    it("keeps bounded chronological entries and filters tags and payload safely", () => {
      const log = new ConsoleLogBuffer(3);
      log.append({ direction: "RX", text: "boot ready", bytes: 10, transport: "WebSerial" });
      log.append({ direction: "TX", text: "PING", bytes: 4, transport: "WebSocket", format: "ASCII" });
      expect(log.snapshot("ascii").map((entry) => entry.format)).toEqual(["ASCII"]);
      log.append({ direction: "RX", text: "status ok", bytes: 9 });
      log.append({ direction: "RX", text: "<img onerror=alert(1)>", bytes: 22 });
      expect(log.size).toBe(3);
      expect(log.snapshot().map((entry) => entry.text)).toEqual(["PING", "status ok", "<img onerror=alert(1)>"]);
      expect(log.snapshot("websocket").map((entry) => entry.direction)).toEqual(["TX"]);
      expect(log.snapshot("img")).toHaveLength(1);
      expect(() => log.append({ direction: "INVALID", text: "x" })).toThrow("RX or TX");
      log.clear();
      expect(log.snapshot()).toEqual([]);
      expect(() => new ConsoleLogBuffer(MAX_CONSOLE_ENTRIES + 1)).toThrow(RangeError);
    });
  });

  it("rejects malformed or oversized rule sets", () => {
    expect(() => evaluateRules({ values: {} }, [{ field: "__proto__", operator: ">", threshold: 0 }])).toThrow();
    expect(() => evaluateRules({ values: {} }, [{ field: "temp", operator: "matches", threshold: 0 }])).toThrow();
    expect(() => evaluateRules({ values: {} }, Array(33).fill(rules[0]))).toThrow();
  });
});
