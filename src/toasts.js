const MAX_TOASTS = 5;

export function createToastManager() {
  const region = document.createElement("div");
  region.className = "toast-region";
  region.setAttribute("aria-label", "Notifications");
  region.setAttribute("aria-live", "off");
  document.body.append(region);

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
    pulse = false
  }) {
    let toast = active.get(key);
    if (!toast) {
      const node = document.createElement("article");
      node.className = "toast";
      node.dataset.type = type;
      node.dataset.persistent = String(persistent);
      if (pulse) node.classList.add("toast-pulse");

      const copy = document.createElement("div");
      copy.className = "toast-copy";
      const heading = document.createElement("strong");
      const body = document.createElement("p");
      const close = document.createElement("button");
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
      toast = { node, heading, body, timeout: 0 };
      active.set(key, toast);
    }

    clearTimeout(toast.timeout);
    toast.node.dataset.type = type;
    toast.node.dataset.persistent = String(persistent);
    toast.node.classList.toggle("toast-pulse", pulse);
    toast.node.setAttribute("role", type === "warning" || type === "error" ? "alert" : "status");
    toast.heading.textContent = title;
    toast.body.textContent = message;
    if (!persistent && duration > 0) toast.timeout = setTimeout(() => remove(key), duration);
    return { dismiss: () => remove(key) };
  }

  return { notify, dismiss: remove };
}
