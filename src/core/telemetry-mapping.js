export const CHART_CHANNELS = Object.freeze(["busV", "temp", "axisX", "axisY", "axisZ"]);

export function missingChartChannels(values) {
  return CHART_CHANNELS.filter((channel) => !Number.isFinite(values?.[channel]));
}
