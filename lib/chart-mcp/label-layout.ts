/** Baselines share a column. Preserve price order and move only labels that need room. */
export function placeChartLabels<T extends {desiredY: number}>(
  items: readonly T[], bounds: {top: number; bottom: number}, minGap = 16,
): (T & {baseline: number})[] {
  if (minGap <= 0 || bounds.bottom < bounds.top) return [];
  const capacity = Math.floor((bounds.bottom - bounds.top) / minGap) + 1;
  const ranked = [...items].sort((a, b) => a.desiredY - b.desiredY).slice(0, capacity);
  let baseline = bounds.top - minGap;
  const placed = ranked.map(item => {
    baseline = Math.max(bounds.top, item.desiredY, baseline + minGap);
    return {...item, baseline};
  });
  let ceiling = bounds.bottom;
  for (let i = placed.length - 1; i >= 0; i--) {
    placed[i].baseline = Math.min(placed[i].baseline, ceiling);
    ceiling = placed[i].baseline - minGap;
  }
  return placed;
}
