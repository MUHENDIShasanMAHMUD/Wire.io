import * as THREE from "three";
import { describeSpatialData, updateSpatialTargets } from "./core/spatial-status.js";

const MODEL_STORAGE_KEY = "wire.io.spatial.model.v1";
const MODEL_NAMES = ["drone", "jet", "car"];

function savedModel() {
  try {
    const stored = localStorage.getItem(MODEL_STORAGE_KEY);
    return MODEL_NAMES.includes(stored) ? stored : "drone";
  } catch {
    return "drone";
  }
}

function makeMaterial(color, options = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.62, metalness: 0.12, ...options });
}

function addMesh(group, geometry, material, position, scale, rotation = [0, 0, 0]) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(...position);
  mesh.scale.set(...scale);
  mesh.rotation.set(...rotation);
  group.add(mesh);
  return mesh;
}

function makeWingGeometry() {
  const shape = new THREE.Shape();
  shape.moveTo(-0.15, 0.35);
  shape.lineTo(-1.45, -0.3);
  shape.lineTo(-1.13, -0.86);
  shape.lineTo(0, -0.5);
  shape.lineTo(1.13, -0.86);
  shape.lineTo(1.45, -0.3);
  shape.lineTo(0.15, 0.35);
  shape.closePath();
  return new THREE.ShapeGeometry(shape);
}

function buildModels(scene, materials) {
  const box = new THREE.BoxGeometry(1, 1, 1);
  const cylinder = new THREE.CylinderGeometry(1, 1, 1, 12);
  const cone = new THREE.ConeGeometry(1, 1, 12);
  const sphere = new THREE.SphereGeometry(1, 12, 8);
  const rotorRing = new THREE.TorusGeometry(1, 0.035, 5, 24);
  const jetWing = makeWingGeometry();
  const drone = new THREE.Group();
  const jet = new THREE.Group();
  const car = new THREE.Group();

  addMesh(drone, box, materials.body, [0, 0.08, 0], [0.58, 0.24, 0.72]);
  addMesh(drone, cone, materials.marker, [0, 0.08, 0.48], [0.2, 0.26, 0.2], [Math.PI / 2, 0, 0]);
  addMesh(drone, box, materials.trim, [0, -0.08, -0.03], [0.13, 0.1, 0.78]);
  addMesh(drone, box, materials.trim, [0, -0.08, 0], [1.95, 0.1, 0.13]);
  for (const x of [-0.82, 0.82]) {
    for (const z of [-0.68, 0.68]) {
      addMesh(drone, sphere, materials.trim, [x, 0.12, z], [0.18, 0.13, 0.18]);
      addMesh(drone, cylinder, materials.accent, [x, 0.2, z], [0.09, 0.12, 0.09]);
      addMesh(drone, rotorRing, materials.glow, [x, 0.23, z], [0.26, 0.26, 0.26], [Math.PI / 2, 0, 0]);
      addMesh(drone, box, materials.glow, [x, 0.25, z], [0.44, 0.025, 0.045]);
      addMesh(drone, box, materials.glow, [x, 0.25, z], [0.045, 0.025, 0.44]);
    }
  }

  addMesh(jet, cylinder, materials.body, [0, 0, -0.05], [0.18, 1.65, 0.18], [Math.PI / 2, 0, 0]);
  addMesh(jet, cone, materials.body, [0, 0, 1.08], [0.18, 0.62, 0.18], [Math.PI / 2, 0, 0]);
  addMesh(jet, jetWing, materials.wing, [0, -0.025, 0.02], [1, 1, 1], [Math.PI / 2, 0, 0]);
  addMesh(jet, box, materials.body, [0, 0, -0.83], [0.94, 0.12, 0.52]);
  addMesh(jet, box, materials.body, [-0.35, 0.18, -0.88], [0.14, 0.48, 0.4], [0, 0, -0.22]);
  addMesh(jet, box, materials.body, [0.35, 0.18, -0.88], [0.14, 0.48, 0.4], [0, 0, 0.22]);
  addMesh(jet, sphere, materials.glass, [0, 0.13, 0.12], [0.15, 0.15, 0.42]);
  addMesh(jet, cone, materials.marker, [0, 0.02, 1.38], [0.07, 0.16, 0.07], [Math.PI / 2, 0, 0]);

  addMesh(car, box, materials.body, [0, -0.06, 0], [1.38, 0.38, 2.12]);
  addMesh(car, box, materials.trim, [0, 0.25, -0.08], [0.96, 0.52, 1.12]);
  addMesh(car, box, materials.glass, [0, 0.28, 0.26], [0.87, 0.34, 0.06], [0.34, 0, 0]);
  addMesh(car, box, materials.glass, [0, 0.28, -0.43], [0.86, 0.34, 0.06], [-0.34, 0, 0]);
  addMesh(car, box, materials.marker, [0, -0.04, 1.09], [0.62, 0.08, 0.08]);
  addMesh(car, cone, materials.marker, [0, 0.12, 0.87], [0.1, 0.18, 0.1], [Math.PI / 2, 0, 0]);
  for (const x of [-0.72, 0.72]) {
    for (const z of [-0.65, 0.65]) {
      addMesh(car, cylinder, materials.rubber, [x, -0.27, z], [0.2, 0.3, 0.3], [0, 0, Math.PI / 2]);
      addMesh(car, cylinder, materials.accent, [x * 1.12, -0.27, z], [0.1, 0.14, 0.14], [0, 0, Math.PI / 2]);
    }
  }

  for (const [name, group] of [["drone", drone], ["jet", jet], ["car", car]]) {
    group.name = `${name}-model`;
    group.visible = false;
    scene.add(group);
  }
  return { drone, jet, car };
}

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
  const modelLabel = document.createElement("label");
  modelLabel.className = "spatial-model-control";
  const modelLabelText = document.createElement("span");
  modelLabelText.textContent = "MODEL";
  const modelSelect = document.createElement("select");
  modelSelect.className = "spatial-model-select";
  modelSelect.setAttribute("aria-label", "Select spatial model");
  for (const name of MODEL_NAMES) {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = name[0].toUpperCase() + name.slice(1);
    modelSelect.append(option);
  }
  modelLabel.append(modelLabelText, modelSelect);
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
  note.textContent = "Complete live/recorded axes drive bounded position and tilt; roll/pitch/yaw fields are interpreted as radians.";
  const canvas = document.createElement("canvas");
  canvas.className = "spatial-canvas";
  canvas.setAttribute("aria-label", "3D drone, jet, or car model against a fixed spatial grid");
  header.append(title, modelLabel, close);
  panel.append(header, statusBar, readouts, note, canvas);
  overlay.append(panel);
  document.body.append(overlay);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#071014");
  const camera = new THREE.PerspectiveCamera(54, 1, 0.1, 100);
  camera.position.set(0, 0.45, 7);
  camera.lookAt(0, 0, 0);
  scene.add(new THREE.AmbientLight("#a5c5c0", 1.55));
  const keyLight = new THREE.DirectionalLight("#e3fff7", 2.2);
  keyLight.position.set(-3, 5, 4);
  scene.add(keyLight);

  const nodeGeometry = new THREE.BufferGeometry();
  const nodePositions = new Float32Array(180 * 3);
  for (let index = 0; index < 180; index += 1) {
    const angle = (index / 180) * Math.PI * 2;
    const radius = 1.7 + Math.sin(angle * 4) * 0.35;
    nodePositions[index * 3] = Math.cos(angle) * radius;
    nodePositions[index * 3 + 1] = Math.sin(angle * 2) * 0.65;
    nodePositions[index * 3 + 2] = Math.sin(angle) * radius;
  }
  nodeGeometry.setAttribute("position", new THREE.BufferAttribute(nodePositions, 3));
  const nodeMaterial = new THREE.PointsMaterial({ color: "#53f5c7", size: 0.045, transparent: true, opacity: 0.58 });
  scene.add(new THREE.Points(nodeGeometry, nodeMaterial));
  const referenceRing = new THREE.Mesh(
    new THREE.TorusGeometry(2.2, 0.008, 4, 128),
    new THREE.MeshBasicMaterial({ color: "#1d4646", transparent: true, opacity: 0.9 })
  );
  referenceRing.rotation.x = Math.PI / 2.5;
  scene.add(referenceRing);
  const grid = new THREE.GridHelper(12, 24, "#22564f", "#173439");
  grid.position.y = -0.82;
  scene.add(grid);
  const xAxis = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-3, -0.81, 0), new THREE.Vector3(3, -0.81, 0)]),
    new THREE.LineBasicMaterial({ color: "#314e53", transparent: true, opacity: 0.72 })
  );
  const zAxis = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, -0.81, -3), new THREE.Vector3(0, -0.81, 3)]),
    new THREE.LineBasicMaterial({ color: "#53f5c7", transparent: true, opacity: 0.5 })
  );
  scene.add(xAxis, zAxis);
  const materials = {
    body: makeMaterial("#386b68", { metalness: 0.48 }),
    trim: makeMaterial("#14282e", { metalness: 0.35 }),
    accent: makeMaterial("#8eaead", { metalness: 0.72, roughness: 0.36 }),
    marker: makeMaterial("#ffbf68", { emissive: "#653409", emissiveIntensity: 0.35 }),
    glow: makeMaterial("#53f5c7", { emissive: "#164c40", emissiveIntensity: 0.8 }),
    wing: makeMaterial("#315f5c", { metalness: 0.42, side: THREE.DoubleSide }),
    glass: makeMaterial("#36828b", { metalness: 0.42, roughness: 0.24, transparent: true, opacity: 0.82, side: THREE.DoubleSide }),
    rubber: makeMaterial("#11191b", { roughness: 0.9 })
  };
  const models = buildModels(scene, materials);
  const targetPosition = new THREE.Vector3();
  const targetRotation = new THREE.Vector3();
  let activeModel = savedModel();
  const setActiveModel = (name) => {
    if (!MODEL_NAMES.includes(name)) return;
    activeModel = name;
    modelSelect.value = name;
    for (const modelName of MODEL_NAMES) models[modelName].visible = modelName === name;
    try {
      localStorage.setItem(MODEL_STORAGE_KEY, name);
    } catch {
      // Storage may be disabled; model selection still works for this view.
    }
  };
  setActiveModel(activeModel);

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
    disposeSceneResources(scene);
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
    const factor = reduced ? 1 : 1 - Math.exp(-8 * delta);
    const model = models[activeModel];
    model.position.lerp(targetPosition, factor);
    model.rotation.x += (targetRotation.x - model.rotation.x) * factor;
    model.rotation.y += (targetRotation.y - model.rotation.y) * factor;
    model.rotation.z += (targetRotation.z - model.rotation.z) * factor;
    renderer.render(scene, camera);
  };
  const onClose = () => dispose();
  const onBackdrop = (event) => {
    if (event.target === overlay) dispose();
  };
  const onModelChange = () => setActiveModel(modelSelect.value);
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resize);
  if (observer) observer.observe(panel);
  else window.addEventListener("resize", resize, { passive: true });
  close.addEventListener("click", onClose);
  overlay.addEventListener("click", onBackdrop);
  modelSelect.addEventListener("change", onModelChange);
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
    modelSelect.removeEventListener("change", onModelChange);
    renderer.dispose();
    renderer.forceContextLoss();
    disposeSceneResources(scene);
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
      updateSpatialTargets(targetPosition, targetRotation, state.axes, sample?.values, state.drivesField);
    },
    setPerformanceMode(value) {
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, value ? 1 : 2));
      resize();
    }
  };
}

function disposeSceneResources(scene) {
  const geometries = new Set();
  const materials = new Set();
  scene.traverse((object) => {
    if (object.geometry) geometries.add(object.geometry);
    if (Array.isArray(object.material)) {
      for (const material of object.material) materials.add(material);
    } else if (object.material) {
      materials.add(object.material);
    }
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
}
