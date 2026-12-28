import type { Point } from '../types.ts';
import { approximateCardQuad, convexHull, dist, minAreaRect, orderCardQuadPortrait, polygonArea } from './geometry.ts';

export interface CardCandidate {
  quad: [Point, Point, Point, Point];
  area: number;
  center: Point;
  splitChildren?: CardCandidate[];
}

/** Downscale RGBA buffer using box/bilinear sampling so max(w, h) <= maxDim */
export function downscaleRgba(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  maxDim: number
): { data: Uint8ClampedArray; width: number; height: number; scale: number } {
  const maxSide = Math.max(srcW, srcH);
  if (maxSide <= maxDim) {
    return { data: rgba, width: srcW, height: srcH, scale: 1 };
  }
  const scale = maxDim / maxSide;
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));
  const out = new Uint8ClampedArray(dstW * dstH * 4);

  const stepX = srcW / dstW;
  const stepY = srcH / dstH;

  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, Math.floor((y + 0.5) * stepY));
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcW - 1, Math.floor((x + 0.5) * stepX));
      const si = (sy * srcW + sx) * 4;
      const di = (y * dstW + x) * 4;
      out[di] = rgba[si];
      out[di + 1] = rgba[si + 1];
      out[di + 2] = rgba[si + 2];
      out[di + 3] = 255;
    }
  }
  return { data: out, width: dstW, height: dstH, scale };
}

/** Compute 2D integral image of a Uint8Array (size (w+1) x (h+1)) */
function computeIntegral(arr: Uint8Array, w: number, h: number): Float64Array {
  const integ = new Float64Array((w + 1) * (h + 1));
  const stride = w + 1;
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const rowOff = (y + 1) * stride;
    const prevOff = y * stride;
    const srcOff = y * w;
    for (let x = 0; x < w; x++) {
      rowSum += arr[srcOff + x];
      integ[rowOff + x + 1] = integ[prevOff + x + 1] + rowSum;
    }
  }
  return integ;
}

function boxMean(integ: Float64Array, w: number, h: number, x: number, y: number, r: number): number {
  const x0 = Math.max(0, x - r);
  const y0 = Math.max(0, y - r);
  const x1 = Math.min(w, x + r + 1);
  const y1 = Math.min(h, y + r + 1);
  const stride = w + 1;
  const sum =
    integ[y1 * stride + x1] -
    integ[y0 * stride + x1] -
    integ[y1 * stride + x0] +
    integ[y0 * stride + x0];
  return sum / ((x1 - x0) * (y1 - y0));
}

interface RawComponent {
  pixels: number[];
  boundaryPts: Point[];
  hull: Point[];
  hullArea: number;
  rect: ReturnType<typeof minAreaRect>;
  aspect: number;
  rectangularity: number;
  center: Point;
  touchesBorder: boolean;
}

function buildComponentFromPixels(
  pixels: number[],
  w: number,
  h: number,
  touchesBorder: boolean
): RawComponent | null {
  if (pixels.length < 30) return null;
  // Extract boundary-like extremes per row & col (fast convex hull input)
  let minX = w, maxX = 0, minY = h, maxY = 0;
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i];
    const x = p % w;
    const y = (p - x) / w;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const rowMin = new Int32Array(bh).fill(w);
  const rowMax = new Int32Array(bh).fill(-1);
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i];
    const x = p % w;
    const y = (p - x) / w - minY;
    if (x < rowMin[y]) rowMin[y] = x;
    if (x > rowMax[y]) rowMax[y] = x;
  }
  const boundaryPts: Point[] = [];
  for (let dy = 0; dy < bh; dy++) {
    if (rowMax[dy] >= 0) {
      boundaryPts.push({ x: rowMin[dy], y: minY + dy });
      if (rowMax[dy] !== rowMin[dy]) {
        boundaryPts.push({ x: rowMax[dy], y: minY + dy });
      }
    }
  }
  const hull = convexHull(boundaryPts);
  if (hull.length < 4) return null;
  const rect = minAreaRect(hull);
  if (rect.area <= 0) return null;
  const hullArea = polygonArea(hull);
  const rectangularity = hullArea / rect.area;
  const longSide = Math.max(rect.width, rect.height);
  const shortSide = Math.min(rect.width, rect.height);
  if (shortSide < 16) return null;
  const aspect = longSide / shortSide;
  const center = {
    x: (rect.corners[0].x + rect.corners[1].x + rect.corners[2].x + rect.corners[3].x) * 0.25,
    y: (rect.corners[0].y + rect.corners[1].y + rect.corners[2].y + rect.corners[3].y) * 0.25,
  };
  return {
    pixels,
    boundaryPts,
    hull,
    hullArea,
    rect,
    aspect,
    rectangularity,
    center,
    touchesBorder,
  };
}

interface DetectedSymbol {
  cx: number;
  cy: number;
  theta: number; // major-axis angle in [0, PI)
  symL: number;  // major-axis length
  symS: number;  // minor-axis width
  area: number;
  color: 'red' | 'green' | 'purple';
  rgbN: [number, number, number];
}

function percentileNum(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)))];
}

function angleDiffModPi(a: number, b: number): number {
  let d = Math.abs(a - b) % Math.PI;
  if (d > Math.PI * 0.5) d = Math.PI - d;
  return d;
}

function meanAngleModPi(angles: number[]): number {
  let sx = 0, sy = 0;
  for (const a of angles) {
    sx += Math.cos(2 * a);
    sy += Math.sin(2 * a);
  }
  let res = 0.5 * Math.atan2(sy, sx);
  if (res < 0) res += Math.PI;
  return res;
}

/**
 * Finds all Set symbol groups inside a bright connected region (which may contain 1, 2, or many touching cards).
 * Returns oriented card quads—one per distinct symbol group—or null if fewer than 2 groups are found.
 */
function splitRegionBySymbolGroups(
  pixels: number[],
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): CardCandidate[] | null {
  if (pixels.length < 150) return null;

  // 1. Compute bounding box of the bright region
  let minX = w, maxX = 0, minY = h, maxY = 0;
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i];
    const x = p % w;
    const y = (p - x) / w;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  if (bw < 24 || bh < 24) return null;

  // 2. Hole-fill the bright region mask so dark/solid symbols inside the cards are included
  const pw = bw + 2;
  const ph = bh + 2;
  const regionMask = new Uint8Array(pw * ph);
  const bgRs: number[] = [];
  const bgGs: number[] = [];
  const bgBs: number[] = [];
  const sampleStep = Math.max(1, Math.floor(pixels.length / 400));

  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i];
    const x = (p % w) - minX + 1;
    const y = (p - (p % w)) / w - minY + 1;
    regionMask[y * pw + x] = 1;
    if (i % sampleStep === 0) {
      const idx = p * 4;
      bgRs.push(rgba[idx]);
      bgGs.push(rgba[idx + 1]);
      bgBs.push(rgba[idx + 2]);
    }
  }

  // BFS from (0, 0) on regionMask == 0 to find exterior
  const outside = new Uint8Array(pw * ph);
  const fQueue = new Int32Array(pw * ph);
  let fH = 0, fT = 0;
  outside[0] = 1;
  fQueue[fT++] = 0;
  while (fH < fT) {
    const cur = fQueue[fH++];
    const fx = cur % pw;
    const fy = (cur - fx) / pw;
    if (fx > 0 && !outside[cur - 1] && !regionMask[cur - 1]) {
      outside[cur - 1] = 1;
      fQueue[fT++] = cur - 1;
    }
    if (fx < pw - 1 && !outside[cur + 1] && !regionMask[cur + 1]) {
      outside[cur + 1] = 1;
      fQueue[fT++] = cur + 1;
    }
    if (fy > 0 && !outside[cur - pw] && !regionMask[cur - pw]) {
      outside[cur - pw] = 1;
      fQueue[fT++] = cur - pw;
    }
    if (fy < ph - 1 && !outside[cur + pw] && !regionMask[cur + pw]) {
      outside[cur + pw] = 1;
      fQueue[fT++] = cur + pw;
    }
  }

  // Estimate local paper white balance from bright pixels in this region
  const bgR = Math.max(80, percentileNum(bgRs, 0.72));
  const bgG = Math.max(80, percentileNum(bgGs, 0.72));
  const bgB = Math.max(80, percentileNum(bgBs, 0.72));

  // 3. Extract ink pixels strictly inside the hole-filled region (2px inset from exterior)
  const inkMask = new Uint8Array(bw * bh);
  const inkStr = new Float32Array(bw * bh);
  for (let sy = 2; sy < bh - 2; sy++) {
    for (let sx = 2; sx < bw - 2; sx++) {
      const pi = (sy + 1) * pw + (sx + 1);
      if (
        outside[pi] ||
        outside[pi - 1] ||
        outside[pi + 1] ||
        outside[pi - pw] ||
        outside[pi + pw] ||
        outside[pi - 2] ||
        outside[pi + 2] ||
        outside[pi - 2 * pw] ||
        outside[pi + 2 * pw]
      ) {
        continue;
      }
      const gx = minX + sx;
      const gy = minY + sy;
      const idx = (gy * w + gx) * 4;
      const r = Math.min(1.15, rgba[idx] / bgR);
      const g = Math.min(1.15, rgba[idx + 1] / bgG);
      const b = Math.min(1.15, rgba[idx + 2] / bgB);
      const minC = Math.min(r, g, b);
      const maxC = Math.max(r, g, b);
      const darkness = Math.max(0, 1 - minC);
      const chroma = maxC - minC;
      const strength = Math.max(darkness, chroma * 0.85);
      const li = sy * bw + sx;
      inkStr[li] = strength;
      if (strength > 0.20) {
        inkMask[li] = 1;
      }
    }
  }

  // 4. Rotation-invariant 1px (3x3) dilation to merge stripes of striped symbols at ANY angle
  // without bridging the larger gap between stacked symbols
  const dil = new Uint8Array(bw * bh);
  for (let sy = 1; sy < bh - 1; sy++) {
    const row = sy * bw;
    for (let sx = 1; sx < bw - 1; sx++) {
      if (inkMask[row + sx]) {
        dil[row - bw + sx - 1] = 1;
        dil[row - bw + sx] = 1;
        dil[row - bw + sx + 1] = 1;
        dil[row + sx - 1] = 1;
        dil[row + sx] = 1;
        dil[row + sx + 1] = 1;
        dil[row + bw + sx - 1] = 1;
        dil[row + bw + sx] = 1;
        dil[row + bw + sx + 1] = 1;
      }
    }
  }

  // 5. Connected components on dilated ink to find individual symbols
  const sLabels = new Int32Array(bw * bh);
  const sQueue = new Int32Array(bw * bh);
  let nextL = 1;
  const imgArea = w * h;
  const symbols: DetectedSymbol[] = [];

  for (let sy = 1; sy < bh - 1; sy++) {
    for (let sx = 1; sx < bw - 1; sx++) {
      const start = sy * bw + sx;
      if (!dil[start] || sLabels[start] !== 0) continue;
      const lbl = nextL++;
      let qH = 0, qT = 0;
      sQueue[qT++] = start;
      sLabels[start] = lbl;

      const pts: Point[] = [];
      const inkIdx: number[] = [];

      while (qH < qT) {
        const cur = sQueue[qH++];
        const lx = cur % bw;
        const ly = (cur - lx) / bw;
        if (inkMask[cur]) inkIdx.push(cur);

        let isB = false;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = ly + dy;
          if (ny < 0 || ny >= bh) {
            isB = true;
            continue;
          }
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = lx + dx;
            if (nx < 0 || nx >= bw) {
              isB = true;
              continue;
            }
            const np = ny * bw + nx;
            if (dil[np]) {
              if (sLabels[np] === 0) {
                sLabels[np] = lbl;
                sQueue[qT++] = np;
              }
            } else {
              isB = true;
            }
          }
        }
        if (isB) pts.push({ x: minX + lx, y: minY + ly });
      }

      if (inkIdx.length < 25 || pts.length < 8) continue;

      // Use PCA (second central moments) on the symbol's ink pixels to get the TRUE major axis!
      // Unlike minAreaRect (which aligns to a diamond's diagonal edge, off by ~24 deg),
      // PCA gives the exact symmetry axis for ovals, squiggles, AND diamonds.
      let sumX = 0, sumY = 0;
      for (let k = 0; k < inkIdx.length; k++) {
        const li = inkIdx[k];
        const lx = li % bw;
        const ly = (li - lx) / bw;
        sumX += lx;
        sumY += ly;
      }
      const meanX = sumX / inkIdx.length;
      const meanY = sumY / inkIdx.length;
      let mu20 = 0, mu02 = 0, mu11 = 0;
      for (let k = 0; k < inkIdx.length; k++) {
        const li = inkIdx[k];
        const dx = (li % bw) - meanX;
        const dy = (li - (li % bw)) / bw - meanY;
        mu20 += dx * dx;
        mu02 += dy * dy;
        mu11 += dx * dy;
      }
      let theta = 0.5 * Math.atan2(2 * mu11, mu20 - mu02);
      theta = ((theta % Math.PI) + Math.PI) % Math.PI;

      const ux = Math.cos(theta);
      const uy = Math.sin(theta);
      const vx = -uy;
      const vy = ux;
      let minU = Infinity, maxU = -Infinity;
      let minV = Infinity, maxV = -Infinity;
      for (let k = 0; k < pts.length; k++) {
        const px = pts[k].x;
        const py = pts[k].y;
        const u = px * ux + py * uy;
        const v = px * vx + py * vy;
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
      const symL = maxU - minU;
      const symS = maxV - minV;
      if (symS < 7 || symL < 16) continue;
      const aspect = symL / symS;
      const area = symL * symS;
      if (aspect < 1.15 || aspect > 3.6) continue;
      if (area < imgArea * 0.0004 || area > imgArea * 0.04) continue;

      const midU = (minU + maxU) * 0.5;
      const midV = (minV + maxV) * 0.5;
      const cx = midU * ux + midV * vx;
      const cy = midU * uy + midV * vy;

      // Coarse ink color from strongest 35% ink pixels
      const strengths = inkIdx.map((li) => ({ li, s: inkStr[li] })).sort((a, b) => b.s - a.s);
      const topN = Math.max(8, Math.floor(strengths.length * 0.35));
      const rs: number[] = [];
      const gs: number[] = [];
      const bs: number[] = [];
      for (let k = 0; k < topN; k++) {
        const li = strengths[k].li;
        const lx = li % bw;
        const ly = (li - lx) / bw;
        const gIdx = ((minY + ly) * w + (minX + lx)) * 4;
        rs.push(Math.min(1.15, rgba[gIdx] / bgR));
        gs.push(Math.min(1.15, rgba[gIdx + 1] / bgG));
        bs.push(Math.min(1.15, rgba[gIdx + 2] / bgB));
      }
      const medR = percentileNum(rs, 0.5);
      const medG = percentileNum(gs, 0.5);
      const medB = percentileNum(bs, 0.5);
      let color: 'red' | 'green' | 'purple';
      if (medG > medR * 1.05 && medG > medB * 1.02) {
        color = 'green';
      } else if (medR >= 0.62 && medR - medB >= 0.20) {
        color = 'red';
      } else {
        color = 'purple';
      }

      symbols.push({ cx, cy, theta, symL, symS, area, color, rgbN: [medR, medG, medB] });
    }
  }

  if (symbols.length < 2) return null;

  // Filter out tiny specks if there are several symbols
  const medL = percentileNum(symbols.map((s) => s.symL), 0.5);
  const goodSyms = symbols.filter((s) => s.symL >= medL * 0.50 && s.symL <= medL * 1.85);
  if (goodSyms.length < 2) return null;

  // 6. Cluster symbols into card groups:
  // Two symbols belong to the same card iff they have compatible color, similar size,
  // parallel orientation, small lateral offset, and stacked perpendicular spacing (< 1.95 * avgS).
  const m = goodSyms.length;
  const visited = new Uint8Array(m);
  const rawGroups: DetectedSymbol[][] = [];

  const canLink = (a: DetectedSymbol, b: DetectedSymbol): boolean => {
    // Compatible color (same coarse color OR close normalized RGB)
    const rgbDist = Math.hypot(
      a.rgbN[0] - b.rgbN[0],
      a.rgbN[1] - b.rgbN[1],
      a.rgbN[2] - b.rgbN[2]
    );
    if (a.color !== b.color && rgbDist > 0.14) return false;

    const sizeRatio = Math.max(a.symL, b.symL) / Math.max(1, Math.min(a.symL, b.symL));
    if (sizeRatio > 1.42) return false;

    if (angleDiffModPi(a.theta, b.theta) > 0.46) return false; // ~26 deg

    const avgTheta = meanAngleModPi([a.theta, b.theta]);
    const ux = Math.cos(avgTheta);
    const uy = Math.sin(avgTheta);
    const vx = -uy;
    const vy = ux;
    const dx = b.cx - a.cx;
    const dy = b.cy - a.cy;
    const dAlong = Math.abs(dx * ux + dy * uy);
    const dPerp = Math.abs(dx * vx + dy * vy);
    const avgL = (a.symL + b.symL) * 0.5;
    const avgS = (a.symS + b.symS) * 0.5;

    return dAlong < avgL * 0.42 && dPerp < avgS * 1.95;
  };

  for (let i = 0; i < m; i++) {
    if (visited[i]) continue;
    const grp: DetectedSymbol[] = [];
    const stack = [i];
    visited[i] = 1;
    while (stack.length > 0) {
      const idx = stack.pop()!;
      grp.push(goodSyms[idx]);
      for (let j = 0; j < m; j++) {
        if (!visited[j] && canLink(goodSyms[idx], goodSyms[j])) {
          visited[j] = 1;
          stack.push(j);
        }
      }
    }
    rawGroups.push(grp);
  }

  // If any group has > 3 symbols (e.g. two same-color cards stacked very tightly end-to-end),
  // split it along its stacking axis at the largest gap until every group has <= 3 symbols.
  const groups: DetectedSymbol[][] = [];
  const splitQueue = rawGroups.slice();
  while (splitQueue.length > 0) {
    const grp = splitQueue.pop()!;
    if (grp.length <= 3) {
      groups.push(grp);
      continue;
    }
    const theta = meanAngleModPi(grp.map((s) => s.theta));
    const vx = -Math.sin(theta);
    const vy = Math.cos(theta);
    const sorted = grp.slice().sort((a, b) => a.cx * vx + a.cy * vy - (b.cx * vx + b.cy * vy));
    let bestSplit = Math.floor(sorted.length / 2);
    let maxGap = -1;
    for (let i = 0; i < sorted.length - 1; i++) {
      const p1 = sorted[i].cx * vx + sorted[i].cy * vy;
      const p2 = sorted[i + 1].cx * vx + sorted[i + 1].cy * vy;
      const gap = p2 - p1;
      if (gap > maxGap) {
        maxGap = gap;
        bestSplit = i + 1;
      }
    }
    splitQueue.push(sorted.slice(0, bestSplit));
    splitQueue.push(sorted.slice(bestSplit));
  }

  if (groups.length < 2) return null;

  // 7. Build one oriented portrait CardCandidate per symbol group
  const results: CardCandidate[] = [];
  for (const grp of groups) {
    const theta = meanAngleModPi(grp.map((s) => s.theta));
    const ux = Math.cos(theta);
    const uy = Math.sin(theta);
    const vx = -uy;
    const vy = ux;

    let gCx = 0, gCy = 0;
    for (const s of grp) {
      gCx += s.cx;
      gCy += s.cy;
    }
    gCx /= grp.length;
    gCy /= grp.length;

    const avgL = percentileNum(grp.map((s) => s.symL), 0.5);
    const avgS = percentileNum(grp.map((s) => s.symS), 0.5);

    // Measure actual span of symbols along v so 3-symbol cards always have comfortable vertical margin
    let minV = Infinity, maxV = -Infinity;
    for (const s of grp) {
      const proj = (s.cx - gCx) * vx + (s.cy - gCy) * vy;
      if (proj - s.symS * 0.5 < minV) minV = proj - s.symS * 0.5;
      if (proj + s.symS * 0.5 > maxV) maxV = proj + s.symS * 0.5;
    }
    const symSpanV = Math.max(avgS, maxV - minV);

    const cardW = avgL * 1.56;
    const cardH = Math.max(cardW * 1.54, symSpanV + avgS * 1.15);
    const hw = cardW * 0.5;
    const hh = cardH * 0.5;

    const rawCorners: [Point, Point, Point, Point] = [
      { x: gCx - hw * ux - hh * vx, y: gCy - hw * uy - hh * vy },
      { x: gCx + hw * ux - hh * vx, y: gCy + hw * uy - hh * vy },
      { x: gCx + hw * ux + hh * vx, y: gCy + hw * uy + hh * vy },
      { x: gCx - hw * ux + hh * vx, y: gCy - hw * uy + hh * vy },
    ];
    const quad = orderCardQuadPortrait(rawCorners);
    results.push({
      quad,
      area: cardW * cardH,
      center: { x: gCx, y: gCy },
    });
  }

  // Physical non-overlap sanity check: two distinct cards cannot heavily overlap each other.
  // If any two reconstructed cards have centers closer than 0.45 * minDim, this split is spurious.
  for (let i = 0; i < results.length; i++) {
    for (let j = i + 1; j < results.length; j++) {
      const minSide = Math.sqrt(Math.min(results[i].area, results[j].area) / 1.56);
      if (dist(results[i].center, results[j].center) < minSide * 0.65) {
        return null;
      }
    }
  }

  return results;
}

/**
 * Splits a merged component of 2+ touching cards perpendicular to its minAreaRect long axis,
 * choosing the cut at the best combination of narrowest neck and darkest crease.
 */
function splitMergedComponent(
  comp: RawComponent,
  smooth: Uint8Array,
  w: number,
  h: number
): { left: RawComponent; right: RawComponent; cutWidthNorm: number; cutBrightNorm: number } | null {
  const { rect, pixels } = comp;
  // Unit vector along the LONG side of rect
  const c0 = rect.corners[0];
  const c1 = rect.corners[1];
  const c2 = rect.corners[2];
  const e01 = dist(c0, c1);
  const e12 = dist(c1, c2);
  let ux: number, uy: number, S: number;
  if (e01 >= e12) {
    ux = (c1.x - c0.x) / e01;
    uy = (c1.y - c0.y) / e01;
    S = e12;
  } else {
    ux = (c2.x - c1.x) / e12;
    uy = (c2.y - c1.y) / e12;
    S = e01;
  }
  const vx = -uy;
  const vy = ux;

  let minU = Infinity, maxU = -Infinity;
  const us = new Float32Array(pixels.length);
  const vs = new Float32Array(pixels.length);
  let totalSmooth = 0;

  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i];
    const x = p % w;
    const y = (p - x) / w;
    const u = x * ux + y * uy;
    const v = x * vx + y * vy;
    us[i] = u;
    vs[i] = v;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    totalSmooth += smooth[p];
  }

  const spanU = maxU - minU;
  const numBins = Math.max(20, Math.round(spanU));
  const binMinV = new Float32Array(numBins).fill(Infinity);
  const binMaxV = new Float32Array(numBins).fill(-Infinity);
  const binCount = new Int32Array(numBins);
  const binSmoothSum = new Float64Array(numBins);

  for (let i = 0; i < pixels.length; i++) {
    const b = Math.min(numBins - 1, Math.max(0, Math.floor(((us[i] - minU) / spanU) * numBins)));
    binCount[b]++;
    binSmoothSum[b] += smooth[pixels[i]];
    if (vs[i] < binMinV[b]) binMinV[b] = vs[i];
    if (vs[i] > binMaxV[b]) binMaxV[b] = vs[i];
  }

  const meanSmooth = totalSmooth / Math.max(1, pixels.length);
  const bStart = Math.floor(numBins * 0.28);
  const bEnd = Math.ceil(numBins * 0.72);

  let bestBin = Math.floor(numBins * 0.5);
  let bestCost = Infinity;
  let bestWidthNorm = 1;
  let bestBrightNorm = 1;

  for (let b = bStart; b <= bEnd; b++) {
    // 3-bin smoothed neck width and brightness
    let spanSum = 0;
    let smSum = 0;
    let cntSum = 0;
    let kCount = 0;
    for (let k = Math.max(0, b - 1); k <= Math.min(numBins - 1, b + 1); k++) {
      const span = binCount[k] > 0 ? binMaxV[k] - binMinV[k] + 1 : 0;
      spanSum += span;
      smSum += binSmoothSum[k];
      cntSum += binCount[k];
      kCount++;
    }
    const widthNorm = (spanSum / kCount) / Math.max(1, S);
    const brightNorm = cntSum > 0 ? (smSum / cntSum) / Math.max(1, meanSmooth) : 0.5;
    const centerPen = Math.abs(b / numBins - 0.5);
    const cost = widthNorm * 1.1 + brightNorm * 1.4 + centerPen * 0.35;
    if (cost < bestCost) {
      bestCost = cost;
      bestBin = b;
      bestWidthNorm = widthNorm;
      bestBrightNorm = brightNorm;
    }
  }

  const uCut = minU + ((bestBin + 0.5) / numBins) * spanU;
  const leftPx: number[] = [];
  const rightPx: number[] = [];
  for (let i = 0; i < pixels.length; i++) {
    if (us[i] < uCut - 1) leftPx.push(pixels[i]);
    else if (us[i] > uCut + 1) rightPx.push(pixels[i]);
  }

  const cLeft = buildComponentFromPixels(leftPx, w, h, comp.touchesBorder);
  const cRight = buildComponentFromPixels(rightPx, w, h, comp.touchesBorder);
  if (!cLeft || !cRight) return null;
  return { left: cLeft, right: cRight, cutWidthNorm: bestWidthNorm, cutBrightNorm: bestBrightNorm };
}

/**
 * Primary card detector: segments bright, low-saturation card rectangles on dark/wood/textured backgrounds.
 * Uses local adaptive contrast (via integral image) so uneven lighting and tablecloth glare do not merge with cards,
 * and splits merged pairs of touching cards.
 */
function detectBrightCards(
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): { candidates: CardCandidate[]; hasGiantWhiteRegion: boolean } {
  const n = w * h;
  // Paper whiteness score: min(R,G,B) penalizes colored backgrounds (green tablecloth, wood, red fabric)
  // while staying high on white cards even under warm tungsten lighting.
  const score = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const idx = i * 4;
    const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
    const minC = Math.min(r, g, b);
    const maxC = Math.max(r, g, b);
    const chroma = maxC - minC;
    const penalty = Math.max(0, chroma - 35) * 0.55;
    score[i] = Math.max(0, Math.min(255, Math.round(minC - penalty)));
  }

  // 3x3 box blur to smooth wood grain & noise
  const smooth = new Uint8Array(n);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = row + x;
      smooth[p] =
        (score[p - w - 1] +
          score[p - w] +
          score[p - w + 1] +
          score[p - 1] +
          score[p] +
          score[p + 1] +
          score[p + w - 1] +
          score[p + w] +
          score[p + w + 1]) /
        9;
    }
  }

  const integ = computeIntegral(smooth, w, h);
  const rad = Math.round(Math.max(w, h) * 0.14);

  const mask = new Uint8Array(n);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = row + x;
      const localM = boxMean(integ, w, h, x, y, rad);
      const idx = p * 4;
      const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      // Either locally brighter than surrounding background, OR unambiguously bright neutral white paper
      // (keeps the center of large 3x3 / 3x4 blocks of touching cards solid even when localM is high).
      if ((smooth[p] >= localM + 14 && smooth[p] >= 72) || (smooth[p] >= 158 && chroma < 36)) {
        mask[p] = 1;
      }
    }
  }

  // 2px cross erosion to break thin bridges between barely touching cards or specular highlights
  const eroded = new Uint8Array(n);
  for (let y = 2; y < h - 2; y++) {
    const row = y * w;
    for (let x = 2; x < w - 2; x++) {
      const p = row + x;
      if (
        mask[p] &&
        mask[p - 1] &&
        mask[p + 1] &&
        mask[p - w] &&
        mask[p + w] &&
        mask[p - 2] &&
        mask[p + 2] &&
        mask[p - 2 * w] &&
        mask[p + 2 * w]
      ) {
        eroded[p] = 1;
      }
    }
  }

  // Connected components (4-connectivity)
  const labels = new Int32Array(n);
  const queue = new Int32Array(n);
  const imgArea = w * h;
  const minCardArea = imgArea * 0.0025;
  const maxCardArea = imgArea * 0.16;

  const rawComps: RawComponent[] = [];
  const giantSplitCandidates: CardCandidate[] = [];
  let hasGiantWhiteRegion = false;
  let nextLabel = 1;

  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const start = y * w + x;
      if (!eroded[start] || labels[start] !== 0) continue;

      const label = nextLabel++;
      let qH = 0, qT = 0;
      queue[qT++] = start;
      labels[start] = label;

      let count = 0;
      let touchesBorder = false;
      const pixels: number[] = [];

      while (qH < qT) {
        const cur = queue[qH++];
        count++;
        pixels.push(cur);
        const cx = cur % w;
        const cy = (cur - cx) / w;
        if (cx <= 3 || cx >= w - 4 || cy <= 3 || cy >= h - 4) {
          touchesBorder = true;
        }

        const n0 = cur - 1;
        const n1 = cur + 1;
        const n2 = cur - w;
        const n3 = cur + w;

        if (cx > 0 && eroded[n0] && labels[n0] === 0) {
          labels[n0] = label;
          queue[qT++] = n0;
        }
        if (cx < w - 1 && eroded[n1] && labels[n1] === 0) {
          labels[n1] = label;
          queue[qT++] = n1;
        }
        if (cy > 0 && eroded[n2] && labels[n2] === 0) {
          labels[n2] = label;
          queue[qT++] = n2;
        }
        if (cy < h - 1 && eroded[n3] && labels[n3] === 0) {
          labels[n3] = label;
          queue[qT++] = n3;
        }
      }

      if (count > imgArea * 0.18) {
        hasGiantWhiteRegion = true;
      }

      if (count < minCardArea) continue;
      if (touchesBorder && count < imgArea * 0.015) continue;

      if (count > maxCardArea) {
        // Large merged cluster of touching cards (or white table): split directly by symbol groups
        const symCards = splitRegionBySymbolGroups(pixels, rgba, w, h);
        if (symCards && symCards.length >= 2) {
          for (const sc of symCards) {
            giantSplitCandidates.push(sc);
          }
        }
        continue;
      }

      const comp = buildComponentFromPixels(pixels, w, h, touchesBorder);
      if (comp) rawComps.push(comp);
    }
  }

  // Estimate typical single-card hullArea from well-behaved components
  const singleLike = rawComps
    .filter((c) => c.aspect <= 1.95 && c.rectangularity >= 0.84)
    .map((c) => c.hullArea)
    .sort((a, b) => a - b);
  const globalMedHullArea =
    singleLike.length >= 2
      ? singleLike[Math.floor(singleLike.length * 0.5)]
      : rawComps.length > 0
      ? rawComps.map((c) => c.hullArea).sort((a, b) => a - b)[Math.floor(rawComps.length * 0.4)]
      : 0;

  const makeCandidate = (comp: RawComponent, splitChildren?: CardCandidate[]): CardCandidate | null => {
    // Allow non-rectangular merged clusters (e.g. L/T-shaped 3+ touching cards) when splitChildren are present
    if (!splitChildren) {
      // Cards under strong perspective can be trapezoidal, so allow down to 0.70
      if (comp.rectangularity < 0.70) return null;
      if (comp.aspect > 2.45) return null;
    }

    // Expand quad slightly outward by 2.5px to compensate for 2px erosion
    const rawQuad = approximateCardQuad(comp.hull);
    const cx = (rawQuad[0].x + rawQuad[1].x + rawQuad[2].x + rawQuad[3].x) * 0.25;
    const cy = (rawQuad[0].y + rawQuad[1].y + rawQuad[2].y + rawQuad[3].y) * 0.25;
    const quad = rawQuad.map((pt) => {
      const dx = pt.x - cx;
      const dy = pt.y - cy;
      const len = Math.hypot(dx, dy) || 1;
      return { x: pt.x + (dx / len) * 2.5, y: pt.y + (dy / len) * 2.5 };
    }) as [Point, Point, Point, Point];

    const qArea = polygonArea(quad);
    return { quad, area: qArea, center: { x: cx, y: cy }, splitChildren };
  };

  // Recursively build candidate (with symbol-group splitting first, then geometric split fallback)
  const buildWithSplit = (comp: RawComponent, depth: number): CardCandidate | null => {
    // 1. Primary split: detect distinct symbol groups inside this bright region.
    // Works for 2, 3, 4+ touching cards in ANY arrangement (side-by-side, end-to-end, L-shape, 2x2, tilted).
    if (depth === 0) {
      const symCards = splitRegionBySymbolGroups(comp.pixels, rgba, w, h);
      if (symCards && symCards.length >= 2) {
        return makeCandidate(comp, symCards);
      }
    }

    // 2. Secondary fallback: geometric neck/crease split for elongated or oversized pairs
    let localMedArea = globalMedHullArea;
    if (rawComps.length >= 4) {
      const nbrs = rawComps
        .filter((o) => o !== comp && o.aspect <= 1.95 && o.rectangularity >= 0.84)
        .sort((a, b) => dist(a.center, comp.center) - dist(b.center, comp.center))
        .slice(0, 3)
        .map((o) => o.hullArea)
        .sort((a, b) => a - b);
      if (nbrs.length >= 2) {
        localMedArea = nbrs[Math.floor(nbrs.length * 0.5)];
      }
    }

    const isElongatedMerged = comp.aspect > 2.02 && comp.hullArea >= localMedArea * 1.25;
    const isLargeMerged =
      localMedArea > 0 &&
      (comp.hullArea > localMedArea * 1.55 ||
        (comp.hullArea > localMedArea * 1.38 && comp.rectangularity < 0.85));

    if (depth < 2 && (isElongatedMerged || isLargeMerged)) {
      const split = splitMergedComponent(comp, smooth, w, h);
      const hasNeckOrCrease =
        split !== null &&
        (isElongatedMerged ||
          comp.rectangularity < 0.85 ||
          split.cutWidthNorm < 0.86 ||
          split.cutBrightNorm < 0.90);
      if (
        split &&
        hasNeckOrCrease &&
        split.left.hullArea >= minCardArea &&
        split.right.hullArea >= minCardArea &&
        split.left.rectangularity >= 0.72 &&
        split.right.rectangularity >= 0.72
      ) {
        const leftCand = buildWithSplit(split.left, depth + 1);
        const rightCand = buildWithSplit(split.right, depth + 1);
        if (leftCand && rightCand) {
          // Keep parent candidate with splitChildren so analyzer can verify both halves are valid cards
          return makeCandidate(comp, [leftCand, rightCand]);
        }
      }
    }

    return makeCandidate(comp);
  };

  const candidates: CardCandidate[] = giantSplitCandidates.slice();
  for (const comp of rawComps) {
    const cand = buildWithSplit(comp, 0);
    if (cand) candidates.push(cand);
  }

  // Filter area outliers relative to median of top candidates (allowing 5x range for strong perspective)
  if (candidates.length >= 4) {
    const areas = candidates.map((c) => c.area).sort((a, b) => a - b);
    const med = areas[Math.floor(areas.length * 0.5)];
    const filtered = candidates.filter((c) => c.area >= med * 0.16 && c.area <= med * 4.5);
    return { candidates: filtered, hasGiantWhiteRegion };
  }

  return { candidates, hasGiantWhiteRegion };
}

/**
 * Fallback detector for white tables where cards touch edge-to-edge (e.g. Set-1_weiss-eng-gerade.jpg).
 * Detects colored/dark symbols directly on bright surfaces, then groups stacked parallel symbols into cards.
 */
function detectCardsBySymbolClustering(
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): CardCandidate[] {
  const n = w * h;

  // Estimate bright surface (white table/card paper) mask: high lum, low chroma
  const isBrightPaper = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const idx = i * 4;
    const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    if (lum > 140 && chroma < 48) isBrightPaper[i] = 1;
  }

  // Flood-fill outside of the bright table from image borders to get a hole-filled tableMask
  // (so solid colored symbols completely inside white cards are included in tableMask!)
  const outsideTable = new Uint8Array(n);
  const tQueue = new Int32Array(n);
  let tH = 0, tT = 0;
  for (let x = 0; x < w; x++) {
    if (!isBrightPaper[x]) { outsideTable[x] = 1; tQueue[tT++] = x; }
    const bIdx = (h - 1) * w + x;
    if (!isBrightPaper[bIdx]) { outsideTable[bIdx] = 1; tQueue[tT++] = bIdx; }
  }
  for (let y = 1; y < h - 1; y++) {
    const lIdx = y * w;
    if (!isBrightPaper[lIdx]) { outsideTable[lIdx] = 1; tQueue[tT++] = lIdx; }
    const rIdx = y * w + (w - 1);
    if (!isBrightPaper[rIdx]) { outsideTable[rIdx] = 1; tQueue[tT++] = rIdx; }
  }
  while (tH < tT) {
    const cur = tQueue[tH++];
    const cx = cur % w;
    const cy = (cur - cx) / w;
    if (cx > 0 && !outsideTable[cur - 1] && !isBrightPaper[cur - 1]) {
      outsideTable[cur - 1] = 1; tQueue[tT++] = cur - 1;
    }
    if (cx < w - 1 && !outsideTable[cur + 1] && !isBrightPaper[cur + 1]) {
      outsideTable[cur + 1] = 1; tQueue[tT++] = cur + 1;
    }
    if (cy > 0 && !outsideTable[cur - w] && !isBrightPaper[cur - w]) {
      outsideTable[cur - w] = 1; tQueue[tT++] = cur - w;
    }
    if (cy < h - 1 && !outsideTable[cur + w] && !isBrightPaper[cur + w]) {
      outsideTable[cur + w] = 1; tQueue[tT++] = cur + w;
    }
  }

  // Detect ink pixels anywhere inside the hole-filled white table region
  const inkMask = new Uint8Array(n);
  for (let y = 4; y < h - 4; y++) {
    for (let x = 4; x < w - 4; x++) {
      const p = y * w + x;
      if (outsideTable[p]) continue;
      const idx = p * 4;
      const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (chroma > 28 || (lum < 120 && chroma > 14)) {
        inkMask[p] = 1;
      }
    }
  }

  // Horizontal-only dilation (dx ±3, dy 0) so striped symbols merge without merging vertically stacked symbols
  const dil = new Uint8Array(n);
  const rad = 3;
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = rad; x < w - rad; x++) {
      if (inkMask[row + x]) {
        for (let dx = -rad; dx <= rad; dx++) {
          dil[row + x + dx] = 1;
        }
      }
    }
  }

  // Connected components on dilated ink blobs
  const labels = new Int32Array(n);
  const queue = new Int32Array(n);
  let nextLabel = 1;

  interface SymBox {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    cx: number;
    cy: number;
    w: number;
    h: number;
    area: number;
  }

  const symbols: SymBox[] = [];
  const imgArea = w * h;

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const start = y * w + x;
      if (!dil[start] || labels[start] !== 0) continue;
      const label = nextLabel++;
      let qH = 0, qT = 0;
      queue[qT++] = start;
      labels[start] = label;
      let minX = x, maxX = x, minY = y, maxY = y, cnt = 0;

      while (qH < qT) {
        const cur = queue[qH++];
        cnt++;
        const cx = cur % w;
        const cy = (cur - cx) / w;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        const nbrs = [cur - 1, cur + 1, cur - w, cur + w];
        for (const np of nbrs) {
          if (np >= 0 && np < n && dil[np] && labels[np] === 0) {
            labels[np] = label;
            queue[qT++] = np;
          }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const longS = Math.max(bw, bh);
      const shortS = Math.min(bw, bh);
      const aspect = longS / Math.max(1, shortS);
      if (
        bw * bh >= imgArea * 0.0012 &&
        bw * bh <= imgArea * 0.03 &&
        aspect >= 1.25 &&
        aspect <= 3.3 &&
        cnt >= 80
      ) {
        symbols.push({
          minX,
          maxX,
          minY,
          maxY,
          cx: (minX + maxX) * 0.5,
          cy: (minY + maxY) * 0.5,
          w: bw,
          h: bh,
          area: bw * bh,
        });
      }
    }
  }

  if (symbols.length === 0) return [];

  // Filter symbol sizes around median symbol width/height
  const medW = symbols.map((s) => s.w).sort((a, b) => a - b)[Math.floor(symbols.length / 2)];
  const medH = symbols.map((s) => s.h).sort((a, b) => a - b)[Math.floor(symbols.length / 2)];
  const goodSyms = symbols.filter(
    (s) => s.w >= medW * 0.65 && s.w <= medW * 1.45 && s.h >= medH * 0.55 && s.h <= medH * 1.55
  );

  // Cluster symbols belonging to the same card:
  // On a portrait card, symbols are stacked vertically (same X within 0.45*medW, Y gap < 1.65*medH)
  const visited = new Uint8Array(goodSyms.length);
  const candidates: CardCandidate[] = [];

  for (let i = 0; i < goodSyms.length; i++) {
    if (visited[i]) continue;
    const group: SymBox[] = [];
    const stack = [i];
    visited[i] = 1;

    while (stack.length > 0) {
      const idx = stack.pop()!;
      const s = goodSyms[idx];
      group.push(s);
      for (let j = 0; j < goodSyms.length; j++) {
        if (visited[j]) continue;
        const o = goodSyms[j];
        const dx = Math.abs(s.cx - o.cx);
        const dy = Math.abs(s.cy - o.cy);
        // Same column & adjacent vertically (within 1.55 * medH center-to-center)
        if (dx < medW * 0.40 && dy < medH * 1.65) {
          visited[j] = 1;
          stack.push(j);
        }
      }
    }

    if (group.length >= 1 && group.length <= 3) {
      let gCx = 0, gCy = 0;
      for (const s of group) {
        gCx += s.cx;
        gCy += s.cy;
      }
      gCx /= group.length;
      gCy /= group.length;

      // Standard Set card proportions relative to symbol width:
      // Card width ≈ 1.55 * medW, Card height ≈ 1.57 * cardW
      const cardW = medW * 1.58;
      const cardH = cardW * 1.56;
      const x0 = Math.max(0, gCx - cardW * 0.5);
      const x1 = Math.min(w - 1, gCx + cardW * 0.5);
      const y0 = Math.max(0, gCy - cardH * 0.5);
      const y1 = Math.min(h - 1, gCy + cardH * 0.5);

      const quad = orderCardQuadPortrait([
        { x: x0, y: y0 },
        { x: x1, y: y0 },
        { x: x1, y: y1 },
        { x: x0, y: y1 },
      ]);
      candidates.push({
        quad,
        area: (x1 - x0) * (y1 - y0),
        center: { x: gCx, y: gCy },
      });
    }
  }

  return candidates;
}

/**
 * Detects candidate Set card quads in the original image coordinate space.
 */
export function detectCardCandidates(
  rgba: Uint8ClampedArray,
  origW: number,
  origH: number,
  maxDim = 900
): CardCandidate[] {
  const { data, width, height, scale } = downscaleRgba(rgba, origW, origH, maxDim);
  const { candidates: primary, hasGiantWhiteRegion } = detectBrightCards(data, width, height);

  let chosen = primary;
  if (primary.length < 3 || (hasGiantWhiteRegion && primary.length < 6)) {
    const fallback = detectCardsBySymbolClustering(data, width, height);
    if (fallback.length > primary.length) {
      chosen = fallback;
    }
  }

  // Deduplicate overlapping centers
  const deduped: CardCandidate[] = [];
  for (const c of chosen) {
    const minDim = Math.sqrt(c.area) * 0.4;
    const isDup = deduped.some((e) => dist(e.center, c.center) < minDim);
    if (!isDup) deduped.push(c);
  }

  // Map quads back to original image coordinates (recursively for splitChildren)
  const inv = 1 / scale;
  const scaleCandidate = (c: CardCandidate): CardCandidate => {
    const scaledQuad: [Point, Point, Point, Point] = [
      { x: c.quad[0].x * inv, y: c.quad[0].y * inv },
      { x: c.quad[1].x * inv, y: c.quad[1].y * inv },
      { x: c.quad[2].x * inv, y: c.quad[2].y * inv },
      { x: c.quad[3].x * inv, y: c.quad[3].y * inv },
    ];
    return {
      quad: scaledQuad,
      area: c.area * inv * inv,
      center: { x: c.center.x * inv, y: c.center.y * inv },
      splitChildren: c.splitChildren?.map(scaleCandidate),
    };
  };
  return deduped.map(scaleCandidate);
}
