function cleanDetail(value, maxLength = 200) {
  return [...String(value ?? "")]
    .map((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127 ? " " : character;
    })
    .join("")
    .trim()
    .slice(0, maxLength);
}

export function describeWebSocketClose({ code, reason, wasClean }, hadError = false) {
  const detail = cleanDetail(reason, 120);
  if (code === 1006) {
    return `Network connection dropped (WebSocket closed without a close frame, code 1006)${hadError ? "; the browser reported a network or server error" : ""}.`;
  }
  const cleanStatus = wasClean ? "" : " without a clean close";
  const serverReason = detail ? `; server reason: "${detail}"` : "";
  const errorDetail = hadError ? " The browser also reported a network or server error." : "";
  return `The WebSocket server closed the connection with code ${code}${serverReason}${cleanStatus}.${errorDetail}`;
}

export function describeSerialDisconnect(error, { streamEnded = false, deviceRemoved = false, phase = "read" } = {}) {
  if (deviceRemoved) return "The WebSerial device was unplugged or disconnected; its port is no longer available.";
  if (error) {
    const name = cleanDetail(error.name || "Error", 60);
    const detail = cleanDetail(error.message, 180);
    if (name === "NetworkError") {
      return `The WebSerial device was unplugged or the port was lost${detail ? ` (${name}: ${detail})` : ` (${name})`}.`;
    }
    if (phase === "open") {
      return `Could not open the WebSerial port${detail ? ` (${name}: ${detail})` : ` (${name})`}.`;
    }
    return `WebSerial read failed${detail ? ` (${name}: ${detail})` : ` (${name})`}.`;
  }
  if (streamEnded) return "The WebSerial device closed its readable stream.";
  return "The WebSerial connection ended unexpectedly.";
}
