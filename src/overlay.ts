import type { AnalysisResult, DetectedCard, Point } from './types.ts';
import { formatCardLabel } from './setLogic.ts';

export interface RenderRect {
  offsetX: number;
  offsetY: number;
  drawW: number;
  drawH: number;
  scaleX: number;
  scaleY: number;
}

/**
 * Computes the object-fit: contain rectangle of an image/video of size (srcW, srcH)
 * inside a canvas of CSS size (viewW, viewH).
 */
export function computeContainRect(
  srcW: number,
  srcH: number,
  viewW: number,
  viewH: number
): RenderRect {
  if (srcW <= 0 || srcH <= 0 || viewW <= 0 || viewH <= 0) {
    return { offsetX: 0, offsetY: 0, drawW: 0, drawH: 0, scaleX: 1, scaleY: 1 };
  }
  const srcRatio = srcW / srcH;
  const viewRatio = viewW / viewH;
  let drawW: number, drawH: number;
  if (srcRatio > viewRatio) {
    drawW = viewW;
    drawH = viewW / srcRatio;
  } else {
    drawH = viewH;
    drawW = viewH * srcRatio;
  }
  const offsetX = (viewW - drawW) * 0.5;
  const offsetY = (viewH - drawH) * 0.5;
  return {
    offsetX,
    offsetY,
    drawW,
    drawH,
    scaleX: drawW / srcW,
    scaleY: drawH / srcH,
  };
}

function insetQuad(quad: [Point, Point, Point, Point], factor: number): [Point, Point, Point, Point] {
  const cx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) * 0.25;
  const cy = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) * 0.25;
  return [
    { x: cx + (quad[0].x - cx) * factor, y: cy + (quad[0].y - cy) * factor },
    { x: cx + (quad[1].x - cx) * factor, y: cy + (quad[1].y - cy) * factor },
    { x: cx + (quad[2].x - cx) * factor, y: cy + (quad[2].y - cy) * factor },
    { x: cx + (quad[3].x - cx) * factor, y: cy + (quad[3].y - cy) * factor },
  ];
}

function drawQuadPath(ctx: CanvasRenderingContext2D, quad: [Point, Point, Point, Point]) {
  ctx.beginPath();
  ctx.moveTo(quad[0].x, quad[0].y);
  ctx.lineTo(quad[1].x, quad[1].y);
  ctx.lineTo(quad[2].x, quad[2].y);
  ctx.lineTo(quad[3].x, quad[3].y);
  ctx.closePath();
}

export interface OverlayOptions {
  selectedSetId: number | null; // null = show all sets
  showLabels: boolean;
}

/**
 * Draws detected cards and colored Set outlines onto the overlay canvas.
 */
export function renderOverlay(
  canvas: HTMLCanvasElement,
  result: AnalysisResult | null,
  options: OverlayOptions
): RenderRect {
  const dpr = window.devicePixelRatio || 1;
  const viewW = canvas.clientWidth;
  const viewH = canvas.clientHeight;
  if (canvas.width !== Math.round(viewW * dpr) || canvas.height !== Math.round(viewH * dpr)) {
    canvas.width = Math.round(viewW * dpr);
    canvas.height = Math.round(viewH * dpr);
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return { offsetX: 0, offsetY: 0, drawW: 0, drawH: 0, scaleX: 1, scaleY: 1 };

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, viewW, viewH);

  if (!result || result.width <= 0 || result.height <= 0) {
    ctx.restore();
    return { offsetX: 0, offsetY: 0, drawW: 0, drawH: 0, scaleX: 1, scaleY: 1 };
  }

  const rect = computeContainRect(result.width, result.height, viewW, viewH);
  const toScreen = (p: Point): Point => ({
    x: rect.offsetX + p.x * rect.scaleX,
    y: rect.offsetY + p.y * rect.scaleY,
  });

  // Map cardId -> active sets containing this card
  const activeSets =
    options.selectedSetId === null
      ? result.sets
      : result.sets.filter((s) => s.id === options.selectedSetId);

  const setsByCard = new Map<number, typeof activeSets>();
  for (const s of activeSets) {
    for (const cid of s.cardIds) {
      const list = setsByCard.get(cid) ?? [];
      list.push(s);
      setsByCard.set(cid, list);
    }
  }

  // 1. Subtle neutral outline for every detected card not in an active set
  for (const card of result.cards) {
    const screenQuad = card.quad.map(toScreen) as [Point, Point, Point, Point];
    const cardSets = setsByCard.get(card.id) ?? [];

    if (cardSets.length === 0) {
      drawQuadPath(ctx, screenQuad);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 5]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  // 2. Vivid colored borders for cards in active sets (concentric rings if card belongs to multiple sets!)
  for (const card of result.cards) {
    const cardSets = setsByCard.get(card.id);
    if (!cardSets || cardSets.length === 0) continue;

    const screenQuad = card.quad.map(toScreen) as [Point, Point, Point, Point];

    // Subtle translucent fill tint from first set
    drawQuadPath(ctx, screenQuad);
    ctx.fillStyle = `${cardSets[0].color}1a`;
    ctx.fill();

    // Draw concentric borders for each set containing this card
    cardSets.forEach((s, idx) => {
      const factor = 1.03 - idx * 0.085;
      const ringQuad = insetQuad(screenQuad, factor);

      // Dark halo for contrast on white cards
      drawQuadPath(ctx, ringQuad);
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
      ctx.lineWidth = 7;
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Colored set outline
      drawQuadPath(ctx, ringQuad);
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 4;
      ctx.lineJoin = 'round';
      ctx.stroke();
    });

    // Small numbered set badges along top-left edge of card (compact so 3+ badges fit cleanly)
    const badgeStart = screenQuad[0];
    const badgeEnd = screenQuad[1];
    const edgeDx = badgeEnd.x - badgeStart.x;
    const edgeDy = badgeEnd.y - badgeStart.y;
    const edgeLen = Math.max(1, Math.hypot(edgeDx, edgeDy));
    const ux = edgeDx / edgeLen;
    const uy = edgeDy / edgeLen;
    const step = Math.min(18, (edgeLen - 16) / Math.max(1, cardSets.length));

    cardSets.forEach((s, idx) => {
      const distAlong = 11 + idx * step;
      const bx = badgeStart.x + ux * distAlong - uy * 11;
      const by = badgeStart.y + uy * distAlong + ux * 11;
      ctx.beginPath();
      ctx.arc(bx, by, 8, 0, Math.PI * 2);
      ctx.fillStyle = s.color;
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#0a0c10';
      ctx.stroke();

      ctx.fillStyle = '#071018';
      ctx.font = 'bold 10px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(s.id), bx, by + 0.5);
    });
  }

  // 3. Optional compact 2-line card labels (never overflow narrow mobile cards)
  if (options.showLabels) {
    ctx.font = '600 9.5px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (const card of result.cards) {
      const c = toScreen(card.center);
      const parts = formatCardLabel(card).split(' ');
      // Line 1: "2× Rot", Line 2: "Schr. Nüssli" / "Voll Oval" / "Leer Raute"
      const line1 = `${parts[0]} ${parts[1]}`;
      const shadingShort = parts[2] === 'Schraffiert' ? 'Schr.' : parts[2];
      const line2 = `${shadingShort} ${parts[3]}`;

      const tw = Math.max(ctx.measureText(line1).width, ctx.measureText(line2).width) + 10;
      const th = 27;

      ctx.fillStyle = 'rgba(10, 12, 18, 0.86)';
      ctx.beginPath();
      ctx.roundRect(c.x - tw / 2, c.y - th / 2, tw, th, 6);
      ctx.fill();
      ctx.strokeStyle = card.manualOverride ? '#ffd600' : 'rgba(255,255,255,0.24)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#fff';
      ctx.fillText(line1, c.x, c.y - 5.5);
      ctx.fillStyle = '#cbd5e1';
      ctx.fillText(line2, c.x, c.y + 6.5);
    }
  }

  ctx.restore();
  return rect;
}

/** Point-in-polygon hit test (ray casting) in original image coordinates */
export function findCardAtScreenPoint(
  result: AnalysisResult | null,
  rect: RenderRect,
  screenX: number,
  screenY: number
): DetectedCard | null {
  if (!result || rect.drawW <= 0 || rect.drawH <= 0) return null;
  const imgX = (screenX - rect.offsetX) / rect.scaleX;
  const imgY = (screenY - rect.offsetY) / rect.scaleY;

  for (const card of result.cards) {
    const q = card.quad;
    let inside = false;
    for (let i = 0, j = 3; i < 4; j = i++) {
      const xi = q[i].x, yi = q[i].y;
      const xj = q[j].x, yj = q[j].y;
      const intersect =
        yi > imgY !== yj > imgY && imgX < ((xj - xi) * (imgY - yi)) / (yj - yi + 1e-9) + xi;
      if (intersect) inside = !inside;
    }
    if (inside) return card;
  }
  return null;
}
