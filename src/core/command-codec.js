export const MAX_COMMAND_BYTES = 4_096;

const LINE_ENDINGS = Object.freeze({
  none: "",
  lf: "\n",
  crlf: "\r\n",
  cr: "\r"
});

function splitByteTokens(input, label, pattern) {
  const source = input.trim();
  if (!source || !pattern.test(source)) {
    throw new Error(`Enter valid ${label} byte values separated by spaces or commas.`);
  }
  return source.split(/[\s,]+/);
}

function encodeHex(input) {
  const tokens = splitByteTokens(
    input,
    "hexadecimal",
    /^(?:0x[0-9a-f]{2}|[0-9a-f]{2})(?:(?:\s+|,\s*)(?:0x[0-9a-f]{2}|[0-9a-f]{2}))*$/i
  );
  return Uint8Array.from(tokens, (token) => Number.parseInt(token.replace(/^0x/i, ""), 16));
}

function encodeDecimal(input) {
  const tokens = splitByteTokens(input, "decimal", /^\d{1,3}(?:(?:\s+|,\s*)\d{1,3})*$/);
  const values = tokens.map(Number);
  if (values.some((value) => value < 0 || value > 255)) {
    throw new Error("Decimal byte values must be between 0 and 255.");
  }
  return Uint8Array.from(values);
}

function concatBytes(left, right) {
  const result = new Uint8Array(left.length + right.length);
  result.set(left);
  result.set(right, left.length);
  return result;
}

export function encodeCommand({ value, format = "text", lineEnding = "none" }) {
  if (typeof value !== "string") throw new TypeError("Command must be text.");
  if (value.length > MAX_COMMAND_BYTES) throw new Error("Command exceeds the 4 KB limit.");
  if (!value.length) throw new Error("Enter a command before sending.");
  if (!Object.hasOwn(LINE_ENDINGS, lineEnding)) throw new Error("Select a valid line ending.");

  const ending = LINE_ENDINGS[lineEnding];
  let bytes;
  let textPayload = null;
  let display;
  if (format === "text") {
    textPayload = value + ending;
    bytes = new TextEncoder().encode(textPayload);
    display = textPayload;
  } else if (format === "hex") {
    bytes = encodeHex(value);
    display = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join(" ");
  } else if (format === "decimal") {
    bytes = encodeDecimal(value);
    display = Array.from(bytes).join(" ");
  } else {
    throw new Error("Select ASCII / Text, HEX, or Decimal format.");
  }

  if (format !== "text" && ending) {
    bytes = concatBytes(bytes, new TextEncoder().encode(ending));
    display = format === "hex"
      ? Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join(" ")
      : Array.from(bytes).join(" ");
  }
  if (bytes.length > MAX_COMMAND_BYTES) throw new Error("Encoded command exceeds the 4 KB limit.");
  return {
    bytes,
    textPayload,
    display,
    lines: Math.max(1, (textPayload ?? "").split("\n").length - (textPayload?.endsWith("\n") ? 1 : 0))
  };
}

export function describeBytes(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join(" ");
}
