const DB_NAME = "wire-io-local";
const STORE_NAME = "sessions";

export function openSessionStore() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in globalThis)) {
      reject(new Error("IndexedDB is unavailable in this browser."));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open local session storage."));
  });
}

export async function saveSession(frames) {
  const database = await openSessionStore();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).put({ id: "latest", savedAt: Date.now(), frames });
    transaction.oncomplete = () => { database.close(); resolve(); };
    transaction.onerror = () => { database.close(); reject(transaction.error ?? new Error("Session save failed.")); };
    transaction.onabort = () => { database.close(); reject(transaction.error ?? new Error("Session save aborted.")); };
  });
}

export async function loadSession() {
  const database = await openSessionStore();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).get("latest");
    request.onsuccess = () => { database.close(); resolve(request.result?.frames ?? []); };
    request.onerror = () => { database.close(); reject(request.error ?? new Error("Session load failed.")); };
  });
}
