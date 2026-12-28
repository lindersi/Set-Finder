import type { Point } from '../types.ts';
import { approximateCardQuad, convexHull, dist, minAreaRect, orderCardQuadPortrait, polygonArea } from './geometry.ts';

export interface CardCandidate {
  quad: [Point, Point, Point, Point];
  area: number;
  center: Point;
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

/** Otsu threshold on a 0..255 grayscale array */
function otsuThreshold(gray: Uint8Array): number {
  const hist = new Int32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;

  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];

  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let thresh = 128;

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      thresh = t;
    }
  }
  return thresh;
}

/**
 * Primary card detector: segments bright, low-saturation card rectangles on dark/wood/textured backgrounds.
 * Returns card quads in the downscaled coordinate space, plus whether a giant bright region (white table) was seen.
 */
function detectBrightCards(
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): { candidates: CardCandidate[]; hasGiantWhiteRegion: boolean } {
  const n = w * h;
  // Paper score: high luminance, penalized if high color saturation (rejects bright red blankets/polka dots)
  const score = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const idx = i * 4;
    const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    // Warm-lit white cards can have chroma ~35-55; bright red fabric has chroma > 95
    const penalty = Math.max(0, chroma - 55) * 1.1;
    score[i] = Math.max(0, Math.min(255, Math.round(lum - penalty)));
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

  const otsu = otsuThreshold(smooth);
  const thresh = Math.max(85, Math.min(205, otsu + 4));

  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (smooth[i] >= thresh) mask[i] = 1;
  }

  // 1px erosion to break thin bridges (e.g. wood highlights between cards)
  const eroded = new Uint8Array(n);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = row + x;
      if (mask[p] && mask[p - 1] && mask[p + 1] && mask[p - w] && mask[p + w]) {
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

  const candidates: CardCandidate[] = [];
  let hasGiantWhiteRegion = false;
  let nextLabel = 1;

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const start = y * w + x;
      if (!eroded[start] || labels[start] !== 0) continue;

      const label = nextLabel++;
      let qH = 0, qT = 0;
      queue[qT++] = start;
      labels[start] = label;

      let count = 0;
      let touchesBorder = false;
      const boundaryPts: Point[] = [];

      while (qH < qT) {
        const cur = queue[qH++];
        count++;
        const cx = cur % w;
        const cy = (cur - cx) / w;
        if (cx <= 2 || cx >= w - 3 || cy <= 2 || cy >= h - 3) {
          touchesBorder = true;
        }

        let isBoundary = false;
        const n0 = cur - 1;
        const n1 = cur + 1;
        const n2 = cur - w;
        const n3 = cur + w;

        if (cx > 0 && eroded[n0]) {
          if (labels[n0] === 0) {
            labels[n0] = label;
            queue[qT++] = n0;
          }
        } else isBoundary = true;

        if (cx < w - 1 && eroded[n1]) {
          if (labels[n1] === 0) {
            labels[n1] = label;
            queue[qT++] = n1;
          }
        } else isBoundary = true;

        if (cy > 0 && eroded[n2]) {
          if (labels[n2] === 0) {
            labels[n2] = label;
            queue[qT++] = n2;
          }
        } else isBoundary = true;

        if (cy < h - 1 && eroded[n3]) {
          if (labels[n3] === 0) {
            labels[n3] = label;
            queue[qT++] = n3;
          }
        } else isBoundary = true;

        if (isBoundary) {
          boundaryPts.push({ x: cx, y: cy });
        }
      }

      if (count > imgArea * 0.18) {
        hasGiantWhiteRegion = true;
        continue;
      }

      if (count < minCardArea || count > maxCardArea) continue;
      if (touchesBorder && count < imgArea * 0.015) continue;

      const hull = convexHull(boundaryPts);
      if (hull.length < 4) continue;

      const rect = minAreaRect(hull);
      if (rect.area <= 0) continue;

      const hullArea = polygonArea(hull);
      const rectangularity = hullArea / rect.area;
      // Cards under strong perspective can be trapezoidal, so allow down to 0.70
      if (rectangularity < 0.70) continue;

      const longSide = Math.max(rect.width, rect.height);
      const shortSide = Math.min(rect.width, rect.height);
      if (shortSide < 18) continue;
      const aspect = longSide / shortSide;
      if (aspect > 2.45) continue;

      const quad = approximateCardQuad(hull);
      const qArea = polygonArea(quad);
      const center = {
        x: (quad[0].x + quad[1].x + quad[2].x + quad[3].x) * 0.25,
        y: (quad[0].y + quad[1].y + quad[2].y + quad[3].y) * 0.25,
      };

      candidates.push({ quad, area: qArea, center });
    }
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

  // Map quads back to original image coordinates
  const inv = 1 / scale;
  return deduped.map((c) => {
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
    };
  });
}
