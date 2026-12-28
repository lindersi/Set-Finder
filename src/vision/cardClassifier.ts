import type { CardColor, CardCount, CardShading, CardShape, Point } from '../types.ts';
import { convexHull, polygonArea } from './geometry.ts';

export interface CardClassification {
  valid: boolean;
  color: CardColor;
  count: CardCount;
  shading: CardShading;
  shape: CardShape;
  confidence: number;
  debug: {
    bgRgb: [number, number, number];
    inkRgbNorm: [number, number, number];
    hue: number;
    symbolCountRaw: number;
    interiorInkRatio: number;
    meanInteriorDarkness: number;
    stripeEnergy: number;
    extent: number;
    solidity: number;
    waveAsym: number;
    tipWidthRatio: number;
  };
}

interface SymbolBlob {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  w: number;
  h: number;
  inkPixels: number[]; // indices in cardW x cardH
  filledMask: Uint8Array; // w x h (1 = inside symbol)
  filledArea: number;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)));
  return sorted[idx];
}

function rgbToHue(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d < 1e-6) return 0;
  let h = 0;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return h;
}

/**
 * Classifies a perspective-warped portrait Set card (default 120 x 180 RGBA).
 */
export function classifyWarpedCard(
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): CardClassification {
  const invalidResult = (): CardClassification => ({
    valid: false,
    color: 'red',
    count: 1,
    shading: 'solid',
    shape: 'oval',
    confidence: 0,
    debug: {
      bgRgb: [255, 255, 255],
      inkRgbNorm: [1, 1, 1],
      hue: 0,
      symbolCountRaw: 0,
      interiorInkRatio: 0,
      meanInteriorDarkness: 0,
      stripeEnergy: 0,
      extent: 0,
      solidity: 0,
      waveAsym: 0,
      tipWidthRatio: 0,
    },
  });

  // 1. Estimate card paper white-balance from outer ring (margin 5..14px, avoiding very edge)
  const bgRs: number[] = [];
  const bgGs: number[] = [];
  const bgBs: number[] = [];
  for (let y = 5; y < h - 5; y += 2) {
    for (let x = 5; x < w - 5; x += 2) {
      const inRing = x < 14 || x >= w - 14 || y < 14 || y >= h - 14;
      if (!inRing) continue;
      const idx = (y * w + x) * 4;
      const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
      // Exclude very dark pixels (in case quad slightly clipped table)
      if (r + g + b > 240) {
        bgRs.push(r);
        bgGs.push(g);
        bgBs.push(b);
      }
    }
  }

  if (bgRs.length < 30) return invalidResult();

  const bgR = Math.max(80, percentile(bgRs, 0.72));
  const bgG = Math.max(80, percentile(bgGs, 0.72));
  const bgB = Math.max(80, percentile(bgBs, 0.72));

  // 2. Compute normalized RGB & ink strength map inside inner card region
  const marginX = Math.round(w * 0.08);
  const marginY = Math.round(h * 0.06);

  const inkStrength = new Float32Array(w * h);
  const normR = new Float32Array(w * h);
  const normG = new Float32Array(w * h);
  const normB = new Float32Array(w * h);
  const inkMask = new Uint8Array(w * h);

  let inkCount = 0;
  for (let y = marginY; y < h - marginY; y++) {
    for (let x = marginX; x < w - marginX; x++) {
      const p = y * w + x;
      const idx = p * 4;
      const r = Math.min(1.15, rgba[idx] / bgR);
      const g = Math.min(1.15, rgba[idx + 1] / bgG);
      const b = Math.min(1.15, rgba[idx + 2] / bgB);
      normR[p] = r;
      normG[p] = g;
      normB[p] = b;

      const minC = Math.min(r, g, b);
      const maxC = Math.max(r, g, b);
      const darkness = Math.max(0, 1 - minC);
      const chroma = maxC - minC;
      const strength = Math.max(darkness, chroma * 0.85);
      inkStrength[p] = strength;

      if (strength > 0.20) {
        inkMask[p] = 1;
        inkCount++;
      }
    }
  }

  // Must have enough ink to be a card, but not be completely dark
  const innerArea = (w - 2 * marginX) * (h - 2 * marginY);
  if (inkCount < innerArea * 0.015 || inkCount > innerArea * 0.72) {
    return invalidResult();
  }

  // 3. Horizontal-only morphological closing to merge vertical stripes without merging stacked symbols
  const dilated = new Uint8Array(w * h);
  const dilateRx = 4;
  for (let y = marginY; y < h - marginY; y++) {
    const rowOff = y * w;
    for (let x = marginX; x < w - marginX; x++) {
      if (inkMask[rowOff + x]) {
        const x0 = Math.max(marginX, x - dilateRx);
        const x1 = Math.min(w - marginX - 1, x + dilateRx);
        for (let xx = x0; xx <= x1; xx++) {
          dilated[rowOff + xx] = 1;
        }
      }
    }
  }
  // Small 1px vertical dilation to seal thin horizontal outline breaks, then erode X slightly
  const closed = new Uint8Array(w * h);
  for (let y = marginY + 1; y < h - marginY - 1; y++) {
    for (let x = marginX + 2; x < w - marginX - 2; x++) {
      const p = y * w + x;
      // Erode X by 2px so horizontal width stays accurate
      if (dilated[p - 2] && dilated[p - 1] && dilated[p] && dilated[p + 1] && dilated[p + 2]) {
        closed[p] = 1;
      } else if (inkMask[p]) {
        closed[p] = 1;
      }
    }
  }

  // 4. Connected components on `closed` to find symbol blobs
  const labels = new Int32Array(w * h);
  const blobs: SymbolBlob[] = [];
  let nextLabel = 1;
  const queue = new Int32Array(w * h);

  for (let y = marginY; y < h - marginY; y++) {
    for (let x = marginX; x < w - marginX; x++) {
      const start = y * w + x;
      if (!closed[start] || labels[start] !== 0) continue;

      const label = nextLabel++;
      let qHead = 0, qTail = 0;
      queue[qTail++] = start;
      labels[start] = label;

      let minX = x, maxX = x, minY = y, maxY = y;
      const compPixels: number[] = [];

      while (qHead < qTail) {
        const cur = queue[qHead++];
        compPixels.push(cur);
        const cx = cur % w;
        const cy = (cur - cx) / w;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        // 8-connectivity inside a symbol (helps thin diagonal diamond outlines)
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < marginY || ny >= h - marginY) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < marginX || nx >= w - marginX) continue;
            const np = ny * w + nx;
            if (closed[np] && labels[np] === 0) {
              labels[np] = label;
              queue[qTail++] = np;
            }
          }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;

      // Reject blobs touching the inner crop border (dark table/wood edge leakage)
      const touchesInnerBorder =
        minX <= marginX + 1 ||
        maxX >= w - marginX - 2 ||
        minY <= marginY + 1 ||
        maxY >= h - marginY - 2;
      if (touchesInnerBorder) continue;

      // Filter plausible Set symbol dimensions on a 120x180 card:
      // Each symbol is ~50-95px wide, ~20-55px tall, aspect ratio w/h ~1.3-3.2
      if (bw >= w * 0.30 && bw <= w * 0.88 && bh >= h * 0.11 && bh <= h * 0.38) {
        const aspect = bw / bh;
        if (aspect >= 1.15 && aspect <= 3.6 && compPixels.length >= 120) {
          // Build filled silhouette via exterior flood-fill on padded bbox
          const pw = bw + 2;
          const ph = bh + 2;
          const solid = new Uint8Array(pw * ph);
          for (const p of compPixels) {
            const px = (p % w) - minX + 1;
            const py = Math.floor(p / w) - minY + 1;
            solid[py * pw + px] = 1;
          }
          // Dilate solid by 1px to guarantee sealed boundary before flood-filling outside
          const sealed = new Uint8Array(pw * ph);
          for (let sy = 1; sy < ph - 1; sy++) {
            for (let sx = 1; sx < pw - 1; sx++) {
              const si = sy * pw + sx;
              if (
                solid[si] ||
                solid[si - 1] ||
                solid[si + 1] ||
                solid[si - pw] ||
                solid[si + pw]
              ) {
                sealed[si] = 1;
              }
            }
          }

          // BFS from (0,0) on `sealed == 0`
          const outside = new Uint8Array(pw * ph);
          const fQueue = new Int32Array(pw * ph);
          let fH = 0, fT = 0;
          outside[0] = 1;
          fQueue[fT++] = 0;
          while (fH < fT) {
            const cur = fQueue[fH++];
            const fx = cur % pw;
            const fy = (cur - fx) / pw;
            const nbrs = [
              fx > 0 ? cur - 1 : -1,
              fx < pw - 1 ? cur + 1 : -1,
              fy > 0 ? cur - pw : -1,
              fy < ph - 1 ? cur + pw : -1,
            ];
            for (const np of nbrs) {
              if (np >= 0 && !outside[np] && !sealed[np]) {
                outside[np] = 1;
                fQueue[fT++] = np;
              }
            }
          }

          const filledMask = new Uint8Array(bw * bh);
          let filledArea = 0;
          for (let sy = 0; sy < bh; sy++) {
            for (let sx = 0; sx < bw; sx++) {
              const pi = (sy + 1) * pw + (sx + 1);
              if (!outside[pi]) {
                filledMask[sy * bw + sx] = 1;
                filledArea++;
              }
            }
          }

          // Collect original ink pixels inside this blob's bbox
          const blobInkPixels: number[] = [];
          for (let sy = minY; sy <= maxY; sy++) {
            for (let sx = minX; sx <= maxX; sx++) {
              const p = sy * w + sx;
              if (inkMask[p]) blobInkPixels.push(p);
            }
          }

          if (filledArea >= bw * bh * 0.35) {
            blobs.push({
              minX,
              maxX,
              minY,
              maxY,
              w: bw,
              h: bh,
              inkPixels: blobInkPixels,
              filledMask,
              filledArea,
            });
          }
        }
      }
    }
  }

  // Sort blobs top-to-bottom and filter out any stray tiny blobs inconsistent with the largest symbol
  blobs.sort((a, b) => b.filledArea - a.filledArea);
  if (blobs.length === 0) return invalidResult();

  const refArea = blobs[0].filledArea;
  const refW = blobs[0].w;
  const validBlobs = blobs
    .filter((b) => b.filledArea >= refArea * 0.48 && b.w >= refW * 0.65)
    .slice(0, 3)
    .sort((a, b) => a.minY - b.minY);

  if (validBlobs.length === 0 || validBlobs.length > 3) {
    return invalidResult();
  }

  const count = validBlobs.length as CardCount;

  // 5. Color classification using strongest ink pixels across valid blobs
  const allInkStrengths: { p: number; s: number }[] = [];
  for (const b of validBlobs) {
    for (const p of b.inkPixels) {
      allInkStrengths.push({ p, s: inkStrength[p] });
    }
  }
  allInkStrengths.sort((a, b) => b.s - a.s);
  const topN = Math.max(15, Math.floor(allInkStrengths.length * 0.35));
  const topPixels = allInkStrengths.slice(0, topN);

  const rs = topPixels.map(({ p }) => normR[p]);
  const gs = topPixels.map(({ p }) => normG[p]);
  const bs = topPixels.map(({ p }) => normB[p]);

  const medR = percentile(rs, 0.5);
  const medG = percentile(gs, 0.5);
  const medB = percentile(bs, 0.5);
  const hue = rgbToHue(medR, medG, medB);

  let color: CardColor;
  // Green has green channel clearly above red & blue
  if (medG > medR * 1.05 && medG > medB * 1.02) {
    color = 'green';
  } else {
    // Red has high normalized R (>= 0.62) and clear R-B difference (>= 0.20), even on thin/low-res outlines.
    // Purple is darker in R (<= 0.54) and has smaller or negative R-B difference (<= 0.17), even under warm lighting.
    const rMinusB = medR - medB;
    if (medR >= 0.62 && rMinusB >= 0.20) {
      color = 'red';
    } else {
      color = 'purple';
    }
  }

  // 6. Shading classification (analyze eroded interior of each symbol's filledMask)
  let totalInteriorPx = 0;
  let totalInteriorInkPx = 0;
  let totalInteriorDarkness = 0;
  let totalStripeDiff = 0;
  let totalStripeSamples = 0;

  for (const b of validBlobs) {
    const erodeR = Math.max(3, Math.round(Math.min(b.w, b.h) * 0.16));
    // Compute distance-from-outside via simple separable check inside filledMask
    for (let sy = erodeR; sy < b.h - erodeR; sy++) {
      for (let sx = erodeR; sx < b.w - erodeR; sx++) {
        if (!b.filledMask[sy * b.w + sx]) continue;
        // Check 4 cardinal directions at distance erodeR (fast interior approximation)
        if (
          !b.filledMask[(sy - erodeR) * b.w + sx] ||
          !b.filledMask[(sy + erodeR) * b.w + sx] ||
          !b.filledMask[sy * b.w + (sx - erodeR)] ||
          !b.filledMask[sy * b.w + (sx + erodeR)]
        ) {
          continue;
        }
        const gx = b.minX + sx;
        const gy = b.minY + sy;
        const p = gy * w + gx;
        totalInteriorPx++;
        const s = inkStrength[p];
        totalInteriorDarkness += s;
        if (s > 0.16) totalInteriorInkPx++;
        if (sx + 1 < b.w - erodeR && b.filledMask[sy * b.w + sx + 1]) {
          totalStripeDiff += Math.abs(inkStrength[p + 1] - s);
          totalStripeSamples++;
        }
      }
    }
  }

  const interiorInkRatio = totalInteriorPx > 0 ? totalInteriorInkPx / totalInteriorPx : 0;
  const meanInteriorDarkness = totalInteriorPx > 0 ? totalInteriorDarkness / totalInteriorPx : 0;
  const stripeEnergy = totalStripeSamples > 0 ? totalStripeDiff / totalStripeSamples : 0;

  let shading: CardShading;
  if (interiorInkRatio >= 0.76 && meanInteriorDarkness >= 0.34) {
    shading = 'solid';
  } else if (interiorInkRatio <= 0.16 && meanInteriorDarkness <= 0.11 && stripeEnergy < 0.032) {
    shading = 'empty';
  } else {
    shading = 'striped';
  }

  // 7. Shape classification (average geometric descriptors across validBlobs)
  let sumExtent = 0;
  let sumSolidity = 0;
  let sumWaveAsym = 0;
  let sumTipWidthRatio = 0;

  for (const b of validBlobs) {
    const extent = b.filledArea / (b.w * b.h);
    sumExtent += extent;

    // Collect full boundary points (both horizontal row extremes AND vertical column extremes)
    // so top/bottom concavities of horizontal squiggles are captured accurately!
    const boundary: Point[] = [];
    for (let sy = 0; sy < b.h; sy++) {
      let left = -1, right = -1;
      for (let sx = 0; sx < b.w; sx++) {
        if (b.filledMask[sy * b.w + sx]) {
          if (left === -1) left = sx;
          right = sx;
        }
      }
      if (left !== -1) {
        boundary.push({ x: left, y: sy });
        if (right !== left) boundary.push({ x: right, y: sy });
      }
    }
    for (let sx = 0; sx < b.w; sx++) {
      let top = -1, bottom = -1;
      for (let sy = 0; sy < b.h; sy++) {
        if (b.filledMask[sy * b.w + sx]) {
          if (top === -1) top = sy;
          bottom = sy;
        }
      }
      if (top !== -1) {
        boundary.push({ x: sx, y: top });
        if (bottom !== top) boundary.push({ x: sx, y: bottom });
      }
    }
    const hull = convexHull(boundary);
    const hullArea = Math.max(1, polygonArea(hull));
    const solidity = Math.min(1, b.filledArea / hullArea);
    sumSolidity += solidity;

    // Wave asymmetry: vertical centroid in left vs right half (normalized by height)
    let leftYSum = 0, leftCnt = 0;
    let rightYSum = 0, rightCnt = 0;
    const midX = b.w / 2;
    for (let sy = 0; sy < b.h; sy++) {
      for (let sx = 0; sx < b.w; sx++) {
        if (!b.filledMask[sy * b.w + sx]) continue;
        if (sx < midX) {
          leftYSum += sy;
          leftCnt++;
        } else {
          rightYSum += sy;
          rightCnt++;
        }
      }
    }
    const leftMeanY = leftCnt > 0 ? leftYSum / leftCnt / b.h : 0.5;
    const rightMeanY = rightCnt > 0 ? rightYSum / rightCnt / b.h : 0.5;
    sumWaveAsym += Math.abs(leftMeanY - rightMeanY);

    // Tip width ratio: width near top/bottom (15% and 85% of height) vs middle (50%)
    const rowWidth = (frac: number) => {
      const sy = Math.min(b.h - 1, Math.max(0, Math.round(frac * (b.h - 1))));
      let cnt = 0;
      for (let sx = 0; sx < b.w; sx++) {
        if (b.filledMask[sy * b.w + sx]) cnt++;
      }
      return cnt;
    };
    const midW = Math.max(1, rowWidth(0.5));
    const tipW = (rowWidth(0.15) + rowWidth(0.85)) * 0.5;
    sumTipWidthRatio += tipW / midW;
  }

  const n = validBlobs.length;
  const avgExtent = sumExtent / n;
  const avgSolidity = sumSolidity / n;
  const avgWaveAsym = sumWaveAsym / n;
  const avgTipWidthRatio = sumTipWidthRatio / n;

  let shape: CardShape;
  // With full boundary convex hull:
  // - Diamond: extent ~0.50-0.63, solidity ~0.97-1.0, tipWidthRatio ~0.35-0.58
  // - Oval:    extent ~0.78-0.94, solidity ~0.975-1.0, tipWidthRatio ~0.75-0.93
  // - Squiggle: concavity drops solidity (<0.965) and extent (~0.70-0.87)
  if (avgExtent <= 0.65 && avgSolidity >= 0.94 && avgTipWidthRatio < 0.62) {
    shape = 'diamond';
  } else if (avgSolidity >= 0.975 && avgExtent >= 0.78 && avgTipWidthRatio >= 0.68) {
    shape = 'oval';
  } else if (avgSolidity < 0.972 || avgWaveAsym >= 0.055) {
    shape = 'squiggle';
  } else if (avgExtent >= 0.84) {
    shape = 'oval';
  } else if (avgExtent <= 0.65 && avgTipWidthRatio < 0.62) {
    shape = 'diamond';
  } else {
    shape = 'squiggle';
  }

  // Confidence estimate
  const confidence = Math.min(
    1,
    0.7 + (avgSolidity > 0.75 ? 0.15 : 0) + (totalInteriorPx > 40 ? 0.15 : 0)
  );

  return {
    valid: true,
    color,
    count,
    shading,
    shape,
    confidence,
    debug: {
      bgRgb: [Math.round(bgR), Math.round(bgG), Math.round(bgB)],
      inkRgbNorm: [
        Number(medR.toFixed(3)),
        Number(medG.toFixed(3)),
        Number(medB.toFixed(3)),
      ],
      hue: Math.round(hue),
      symbolCountRaw: blobs.length,
      interiorInkRatio: Number(interiorInkRatio.toFixed(3)),
      meanInteriorDarkness: Number(meanInteriorDarkness.toFixed(3)),
      stripeEnergy: Number(stripeEnergy.toFixed(3)),
      extent: Number(avgExtent.toFixed(3)),
      solidity: Number(avgSolidity.toFixed(3)),
      waveAsym: Number(avgWaveAsym.toFixed(3)),
      tipWidthRatio: Number(avgTipWidthRatio.toFixed(3)),
    },
  };
}
