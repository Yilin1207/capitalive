type Interval = {top:number; bottom:number};

/** Baselines share a column. Exclude the open intervals reserved for other annotations. */
export function placeChartLabels<T extends {desiredY: number}>(
  items: readonly T[], bounds: Interval, minGap = 16, reserved: readonly Interval[] = [],
): (T & {baseline: number})[] {
  if (minGap <= 0 || bounds.bottom < bounds.top) return [];
  const ascending = [...reserved].sort((a,b) => a.top - b.top);
  const descending = [...reserved].sort((a,b) => b.bottom - a.bottom);
  const nextFree = (y:number) => ascending.reduce((at,box) => box.top < at && at < box.bottom ? box.bottom : at,y);
  const prevFree = (y:number) => descending.reduce((at,box) => box.top < at && at < box.bottom ? box.top : at,y);
  // Reserve enough space for subsequent labels, including gaps around the zone text.
  const latest: number[] = [];
  let ceiling = prevFree(bounds.bottom);
  while (latest.length < items.length && ceiling >= bounds.top) {
    latest.push(ceiling);
    ceiling = prevFree(ceiling - minGap);
  }
  latest.reverse();
  const ranked = [...items].sort((a,b) => a.desiredY - b.desiredY).slice(0,latest.length);
  let baseline = bounds.top - minGap;
  return ranked.map((item,i) => {
    baseline = Math.min(latest[i], nextFree(Math.max(bounds.top, item.desiredY, baseline + minGap)));
    return {...item, baseline};
  });
}
