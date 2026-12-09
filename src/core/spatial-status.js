const SPATIAL_AXES = Object.freeze([
  { label: "ax", key: "axisX" },
  { label: "ay", key: "axisY" },
  { label: "az", key: "axisZ" }
]);

export function describeSpatialData(values, origin) {
  const axes = Object.fromEntries(SPATIAL_AXES.map(({ label, key }) => {
    const alias = label;
    const value = Number.isFinite(values?.[key]) ? values[key] : values?.[alias];
    return [label, Number.isFinite(value) ? value : null];
  }));
  const missing = SPATIAL_AXES.filter(({ label }) => !Number.isFinite(axes[label])).map(({ label }) => label);
  const missingText = missing.length ? `MISSING ${missing.join(", ")}` : "";

  if (origin === "simulator") {
    const detail = missing.length === SPATIAL_AXES.length
      ? "NO SPATIAL AXES (ax/ay/az missing)"
      : missing.length
        ? `NON-SPATIAL / PARTIAL DATA · ${missingText}`
        : "SYNTHETIC AXES · NOT SENSOR DATA";
    return { axes, drivesField: false, state: "placeholder", label: `SIMULATED / PLACEHOLDER · ${detail}` };
  }

  if (origin === "live") {
    if (!missing.length) {
      return { axes, drivesField: true, state: "live", label: "TELEMETRY-DRIVEN (ax, ay, az)" };
    }
    if (missing.length === SPATIAL_AXES.length) {
      return { axes, drivesField: false, state: "missing", label: "NO SPATIAL AXES (ax/ay/az missing)" };
    }
    return {
      axes,
      drivesField: false,
      state: "partial",
      label: `NON-SPATIAL / PARTIAL DATA · ${missingText}`
    };
  }

  if (!missing.length) {
    return { axes, drivesField: true, state: "recorded", label: "RECORDED AXES (ax, ay, az) · NOT LIVE" };
  }
  if (missing.length === SPATIAL_AXES.length) {
    return { axes, drivesField: false, state: "missing", label: "NO SPATIAL AXES (ax/ay/az missing) · RECORDED" };
  }
  return {
    axes,
    drivesField: false,
    state: "partial",
    label: `NON-SPATIAL / PARTIAL DATA · RECORDED · ${missingText}`
  };
}

export function updateSpatialTargets(positionTarget, rotationTarget, axes, values, drivesField) {
  const ax = axes?.ax;
  const ay = axes?.ay;
  const az = axes?.az;
  const completeAxes = drivesField && Number.isFinite(ax) && Number.isFinite(ay) && Number.isFinite(az);
  if (completeAxes) {
    const scale = 0.65 / 2;
    positionTarget.set(
      Math.max(-2, Math.min(2, ax)) * scale,
      Math.max(-2, Math.min(2, ay)) * scale,
      Math.max(-2, Math.min(2, az)) * scale
    );
  } else {
    positionTarget.set(0, 0, 0);
  }

  const derivedRoll = completeAxes ? Math.atan2(ay, az) : 0;
  const derivedPitch = completeAxes ? Math.atan2(-ax, Math.hypot(ay, az)) : 0;
  const roll = Number.isFinite(values?.roll) ? values.roll : derivedRoll;
  const pitch = Number.isFinite(values?.pitch) ? values.pitch : derivedPitch;
  const yaw = Number.isFinite(values?.yaw) ? values.yaw : 0;
  const limitAngle = (angle) => Math.max(-Math.PI, Math.min(Math.PI, angle));
  rotationTarget.set(limitAngle(pitch), limitAngle(yaw), limitAngle(roll));
}
