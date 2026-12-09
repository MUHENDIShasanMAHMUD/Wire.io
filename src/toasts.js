const MAX_TOASTS = 5;

export function createToastManager(documentRef = document) {
  const region = documentRef.createElement("div");
  region.className = "toast-region";
  region.setAttribute("aria-label", "Notifications");
  region.setAttribute("aria-live", "off");
  documentRef.body.append(region);

  const active = new Map();

  function remove(key) {
    const toast = active.get(key);
    if (!toast) return;
    clearTimeout(toast.timeout);
    toast.node.remove();
    active.delete(key);
  }

  function notify({
    key,
    type = "info",
    title,
    message,
    duration = 3_500,
    persistent = false,
    pulse = false,
    dismissOnOutside = false
  }) {
    let toast = active.get(key);
    if (!toast) {
      const node = documentRef.createElement("article");
      node.className = "toast";
      node.dataset.type = type;
      node.dataset.persistent = String(persistent);
      if (pulse) node.classList.add("toast-pulse");

      const copy = documentRef.createElement("div");
      copy.className = "toast-copy";
      const heading = documentRef.createElement("strong");
      const body = documentRef.createElement("p");
      const close = documentRef.createElement("button");
      close.type = "button";
      close.className = "toast-close";
      close.setAttribute("aria-label", "Dismiss notification");
      close.textContent = "×";
      close.addEventListener("click", () => remove(key));
      node.setAttribute("role", type === "warning" || type === "error" ? "alert" : "status");
      copy.append(heading, body);
      node.append(copy, close);

      while (region.childElementCount >= MAX_TOASTS) {
        const oldestTransient = Array.from(region.children).find((item) => item.dataset.persistent !== "true");
        if (!oldestTransient) break;
        const entry = Array.from(active.entries()).find(([, value]) => value.node === oldestTransient);
        if (entry) remove(entry[0]);
        else oldestTransient.remove();
      }

      region.append(node);
      toast = { node, heading, body, timeout: 0, dismissOnOutside: false };
      active.set(key, toast);
    }

    clearTimeout(toast.timeout);
    toast.dismissOnOutside = dismissOnOutside;
    toast.node.dataset.type = type;
    toast.node.dataset.persistent = String(persistent);
    toast.node.dataset.dismissOutside = String(dismissOnOutside);
    toast.node.classList.toggle("toast-pulse", pulse);
    toast.node.setAttribute("role", type === "warning" || type === "error" ? "alert" : "status");
    toast.heading.textContent = title;
    toast.body.textContent = message;
    if (!persistent && duration > 0) toast.timeout = setTimeout(() => remove(key), duration);
    return { dismiss: () => remove(key) };
  }

  documentRef.addEventListener("pointerdown", (event) => {
    for (const [key, toast] of active) {
      if (toast.dismissOnOutside && !toast.node.contains(event.target)) remove(key);
    }
  }, true);
  documentRef.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    for (const [key, toast] of active) {
      if (toast.dismissOnOutside) remove(key);
    }
  });

  return { notify, dismiss: remove };
}
