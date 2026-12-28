import type { Point } from '../types.ts';

export function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function polygonArea(pts: Point[]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    area += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return Math.abs(area) * 0.5;
}

/** Andrew's monotone chain convex hull (returns CCW or CW hull without duplicate end point) */
export function convexHull(points: Point[]): Point[] {
  if (points.length <= 3) return points.slice();
  const pts = points.slice().sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const cross = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Point[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

export interface MinAreaRect {
  corners: [Point, Point, Point, Point];
  width: number;
  height: number;
  area: number;
  angle: number;
}

/** Minimum-area bounding rectangle via testing all hull edge orientations */
export function minAreaRect(hull: Point[]): MinAreaRect {
  if (hull.length < 3) {
    const p = hull[0] ?? { x: 0, y: 0 };
    return { corners: [p, p, p, p], width: 0, height: 0, area: 0, angle: 0 };
  }

  let bestArea = Infinity;
  let bestCorners: [Point, Point, Point, Point] = [hull[0], hull[0], hull[0], hull[0]];
  let bestW = 0;
  let bestH = 0;
  let bestAngle = 0;

  for (let i = 0; i < hull.length; i++) {
    const p1 = hull[i];
    const p2 = hull[(i + 1) % hull.length];
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;

    const ux = dx / len;
    const uy = dy / len;
    const vx = -uy;
    const vy = ux;

    let minU = Infinity, maxU = -Infinity;
    let minV = Infinity, maxV = -Infinity;

    for (const p of hull) {
      const u = p.x * ux + p.y * uy;
      const v = p.x * vx + p.y * vy;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }

    const w = maxU - minU;
    const h = maxV - minV;
    const area = w * h;
    if (area < bestArea) {
      bestArea = area;
      bestW = w;
      bestH = h;
      bestAngle = Math.atan2(uy, ux);
      bestCorners = [
        { x: minU * ux + minV * vx, y: minU * uy + minV * vy },
        { x: maxU * ux + minV * vx, y: maxU * uy + minV * vy },
        { x: maxU * ux + maxV * vx, y: maxU * uy + maxV * vy },
        { x: minU * ux + maxV * vx, y: minU * uy + maxV * vy },
      ];
    }
  }

  return { corners: bestCorners, width: bestW, height: bestH, area: bestArea, angle: bestAngle };
}

/**
 * Fit 4 perspective corners to a convex hull by grouping hull edges into 4 dominant
 * side orientations (corresponding to the 4 edges of a Set card) and intersecting the
 * 4 fitted lines. Falls back to minAreaRect if the quad is degenerate.
 */
export function approximateCardQuad(hull: Point[]): [Point, Point, Point, Point] {
  const rect = minAreaRect(hull);
  if (hull.length <= 4) {
    return orderCardQuadPortrait(rect.corners);
  }

  // Compute directed edges of hull
  const n = hull.length;
  interface Edge {
    p1: Point;
    p2: Point;
    len: number;
    angle: number; // [0, 2*PI)
  }
  const edges: Edge[] = [];
  for (let i = 0; i < n; i++) {
    const p1 = hull[i];
    const p2 = hull[(i + 1) % n];
    const len = dist(p1, p2);
    if (len < 1e-3) continue;
    let ang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
    if (ang < 0) ang += Math.PI * 2;
    edges.push({ p1, p2, len, angle: ang });
  }

  // Pick the 4 longest edges that are separated in angle by at least ~45 degrees (0.78 rad)
  const sortedByLen = edges.slice().sort((a, b) => b.len - a.len);
  const chosen: Edge[] = [];
  for (const e of sortedByLen) {
    const tooClose = chosen.some((c) => {
      let da = Math.abs(e.angle - c.angle);
      if (da > Math.PI) da = Math.PI * 2 - da;
      return da < 0.72; // ~41 degrees
    });
    if (!tooClose) {
      chosen.push(e);
      if (chosen.length === 4) break;
    }
  }

  if (chosen.length === 4) {
    // Sort chosen edges in cyclic order around the hull (by angle)
    chosen.sort((a, b) => a.angle - b.angle);

    // Intersect consecutive lines
    const intersect = (e1: Edge, e2: Edge): Point | null => {
      const x1 = e1.p1.x, y1 = e1.p1.y;
      const x2 = e1.p2.x, y2 = e1.p2.y;
      const x3 = e2.p1.x, y3 = e2.p1.y;
      const x4 = e2.p2.x, y4 = e2.p2.y;
      const denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
      if (Math.abs(denom) < 1e-6) return null;
      const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / denom;
      return { x: x1 + t * (x2 - x1), y: y1 + t * (y2 - y1) };
    };

    const pts: Point[] = [];
    let ok = true;
    for (let i = 0; i < 4; i++) {
      const p = intersect(chosen[i], chosen[(i + 1) % 4]);
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
        ok = false;
        break;
      }
      pts.push(p);
    }

    if (ok) {
      const hullArea = polygonArea(hull);
      const quadArea = polygonArea(pts);
      if (quadArea > hullArea * 0.88 && quadArea < hullArea * 1.28) {
        return orderCardQuadPortrait([pts[0], pts[1], pts[2], pts[3]]);
      }
    }
  }

  return orderCardQuadPortrait(rect.corners);
}

/**
 * Orders 4 quad corners clockwise starting from top-left, AND ensures
 * edge (0->1) is the SHORT side (width) and edge (1->2) is the LONG side (height),
 * so that warping to portrait (120x180) always aligns the 1-3 symbols vertically.
 */
export function orderCardQuadPortrait(corners: [Point, Point, Point, Point]): [Point, Point, Point, Point] {
  // Sort clockwise around centroid
  const cx = (corners[0].x + corners[1].x + corners[2].x + corners[3].x) / 4;
  const cy = (corners[0].y + corners[1].y + corners[2].y + corners[3].y) / 4;
  const sorted = corners
    .slice()
    .sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)) as [
    Point,
    Point,
    Point,
    Point,
  ];

  // Rotate starting index so index 0 is closest to top-left (min x+y)
  let startIdx = 0;
  let minSum = Infinity;
  for (let i = 0; i < 4; i++) {
    const s = sorted[i].x + sorted[i].y;
    if (s < minSum) {
      minSum = s;
      startIdx = i;
    }
  }
  const ordered: [Point, Point, Point, Point] = [
    sorted[startIdx],
    sorted[(startIdx + 1) % 4],
    sorted[(startIdx + 2) % 4],
    sorted[(startIdx + 3) % 4],
  ];

  // Ensure edge 0->1 is the shorter side (portrait orientation)
  const topLen = (dist(ordered[0], ordered[1]) + dist(ordered[2], ordered[3])) * 0.5;
  const sideLen = (dist(ordered[1], ordered[2]) + dist(ordered[3], ordered[0])) * 0.5;

  if (topLen > sideLen) {
    // Rotate by 90 degrees clockwise so short side is on top
    return [ordered[3], ordered[0], ordered[1], ordered[2]];
  }
  return ordered;
}

/**
 * Computes 3x3 homography matrix H mapping destination (u,v) -> source (x,y).
 * dst = [(0,0), (w,0), (w,h), (0,h)], src = quad [TL, TR, BR, BL].
 */
function computeHomographyDstToSrc(
  w: number,
  h: number,
  src: [Point, Point, Point, Point]
): Float64Array {
  const dst: [Point, Point, Point, Point] = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];

  // Solve 8x8 linear system A * h = b
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const u = dst[i].x;
    const v = dst[i].y;
    const x = src[i].x;
    const y = src[i].y;
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
    b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]);
    b.push(y);
  }

  // Gaussian elimination with partial pivoting
  const n = 8;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(A[row][col]) > Math.abs(A[pivot][col])) {
        pivot = row;
      }
    }
    [A[col], A[pivot]] = [A[pivot], A[col]];
    [b[col], b[pivot]] = [b[pivot], b[col]];

    const div = A[col][col] || 1e-12;
    for (let j = col; j < n; j++) A[col][j] /= div;
    b[col] /= div;

    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = A[row][col];
      for (let j = col; j < n; j++) {
        A[row][j] -= factor * A[col][j];
      }
      b[row] -= factor * b[col];
    }
  }

  return new Float64Array([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], 1]);
}

/**
 * Perspective-warps a quad from an RGBA image into a dstW x dstH RGBA buffer using bilinear interpolation.
 */
export function warpCardQuad(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  quad: [Point, Point, Point, Point],
  dstW: number,
  dstH: number
): Uint8ClampedArray {
  const H = computeHomographyDstToSrc(dstW, dstH, quad);
  const out = new Uint8ClampedArray(dstW * dstH * 4);

  const h0 = H[0], h1 = H[1], h2 = H[2];
  const h3 = H[3], h4 = H[4], h5 = H[5];
  const h6 = H[6], h7 = H[7], h8 = H[8];

  for (let y = 0; y < dstH; y++) {
    for (let x = 0; x < dstW; x++) {
      const denom = h6 * x + h7 * y + h8;
      const sx = (h0 * x + h1 * y + h2) / denom;
      const sy = (h3 * x + h4 * y + h5) / denom;

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const dstIdx = (y * dstW + x) * 4;

      if (x0 < 0 || y0 < 0 || x0 >= srcW - 1 || y0 >= srcH - 1) {
        const cx = Math.max(0, Math.min(srcW - 1, Math.round(sx)));
        const cy = Math.max(0, Math.min(srcH - 1, Math.round(sy)));
        const si = (cy * srcW + cx) * 4;
        out[dstIdx] = rgba[si];
        out[dstIdx + 1] = rgba[si + 1];
        out[dstIdx + 2] = rgba[si + 2];
        out[dstIdx + 3] = 255;
        continue;
      }

      const fx = sx - x0;
      const fy = sy - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + srcW * 4;
      const i11 = i01 + 4;

      out[dstIdx] = rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11;
      out[dstIdx + 1] = rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11;
      out[dstIdx + 2] = rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11;
      out[dstIdx + 3] = 255;
    }
  }

  return out;
}
