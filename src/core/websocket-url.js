const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export function validateWebSocketUrl(endpoint) {
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error("Enter a valid WebSocket URL.");
  }
  if (!["ws:", "wss:"].includes(url.protocol)) {
    throw new Error("WebSocket endpoints must use ws:// or wss://.");
  }
  if (url.username || url.password) {
    throw new Error("Do not put credentials in a WebSocket URL.");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const isLoopback = LOCAL_HOSTS.has(hostname) || hostname.endsWith(".localhost");
  if (url.protocol === "ws:" && !isLoopback) {
    throw new Error("Use wss:// for non-loopback hosts. Plain ws:// is limited to localhost.");
  }
  return url;
}
