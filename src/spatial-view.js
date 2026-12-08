import * as THREE from "three";
import { describeSpatialData } from "./core/spatial-status.js";

export async function mountSpatialView(performanceMode, onDispose = () => {}) {
  const overlay = document.createElement("div");
  overlay.className = "spatial-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "3D spatial telemetry view");
  const panel = document.createElement("section");
  panel.className = "spatial-panel";
  const header = document.createElement("header");
  header.className = "spatial-head";
  const title = document.createElement("span");
  title.textContent = "SPATIAL TELEMETRY / NODE FIELD";
  const close = document.createElement("button");
  close.type = "button";
  close.setAttribute("aria-label", "Close spatial view");
  close.textContent = "×";
  const statusBar = document.createElement("div");
  statusBar.className = "spatial-status";
  statusBar.setAttribute("aria-live", "polite");
  const sourceBadge = document.createElement("span");
  sourceBadge.className = "spatial-badge spatial-source";
  const dataBadge = document.createElement("span");
  dataBadge.className = "spatial-badge spatial-data";
  statusBar.append(sourceBadge, dataBadge);
  const readouts = document.createElement("div");
  readouts.className = "spatial-readouts";
  const axisValues = new Map();
  for (const axis of ["ax", "ay", "az"]) {
    const item = document.createElement("div");
    item.className = "spatial-readout";
    const label = document.createElement("span");
    label.textContent = `${axis.toUpperCase()} · RAW`;
    const value = document.createElement("strong");
    value.textContent = "UNAVAILABLE";
    item.append(label, value);
    readouts.append(item);
    axisValues.set(axis, value);
  }
  const note = document.createElement("p");
  note.className = "spatial-note";
  note.textContent = "Raw axes drive a bounded visual offset only; this is not calibrated orientation or physical position.";
  const canvas = document.createElement("canvas");
  canvas.className = "spatial-canvas";
  canvas.setAttribute("aria-label", "3D node field, moved only by complete live or recorded axis data");
  header.append(title, close);
  panel.append(header, statusBar, readouts, note, canvas);
  overlay.append(panel);
  document.body.append(overlay);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#071014");
  const camera = new THREE.PerspectiveCamera(54, 1, 0.1, 100);
  camera.position.set(0, 0.3, 7);
  const geometry = new THREE.BufferGeometry();
  const positions = new Float32Array(180 * 3);
  for (let index = 0; index < 180; index += 1) {
    const angle = (index / 180) * Math.PI * 2;
    const radius = 1.7 + Math.sin(angle * 4) * 0.35;
    positions[index * 3] = Math.cos(angle) * radius;
    positions[index * 3 + 1] = Math.sin(angle * 2) * 0.65;
    positions[index * 3 + 2] = Math.sin(angle) * radius;
  }
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const material = new THREE.PointsMaterial({ color: "#53f5c7", size: 0.045, transparent: true, opacity: 0.9 });
  const nodes = new THREE.Points(geometry, material);
  scene.add(nodes);
  const ringGeometry = new THREE.TorusGeometry(2.2, 0.008, 4, 128);
  const ringMaterial = new THREE.MeshBasicMaterial({ color: "#1d4646", transparent: true, opacity: 0.9 });
  const ring = new THREE.Mesh(ringGeometry, ringMaterial);
  ring.rotation.x = Math.PI / 2.5;
  scene.add(ring);
  const targetOffset = new THREE.Vector3();
  let currentDataLabel = "";
  let currentSourceLabel = "";
  let currentOrigin = "";
  let currentFrameTimestamp = null;
  let currentAxisAvailability = "";
  let lastReadoutAt = 0;

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: !performanceMode, alpha: false, powerPreference: "low-power" });
  } catch (error) {
    geometry.dispose();
    material.dispose();
    ringGeometry.dispose();
    ringMaterial.dispose();
    overlay.remove();
    throw error;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, performanceMode ? 1 : 2));
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let frame = 0;
  let disposed = false;
  let lastFrame = 0;
  const resize = () => {
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  };
  const animate = (time) => {
    if (disposed) return;
    frame = requestAnimationFrame(animate);
    if (performanceMode && time - lastFrame < 100) return;
    const delta = lastFrame ? Math.min((time - lastFrame) / 1000, 0.1) : 0;
    lastFrame = time;
    if (reduced) nodes.position.copy(targetOffset);
    else nodes.position.lerp(targetOffset, 1 - Math.exp(-8 * delta));
    renderer.render(scene, camera);
  };
  const onClose = () => dispose();
  const onBackdrop = (event) => {
    if (event.target === overlay) dispose();
  };
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resize);
  if (observer) observer.observe(panel);
  else window.addEventListener("resize", resize, { passive: true });
  close.addEventListener("click", onClose);
  overlay.addEventListener("click", onBackdrop);
  resize();
  frame = requestAnimationFrame(animate);

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(frame);
    if (observer) observer.disconnect();
    else window.removeEventListener("resize", resize);
    close.removeEventListener("click", onClose);
    overlay.removeEventListener("click", onBackdrop);
    geometry.dispose();
    material.dispose();
    ringGeometry.dispose();
    ringMaterial.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    overlay.remove();
    onDispose();
  }
  return {
    dispose,
    update({ sample, source, origin, historical }) {
      const contextChanged = source !== currentSourceLabel || origin !== currentOrigin;
      const historicalFrameChanged = historical && sample?.timestamp !== currentFrameTimestamp;
      if (source !== currentSourceLabel) {
        currentSourceLabel = source;
        sourceBadge.textContent = source;
        sourceBadge.dataset.state = source.startsWith("LIVE STREAM") ? "live" : "neutral";
      }
      currentOrigin = origin;

      const state = describeSpatialData(sample?.values, origin);
      if (state.label !== currentDataLabel) {
        currentDataLabel = state.label;
        dataBadge.textContent = state.label;
        dataBadge.dataset.state = state.state;
      }

      const now = performance.now();
      const axisAvailability = ["ax", "ay", "az"].map((axis) => Number.isFinite(state.axes[axis])).join(",");
      const availabilityChanged = axisAvailability !== currentAxisAvailability;
      if (contextChanged || historicalFrameChanged || availabilityChanged || now - lastReadoutAt >= 100 || lastReadoutAt === 0) {
        lastReadoutAt = now;
        currentFrameTimestamp = sample?.timestamp ?? null;
        currentAxisAvailability = axisAvailability;
        for (const [axis, element] of axisValues) {
          const value = state.axes[axis];
          element.textContent = Number.isFinite(value) ? value.toFixed(3) : "UNAVAILABLE";
          element.dataset.available = String(Number.isFinite(value));
        }
      }

      if (state.drivesField) {
        const scale = 0.65 / 2;
        targetOffset.set(
          Math.max(-2, Math.min(2, state.axes.ax)) * scale,
          Math.max(-2, Math.min(2, state.axes.ay)) * scale,
          Math.max(-2, Math.min(2, state.axes.az)) * scale
        );
      } else {
        targetOffset.set(0, 0, 0);
      }
    },
    setPerformanceMode(value) {
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, value ? 1 : 2));
      resize();
    }
  };
}
