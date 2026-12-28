export interface Box { x: number; y: number; w: number; h: number }

/** Squarified treemap: one box per value (largest first), areas in proportion, shapes as close to square as they can be */
export const treemap = (values: number[], box: Box): Box[] => {
  const total = values.reduce((a, b) => a + b, 0);
  if (!values.length || total <= 0 || box.w <= 0 || box.h <= 0) return values.map(() => ({ x: box.x, y: box.y, w: 0, h: 0 }));
  const areas = values.map((v) => (v / total) * box.w * box.h);
  const out: Box[] = [];
  let { x, y, w, h } = box;
  // the worst shape in a row of these areas laid along a side
  const worst = (sum: number, max: number, min: number, side: number) => Math.max((side * side * max) / (sum * sum), (sum * sum) / (side * side * min));
  for (let i = 0; i < areas.length;) {
    const side = Math.min(w, h);
    let sum = areas[i], n = 1;
    while (i + n < areas.length && worst(sum + areas[i + n], areas[i], areas[i + n], side) <= worst(sum, areas[i], areas[i + n - 1], side)) sum += areas[i + n++];
    const thick = side > 0 ? sum / side : 0;
    let at = 0;
    for (let k = i; k < i + n; k++) {
      const len = thick > 0 ? areas[k] / thick : 0;
      out.push(w >= h ? { x, y: y + at, w: thick, h: len } : { x: x + at, y, w: len, h: thick });
      at += len;
    }
    if (w >= h) { x += thick; w = Math.max(0, w - thick); } else { y += thick; h = Math.max(0, h - thick); }
    i += n;
  }
  return out;
};
