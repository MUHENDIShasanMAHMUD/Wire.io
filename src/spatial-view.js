import * as THREE from "three";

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
  const canvas = document.createElement("canvas");
  canvas.className = "spatial-canvas";
  header.append(title, close);
  panel.append(header, canvas);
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
    lastFrame = time;
    if (!reduced) {
      nodes.rotation.y += performanceMode ? 0.0015 : 0.003;
      ring.rotation.z -= performanceMode ? 0.0007 : 0.0012;
    }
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
    setPerformanceMode(value) {
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, value ? 1 : 2));
      resize();
    }
  };
}
