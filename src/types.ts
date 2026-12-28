export type CardColor = 'red' | 'green' | 'purple';
export type CardCount = 1 | 2 | 3;
export type CardShading = 'solid' | 'striped' | 'empty';
export type CardShape = 'oval' | 'diamond' | 'squiggle';

export interface Point {
  x: number;
  y: number;
}

export interface DetectedCard {
  id: number;
  /** 4 corners in original image coordinates, ordered clockwise starting top-left */
  quad: [Point, Point, Point, Point];
  center: Point;
  color: CardColor;
  count: CardCount;
  shading: CardShading;
  shape: CardShape;
  confidence: number;
  manualOverride?: boolean;
}

export interface FoundSet {
  id: number;
  cardIds: [number, number, number];
  color: string;
}

export interface AnalysisResult {
  width: number;
  height: number;
  cards: DetectedCard[];
  sets: FoundSet[];
  elapsedMs: number;
}
