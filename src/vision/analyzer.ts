import type { AnalysisResult, DetectedCard } from '../types.ts';
import { findSets } from '../setLogic.ts';
import { detectCardCandidates, type CardCandidate } from './cardDetector.ts';
import { warpCardQuad } from './geometry.ts';
import { classifyWarpedCard, type CardClassification } from './cardClassifier.ts';

export interface DetailedCardResult {
  card: DetectedCard;
  classification: CardClassification;
}

export interface DetailedAnalysisResult extends AnalysisResult {
  details: DetailedCardResult[];
}

const CARD_WARP_W = 120;
const CARD_WARP_H = 180;

function classifyCandidate(
  cand: CardCandidate,
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): CardClassification | null {
  const warped = warpCardQuad(rgba, width, height, cand.quad, CARD_WARP_W, CARD_WARP_H);
  let cls = classifyWarpedCard(warped, CARD_WARP_W, CARD_WARP_H);

  // If perspective foreshortening made the card appear wider than tall, try 90-degree rotated quad
  if (!cls.valid) {
    const rotQuad: [typeof cand.quad[0], typeof cand.quad[1], typeof cand.quad[2], typeof cand.quad[3]] = [
      cand.quad[1],
      cand.quad[2],
      cand.quad[3],
      cand.quad[0],
    ];
    const warpedRot = warpCardQuad(rgba, width, height, rotQuad, CARD_WARP_W, CARD_WARP_H);
    const clsRot = classifyWarpedCard(warpedRot, CARD_WARP_W, CARD_WARP_H);
    if (clsRot.valid) {
      cls = clsRot;
    }
  }

  return cls.valid ? cls : null;
}

function resolveCandidate(
  cand: CardCandidate,
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): { cand: CardCandidate; cls: CardClassification }[] {
  if (cand.splitChildren && cand.splitChildren.length >= 2) {
    const childResults: { cand: CardCandidate; cls: CardClassification }[] = [];
    for (const child of cand.splitChildren) {
      childResults.push(...resolveCandidate(child, rgba, width, height));
    }
    if (childResults.length >= 2) {
      return childResults;
    }
  }
  const cls = classifyCandidate(cand, rgba, width, height);
  return cls ? [{ cand, cls }] : [];
}

/**
 * Full end-to-end Set card detection, classification, and Set solving on an RGBA image buffer.
 */
export function analyzeImageRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  maxDetectDim = 900
): DetailedAnalysisResult {
  const t0 = performance.now();
  const candidates = detectCardCandidates(rgba, width, height, maxDetectDim);

  const cards: DetectedCard[] = [];
  const details: DetailedCardResult[] = [];
  let nextId = 1;

  for (const cand of candidates) {
    const resolved = resolveCandidate(cand, rgba, width, height);
    for (const { cand: rCand, cls } of resolved) {
      const card: DetectedCard = {
        id: nextId++,
        quad: rCand.quad,
        center: rCand.center,
        color: cls.color,
        count: cls.count,
        shading: cls.shading,
        shape: cls.shape,
        confidence: cls.confidence,
      };
      cards.push(card);
      details.push({ card, classification: cls });
    }
  }

  // Sort cards cleanly top-to-bottom, left-to-right (for consistent IDs)
  const sortedIndices = cards
    .map((c, idx) => ({ c, idx }))
    .sort((a, b) => {
      const rowDiff = a.c.center.y - b.c.center.y;
      if (Math.abs(rowDiff) > height * 0.08) return rowDiff;
      return a.c.center.x - b.c.center.x;
    });

  const orderedCards: DetectedCard[] = [];
  const orderedDetails: DetailedCardResult[] = [];
  sortedIndices.forEach(({ idx }, newPos) => {
    const card = { ...cards[idx], id: newPos + 1 };
    orderedCards.push(card);
    orderedDetails.push({ card, classification: details[idx].classification });
  });

  const sets = findSets(orderedCards);
  const elapsedMs = Math.round(performance.now() - t0);

  return {
    width,
    height,
    cards: orderedCards,
    sets,
    elapsedMs,
    details: orderedDetails,
  };
}
