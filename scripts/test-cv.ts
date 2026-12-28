import fs from 'node:fs';
import path from 'node:path';
import jpeg from 'jpeg-js';
import { analyzeImageRgba } from '../src/vision/analyzer.ts';
import { cardShortCode } from '../src/setLogic.ts';

const SET_1_TO_5_EXPECTED = [
  'v1sn', 'r2vo', 'g1vn',
  'v1lo', 'v1so', 'v1ln',
  'r2sn', 'r3vo', 'g3vn',
  'g2vr', 'v3ln', 'g3vr',
].sort();

const SET_6_EXPECTED = [
  'v2sr', 'v1vn', 'r3lr',
  'v1sr', 'g1lo', 'r3sn',
  'r2sr', 'g2ln', 'r1vo',
].sort();

const SET_7_EXPECTED = [
  'r2lr', 'g3vo', 'g1lo',
  'r3ln', 'g3lo', 'r3vn',
  'v1ln', 'g2vn', 'v3vr',
].sort();

const SET_8_EXPECTED = [
  'r2sn', 'g2lr', 'g3lr',
  'r3lo', 'r1sr', 'v1vo',
  'g1ln', 'r2so', 'v2vn',
].sort();

const SET_9_EXPECTED = [
  'v3vn', 'g2sn', 'r1ln', 'g1sr',
  'v3vo', 'r2sr', 'g1lr', 'v1so',
  'r2vn', 'v2vr', 'g2ln', 'r1sn',
].sort();

const TESTS: { file: string; expectedCards: string[]; expectedSetCount: number }[] = [
  { file: 'Set-1_weiss-eng-gerade.jpg', expectedCards: SET_1_TO_5_EXPECTED, expectedSetCount: 3 },
  { file: 'Set-2_dunkel-lose-gerade.jpg', expectedCards: SET_1_TO_5_EXPECTED, expectedSetCount: 3 },
  { file: 'Set-3_dunkel-lose-gerade.jpg', expectedCards: SET_1_TO_5_EXPECTED, expectedSetCount: 3 },
  { file: 'Set-4_dunkel-lose-schief.jpg', expectedCards: SET_1_TO_5_EXPECTED, expectedSetCount: 3 },
  { file: 'Set-5_dunkel-ungeordnet.jpg', expectedCards: SET_1_TO_5_EXPECTED, expectedSetCount: 3 },
  { file: 'Set-6_holztisch-gerade.jpg', expectedCards: SET_6_EXPECTED, expectedSetCount: 1 },
  { file: 'Set-7_tischdecke-eng-1.jpg', expectedCards: SET_7_EXPECTED, expectedSetCount: 2 },
  { file: 'Set-8_tischdecke-eng-2.jpg', expectedCards: SET_8_EXPECTED, expectedSetCount: 3 },
  { file: 'Set-9_tischdecke-12.jpg', expectedCards: SET_9_EXPECTED, expectedSetCount: 3 },
];

const samplesDir = path.resolve('public/samples');

for (const test of TESTS) {
  const fullPath = path.join(samplesDir, test.file);
  const buf = fs.readFileSync(fullPath);
  const raw = jpeg.decode(buf, { useTArray: true, maxMemoryUsageInMB: 512 });
  const rgba = new Uint8ClampedArray(raw.data.buffer, raw.data.byteOffset, raw.data.byteLength);

  const res = analyzeImageRgba(rgba, raw.width, raw.height, 900);
  const detectedCodes = res.cards.map((c) => cardShortCode(c)).sort();

  // Compare multisets
  const expCopy = test.expectedCards.slice();
  const matched: string[] = [];
  const extra: string[] = [];
  for (const code of detectedCodes) {
    const idx = expCopy.indexOf(code);
    if (idx !== -1) {
      matched.push(code);
      expCopy.splice(idx, 1);
    } else {
      extra.push(code);
    }
  }

  const perfect = expCopy.length === 0 && extra.length === 0 && res.sets.length === test.expectedSetCount;
  console.log(`\n=== ${test.file} (${raw.width}x${raw.height}) [${res.elapsedMs}ms] ===`);
  console.log(
    `Status: ${perfect ? 'PASS' : 'NEEDS TUNING'} | Cards: ${res.cards.length}/${test.expectedCards.length} (matched ${matched.length}) | Sets: ${res.sets.length}/${test.expectedSetCount}`
  );
  if (expCopy.length > 0) console.log(`  Missing: ${expCopy.join(', ')}`);
  if (extra.length > 0) console.log(`  Extra/Wrong: ${extra.join(', ')}`);

  if (!perfect) {
    for (const d of res.details) {
      const code = cardShortCode(d.card);
      const dbg = d.classification.debug;
      console.log(
        `  #${d.card.id} ${code} @(${Math.round(d.card.center.x)},${Math.round(d.card.center.y)}) ` +
          `hue=${dbg.hue} rgbN=[${dbg.inkRgbNorm.join(',')}] ` +
          `intInk=${dbg.interiorInkRatio} dark=${dbg.meanInteriorDarkness} stripe=${dbg.stripeEnergy} ` +
          `ext=${dbg.extent} sol=${dbg.solidity} wave=${dbg.waveAsym} tip=${dbg.tipWidthRatio}`
      );
    }
  }
}
