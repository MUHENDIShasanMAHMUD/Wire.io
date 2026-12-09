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
  shape.moveTo(-0.2, 0.43);
  shape.lineTo(-1.42, -0.12);
  shape.quadraticCurveTo(-1.5, -0.18, -1.35, -0.28);
  shape.lineTo(-0.32, -0.62);
  shape.lineTo(0.32, -0.62);
  shape.lineTo(1.35, -0.28);
  shape.quadraticCurveTo(1.5, -0.18, 1.42, -0.12);
  shape.lineTo(0.2, 0.43);
  shape.closePath();
  return new THREE.ExtrudeGeometry(shape, {
    depth: 0.075,
    bevelEnabled: true,
    bevelSegments: 1,
    steps: 1,
    bevelSize: 0.035,
    bevelThickness: 0.025
  });
}

function makeCarPlanform() {
  const shape = new THREE.Shape();
  shape.moveTo(-0.49, -1.12);
  shape.quadraticCurveTo(-0.68, -0.9, -0.67, -0.48);
  shape.lineTo(-0.59, 0.48);
  shape.quadraticCurveTo(-0.55, 1.06, -0.27, 1.2);
  shape.quadraticCurveTo(0, 1.3, 0.27, 1.2);
  shape.quadraticCurveTo(0.55, 1.06, 0.59, 0.48);
  shape.lineTo(0.67, -0.48);
  shape.quadraticCurveTo(0.68, -0.9, 0.49, -1.12);
  shape.quadraticCurveTo(0, -1.28, -0.49, -1.12);
  return shape;
}

function extrudePlanform(shape, depth, bevel = 0.025) {
  return new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelSegments: 1,
    steps: 1,
    bevelSize: bevel,
    bevelThickness: bevel
  });
}

function addBeam(group, geometry, material, start, end, radius) {
  const direction = new THREE.Vector3().subVectors(end, start);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.copy(start).addScaledVector(direction, 0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.clone().normalize());
  mesh.scale.set(radius, direction.length(), radius);
  group.add(mesh);
  return mesh;
}

function buildModels(scene, materials) {
  const cylinder = new THREE.CylinderGeometry(1, 1, 1, 12);
  const taperedBeam = new THREE.CylinderGeometry(0.7, 1, 1, 10);
  const cone = new THREE.ConeGeometry(1, 1, 12);
  const sphere = new THREE.SphereGeometry(1, 20, 12);
  const wheel = new THREE.CylinderGeometry(1, 1, 1, 16);
  const rotorBlade = new THREE.CapsuleGeometry(0.035, 0.28, 3, 8);
  const rotorRing = new THREE.TorusGeometry(1, 0.025, 5, 24);
  const jetFuselage = new THREE.LatheGeometry([
    new THREE.Vector2(0.055, -1.18),
    new THREE.Vector2(0.11, -0.98),
    new THREE.Vector2(0.17, -0.55),
    new THREE.Vector2(0.19, 0.05),
    new THREE.Vector2(0.15, 0.62),
    new THREE.Vector2(0.09, 1.05),
    new THREE.Vector2(0.015, 1.34)
  ], 16);
  const jetWing = makeWingGeometry();
  const tailWing = makeWingGeometry();
  const carPlanform = makeCarPlanform();
  const carBody = extrudePlanform(carPlanform, 0.28, 0.045);
  const cabinShape = new THREE.Shape();
  cabinShape.moveTo(-0.36, -0.53);
  cabinShape.quadraticCurveTo(-0.44, -0.25, -0.36, 0.42);
  cabinShape.quadraticCurveTo(-0.3, 0.77, -0.17, 0.84);
  cabinShape.quadraticCurveTo(0, 0.91, 0.17, 0.84);
  cabinShape.quadraticCurveTo(0.3, 0.77, 0.36, 0.42);
  cabinShape.quadraticCurveTo(0.44, -0.25, 0.36, -0.53);
  cabinShape.quadraticCurveTo(0, -0.68, -0.36, -0.53);
  const carCabin = extrudePlanform(cabinShape, 0.34, 0.025);
  const carRoofShape = new THREE.Shape();
  carRoofShape.moveTo(-0.29, -0.36);
  carRoofShape.quadraticCurveTo(-0.33, 0.3, -0.19, 0.65);
  carRoofShape.quadraticCurveTo(0, 0.77, 0.19, 0.65);
  carRoofShape.quadraticCurveTo(0.33, 0.3, 0.29, -0.36);
  carRoofShape.quadraticCurveTo(0, -0.47, -0.29, -0.36);
  const carRoof = extrudePlanform(carRoofShape, 0.07, 0.018);
  const drone = new THREE.Group();
  const jet = new THREE.Group();
  const car = new THREE.Group();

  addMesh(drone, sphere, materials.body, [0, 0.02, 0], [0.39, 0.16, 0.49]);
  addMesh(drone, sphere, materials.glass, [0, 0.12, 0.06], [0.22, 0.12, 0.26]);
  addMesh(drone, cone, materials.marker, [0, 0.04, 0.52], [0.12, 0.27, 0.12], [Math.PI / 2, 0, 0]);
  for (const x of [-0.82, 0.82]) {
    for (const z of [-0.68, 0.68]) {
      addBeam(drone, taperedBeam, materials.trim, new THREE.Vector3(0, -0.025, 0), new THREE.Vector3(x, -0.025, z), 0.08);
      addMesh(drone, sphere, materials.trim, [x, 0.01, z], [0.17, 0.12, 0.17]);
      addMesh(drone, cylinder, materials.accent, [x, 0.12, z], [0.075, 0.1, 0.075]);
      addMesh(drone, rotorRing, materials.glow, [x, 0.18, z], [0.24, 0.24, 0.24], [Math.PI / 2, 0, 0]);
      addMesh(drone, rotorBlade, materials.accent, [x, 0.19, z], [1, 1, 1], [Math.PI / 2, 0, 0]);
      addMesh(drone, rotorBlade, materials.accent, [x, 0.19, z], [1, 1, 1], [Math.PI / 2, Math.PI / 2, 0]);
    }
  }

  addMesh(jet, jetFuselage, materials.body, [0, 0, 0], [1, 1, 1], [Math.PI / 2, 0, 0]);
  addMesh(jet, jetWing, materials.wing, [0, -0.055, 0], [1, 1, 1], [Math.PI / 2, 0, 0]);
  addMesh(jet, tailWing, materials.wing, [0, -0.045, -0.78], [0.48, 0.46, 1], [Math.PI / 2, 0, 0]);
  addMesh(jet, cone, materials.trim, [0, 0.12, -0.82], [0.09, 0.35, 0.12], [Math.PI / 2, 0, 0]);
  addMesh(jet, sphere, materials.glass, [0, 0.135, 0.24], [0.13, 0.12, 0.38]);
  addMesh(jet, cone, materials.marker, [0, 0.015, 1.38], [0.055, 0.2, 0.055], [Math.PI / 2, 0, 0]);
  addMesh(jet, rotorRing, materials.glow, [0, 0, -0.93], [0.1, 0.1, 0.1], [Math.PI / 2, 0, 0]);

  addMesh(car, carBody, materials.body, [0, 0.09, 0], [1, 1, 1], [Math.PI / 2, 0, 0]);
  addMesh(car, carCabin, materials.glass, [0, 0.39, -0.02], [1, 1, 1], [Math.PI / 2, 0, 0]);
  addMesh(car, carRoof, materials.trim, [0, 0.43, -0.02], [1, 1, 1], [Math.PI / 2, 0, 0]);
  addMesh(car, sphere, materials.glow, [0, 0.06, 1.2], [0.2, 0.045, 0.035]);
  for (const x of [-0.72, 0.72]) {
    for (const z of [-0.65, 0.65]) {
      addMesh(car, wheel, materials.rubber, [x, -0.2, z], [0.23, 0.13, 0.23], [0, 0, Math.PI / 2]);
      addMesh(car, wheel, materials.accent, [x * 1.12, -0.2, z], [0.14, 0.145, 0.14], [0, 0, Math.PI / 2]);
    }
  }

  for (const [name, group] of [["drone", drone], ["jet", jet], ["car", car]]) {
    group.name = `${name}-model`;
    group.visible = false;
    scene.add(group);
  }
  drone.scale.setScalar(1.16);
  car.scale.setScalar(1.2);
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
  scene.background = new THREE.Color("#050b0e");
  scene.fog = new THREE.Fog("#050b0e", 9, 18);
  const camera = new THREE.PerspectiveCamera(43, 1, 0.1, 100);
  camera.position.set(0, 1.15, 4.65);
  camera.lookAt(0, 0, 0.08);
  scene.add(new THREE.HemisphereLight("#b5d8d1", "#142024", 1.7));
  const keyLight = new THREE.DirectionalLight("#e3fff7", 2.4);
  keyLight.position.set(-3, 5, 4);
  scene.add(keyLight);
  const rimLight = new THREE.DirectionalLight("#4dddc2", 1.1);
  rimLight.position.set(3, 2, -4);
  scene.add(rimLight);
  const grid = new THREE.GridHelper(8, 24, "#1c514a", "#142d32");
  grid.material.transparent = true;
  grid.material.opacity = 0.42;
  grid.material.depthWrite = false;
  grid.position.y = -0.55;
  scene.add(grid);
  const xAxis = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-2.2, -0.54, 0), new THREE.Vector3(2.2, -0.54, 0)]),
    new THREE.LineBasicMaterial({ color: "#29454b", transparent: true, opacity: 0.52 })
  );
  const zAxis = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, -0.54, -2.2), new THREE.Vector3(0, -0.54, 2.2)]),
    new THREE.LineBasicMaterial({ color: "#37786c", transparent: true, opacity: 0.4 })
  );
  scene.add(xAxis, zAxis);
  const materials = {
    body: makeMaterial("#477b78", { metalness: 0.72, roughness: 0.31 }),
    trim: makeMaterial("#14282e", { metalness: 0.58, roughness: 0.38 }),
    accent: makeMaterial("#a0c4c0", { metalness: 0.82, roughness: 0.25 }),
    marker: makeMaterial("#ffbf68", { emissive: "#9b4b10", emissiveIntensity: 0.58, metalness: 0.3, roughness: 0.32 }),
    glow: makeMaterial("#53f5c7", { emissive: "#16745e", emissiveIntensity: 0.9, metalness: 0.35, roughness: 0.28 }),
    wing: makeMaterial("#315f5c", { metalness: 0.68, roughness: 0.3, side: THREE.DoubleSide }),
    glass: makeMaterial("#36828b", { metalness: 0.36, roughness: 0.16, transparent: true, opacity: 0.68, side: THREE.DoubleSide }),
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
