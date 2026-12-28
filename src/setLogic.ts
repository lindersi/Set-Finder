import type { CardColor, CardCount, CardShading, CardShape, DetectedCard, FoundSet } from './types.ts';

export const SET_HIGHLIGHT_COLORS = [
  '#00E5FF', // Cyan
  '#FF2E93', // Magenta
  '#FFD600', // Gold
  '#76FF03', // Lime
  '#FF6D00', // Orange
  '#D500F9', // Violet
  '#1DE9B6', // Teal
  '#FF5252', // Coral
];

function allSameOrAllDiff<T>(a: T, b: T, c: T): boolean {
  return (a === b && b === c) || (a !== b && b !== c && a !== c);
}

export function isValidSet(a: DetectedCard, b: DetectedCard, c: DetectedCard): boolean {
  return (
    allSameOrAllDiff(a.color, b.color, c.color) &&
    allSameOrAllDiff(a.count, b.count, c.count) &&
    allSameOrAllDiff(a.shading, b.shading, c.shading) &&
    allSameOrAllDiff(a.shape, b.shape, c.shape)
  );
}

export function findSets(cards: DetectedCard[]): FoundSet[] {
  const sets: FoundSet[] = [];
  let setId = 1;
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      for (let k = j + 1; k < cards.length; k++) {
        if (isValidSet(cards[i], cards[j], cards[k])) {
          sets.push({
            id: setId,
            cardIds: [cards[i].id, cards[j].id, cards[k].id],
            color: SET_HIGHLIGHT_COLORS[(setId - 1) % SET_HIGHLIGHT_COLORS.length],
          });
          setId++;
        }
      }
    }
  }
  return sets;
}

export const COLOR_LABELS_DE: Record<CardColor, string> = {
  red: 'Rot',
  green: 'Grün',
  purple: 'Violett',
};

export const SHADING_LABELS_DE: Record<CardShading, string> = {
  solid: 'Voll',
  striped: 'Schraffiert',
  empty: 'Leer',
};

export const SHAPE_LABELS_DE: Record<CardShape, string> = {
  oval: 'Oval',
  diamond: 'Raute',
  squiggle: 'Nüssli',
};

export function cardShortCode(card: Pick<DetectedCard, 'color' | 'count' | 'shading' | 'shape'>): string {
  const c = card.color === 'red' ? 'r' : card.color === 'green' ? 'g' : 'v';
  const s = card.shading === 'solid' ? 'v' : card.shading === 'striped' ? 's' : 'l';
  const f = card.shape === 'oval' ? 'o' : card.shape === 'diamond' ? 'r' : 'n';
  return `${c}${card.count}${s}${f}`;
}

export function formatCardLabel(card: Pick<DetectedCard, 'color' | 'count' | 'shading' | 'shape'>): string {
  return `${card.count}× ${COLOR_LABELS_DE[card.color]} ${SHADING_LABELS_DE[card.shading]} ${SHAPE_LABELS_DE[card.shape]}`;
}

export const ALL_COLORS: CardColor[] = ['red', 'green', 'purple'];
export const ALL_COUNTS: CardCount[] = [1, 2, 3];
export const ALL_SHADINGS: CardShading[] = ['solid', 'striped', 'empty'];
export const ALL_SHAPES: CardShape[] = ['oval', 'diamond', 'squiggle'];
