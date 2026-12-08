export function interpolateValueTransition(transition, now) {
  if (!transition || !Number.isFinite(now)) return null;
  const { from, to, startedAt, duration } = transition;
  if (![from, to, startedAt, duration].every(Number.isFinite)) return null;
  const progress = duration > 0
    ? Math.max(0, Math.min(1, (now - startedAt) / duration))
    : 1;
  const eased = progress * progress * (3 - 2 * progress);
  return from + (to - from) * eased;
}
