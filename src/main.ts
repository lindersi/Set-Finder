import './styles.css';
import type { AnalysisResult, CardColor, CardCount, CardShading, CardShape, DetectedCard } from './types.ts';
import {
  ALL_COLORS,
  ALL_COUNTS,
  ALL_SHADINGS,
  ALL_SHAPES,
  COLOR_LABELS_DE,
  SHADING_LABELS_DE,
  SHAPE_LABELS_DE,
  findSets,
} from './setLogic.ts';
import { analyzeImageRgba } from './vision/analyzer.ts';
import { findCardAtScreenPoint, renderOverlay, type RenderRect } from './overlay.ts';

type AppMode = 'idle' | 'live' | 'snapshot';

interface SampleItem {
  name: string;
  file: string;
}

const SAMPLES: SampleItem[] = [
  { name: 'Holztisch (9 Karten)', file: './samples/Set-6_holztisch-gerade.jpg' },
  { name: 'Tischdecke, 12 Karten', file: './samples/Set-9_tischdecke-12.jpg' },
  { name: 'Tischdecke, eng 1 (9)', file: './samples/Set-7_tischdecke-eng-1.jpg' },
  { name: 'Tischdecke, eng 2 (9)', file: './samples/Set-8_tischdecke-eng-2.jpg' },
  { name: 'Dunkel, gerade (12)', file: './samples/Set-2_dunkel-lose-gerade.jpg' },
  { name: 'Schräg / Perspektive', file: './samples/Set-4_dunkel-lose-schief.jpg' },
  { name: 'Ungeordnet (12)', file: './samples/Set-5_dunkel-ungeordnet.jpg' },
  { name: 'Weisser Tisch, eng', file: './samples/Set-1_weiss-eng-gerade.jpg' },
  { name: 'Dunkel, Variante 2', file: './samples/Set-3_dunkel-lose-gerade.jpg' },
];

// DOM elements
const videoEl = document.getElementById('camera-video') as HTMLVideoElement;
const imageCanvas = document.getElementById('image-canvas') as HTMLCanvasElement;
const overlayCanvas = document.getElementById('overlay-canvas') as HTMLCanvasElement;
const emptyState = document.getElementById('empty-state') as HTMLDivElement;
const cameraErrorEl = document.getElementById('camera-error') as HTMLParagraphElement;
const statusPill = document.getElementById('status-pill') as HTMLDivElement;
const busyBadge = document.getElementById('busy-badge') as HTMLDivElement;
const setPillsEl = document.getElementById('set-pills') as HTMLDivElement;
const hintBarEl = document.getElementById('hint-bar') as HTMLDivElement;
const btnLabels = document.getElementById('btn-labels') as HTMLButtonElement;
const btnSamples = document.getElementById('btn-samples') as HTMLButtonElement;
const btnStartCamera = document.getElementById('btn-start-camera') as HTMLButtonElement;
const btnEmptyUpload = document.getElementById('btn-empty-upload') as HTMLButtonElement;
const btnEmptySample = document.getElementById('btn-empty-sample') as HTMLButtonElement;
const btnShutter = document.getElementById('btn-shutter') as HTMLButtonElement;
const btnLiveToggle = document.getElementById('btn-live-toggle') as HTMLButtonElement;
const fileInput = document.getElementById('file-input') as HTMLInputElement;
const samplesModal = document.getElementById('samples-modal') as HTMLDivElement;
const samplesList = document.getElementById('samples-list') as HTMLDivElement;
const btnCloseSamples = document.getElementById('btn-close-samples') as HTMLButtonElement;
const cardModal = document.getElementById('card-modal') as HTMLDivElement;
const cardModalTitle = document.getElementById('card-modal-title') as HTMLHeadingElement;
const cardEditorBody = document.getElementById('card-editor-body') as HTMLDivElement;
const btnCloseCard = document.getElementById('btn-close-card') as HTMLButtonElement;

// Offscreen canvas for extracting video/image pixels
const workCanvas = document.createElement('canvas');
const workCtx = workCanvas.getContext('2d', { willReadFrequently: true })!;

// App state
let mode: AppMode = 'idle';
let stream: MediaStream | null = null;
let liveScanEnabled = true;
let liveTimer: number | null = null;
let isAnalyzing = false;
let currentResult: AnalysisResult | null = null;
let selectedSetId: number | null = null;
let showLabels = false;
let lastRenderRect: RenderRect = { offsetX: 0, offsetY: 0, drawW: 0, drawH: 0, scaleX: 1, scaleY: 1 };
let editingCardId: number | null = null;

function redrawOverlay() {
  lastRenderRect = renderOverlay(overlayCanvas, currentResult, {
    selectedSetId,
    showLabels,
  });
}

function updateUI() {
  btnLabels.classList.toggle('active', showLabels);
  btnLiveToggle.classList.toggle('active', mode === 'live' && liveScanEnabled);
  btnShutter.classList.toggle('is-snapshot', mode === 'snapshot');

  emptyState.classList.toggle('hidden', mode !== 'idle');
  videoEl.classList.toggle('hidden', mode !== 'live');
  imageCanvas.classList.toggle('hidden', mode !== 'snapshot');
  hintBarEl.classList.toggle('hidden', mode !== 'snapshot' || !currentResult || currentResult.cards.length === 0);

  if (!currentResult) {
    statusPill.textContent = mode === 'live' ? 'Suche Karten…' : 'Bereit';
    setPillsEl.classList.add('hidden');
  } else {
    const c = currentResult.cards.length;
    const s = currentResult.sets.length;
    statusPill.textContent = `${c} ${c === 1 ? 'Karte' : 'Karten'} · ${s} ${s === 1 ? 'Set' : 'Sets'}`;
    renderSetPills();
  }

  redrawOverlay();
}

function renderSetPills() {
  if (!currentResult || currentResult.sets.length === 0) {
    setPillsEl.classList.add('hidden');
    setPillsEl.innerHTML = '';
    return;
  }

  setPillsEl.classList.remove('hidden');
  setPillsEl.innerHTML = '';

  const allBtn = document.createElement('button');
  allBtn.className = `set-pill ${selectedSetId === null ? 'active' : ''}`;
  allBtn.textContent = `Alle (${currentResult.sets.length})`;
  allBtn.onclick = () => {
    selectedSetId = null;
    updateUI();
  };
  setPillsEl.appendChild(allBtn);

  for (const s of currentResult.sets) {
    const btn = document.createElement('button');
    btn.className = `set-pill ${selectedSetId === s.id ? 'active' : ''}`;
    btn.style.borderColor = selectedSetId === s.id ? s.color : '';
    const dot = document.createElement('span');
    dot.className = 'pill-swatch';
    dot.style.background = s.color;
    btn.appendChild(dot);
    btn.appendChild(document.createTextNode(`Set ${s.id}`));
    btn.onclick = () => {
      selectedSetId = selectedSetId === s.id ? null : s.id;
      updateUI();
    };
    setPillsEl.appendChild(btn);
  }
}

function stopLiveLoop() {
  if (liveTimer !== null) {
    window.clearInterval(liveTimer);
    liveTimer = null;
  }
}

function startLiveLoop() {
  stopLiveLoop();
  if (mode !== 'live' || !liveScanEnabled) return;
  liveTimer = window.setInterval(() => {
    if (mode !== 'live' || !liveScanEnabled || isAnalyzing) return;
    if (videoEl.readyState < 2 || videoEl.videoWidth === 0) return;
    analyzeVideoFrame(false);
  }, 480);
}

function analyzeVideoFrame(freezeAsSnapshot: boolean) {
  if (videoEl.videoWidth === 0 || videoEl.videoHeight === 0) return;
  isAnalyzing = true;

  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  const maxDim = freezeAsSnapshot ? 1280 : 720;
  const scale = Math.min(1, maxDim / Math.max(vw, vh));
  const w = Math.round(vw * scale);
  const h = Math.round(vh * scale);

  workCanvas.width = w;
  workCanvas.height = h;
  workCtx.drawImage(videoEl, 0, 0, w, h);

  if (freezeAsSnapshot) {
    imageCanvas.width = w;
    imageCanvas.height = h;
    const ictx = imageCanvas.getContext('2d')!;
    ictx.drawImage(workCanvas, 0, 0);
    mode = 'snapshot';
    stopLiveLoop();
  }

  const imgData = workCtx.getImageData(0, 0, w, h);
  const res = analyzeImageRgba(imgData.data, w, h, freezeAsSnapshot ? 900 : 720);
  currentResult = res;
  if (selectedSetId !== null && !res.sets.some((s) => s.id === selectedSetId)) {
    selectedSetId = null;
  }
  isAnalyzing = false;
  updateUI();
}

async function startCamera() {
  cameraErrorEl.classList.add('hidden');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    cameraErrorEl.textContent =
      'Kamera-Stream im Browser nicht verfügbar (benötigt HTTPS oder localhost). Du kannst trotzdem Fotos aufnehmen/hochladen oder Testfotos laden.';
    cameraErrorEl.classList.remove('hidden');
    return;
  }
  try {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
    }
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });
    videoEl.srcObject = stream;
    await videoEl.play();
    mode = 'live';
    currentResult = null;
    selectedSetId = null;
    updateUI();
    startLiveLoop();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    cameraErrorEl.textContent = `Kamera konnte nicht gestartet werden (${msg}). Nutze "Foto wählen / aufnehmen" oder die Testfotos.`;
    cameraErrorEl.classList.remove('hidden');
  }
}

async function analyzeImageSource(img: HTMLImageElement | ImageBitmap) {
  stopLiveLoop();
  mode = 'snapshot';
  busyBadge.classList.remove('hidden');
  selectedSetId = null;

  const srcW = 'naturalWidth' in img ? img.naturalWidth : img.width;
  const srcH = 'naturalHeight' in img ? img.naturalHeight : img.height;
  const maxDim = 1400;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.round(srcW * scale);
  const h = Math.round(srcH * scale);

  imageCanvas.width = w;
  imageCanvas.height = h;
  const ictx = imageCanvas.getContext('2d')!;
  ictx.drawImage(img, 0, 0, w, h);
  updateUI();

  // Yield a frame so the image & busy badge paint before CV runs
  await new Promise((r) => requestAnimationFrame(r));

  workCanvas.width = w;
  workCanvas.height = h;
  workCtx.drawImage(img, 0, 0, w, h);
  const imgData = workCtx.getImageData(0, 0, w, h);

  currentResult = analyzeImageRgba(imgData.data, w, h, 900);
  busyBadge.classList.add('hidden');
  updateUI();
}

function loadSample(file: string) {
  samplesModal.classList.add('hidden');
  const img = new Image();
  img.onload = () => {
    void analyzeImageSource(img);
  };
  img.onerror = () => {
    statusPill.textContent = 'Fehler beim Laden';
  };
  img.src = file;
}

// Card editor modal
function openCardEditor(card: DetectedCard) {
  editingCardId = card.id;
  cardModalTitle.textContent = `Karte #${card.id} anpassen`;
  cardEditorBody.innerHTML = '';

  const addGroup = <T extends string | number>(
    label: string,
    options: T[],
    current: T,
    display: (v: T) => string,
    onSelect: (v: T) => void
  ) => {
    const group = document.createElement('div');
    group.className = 'editor-group';
    const lbl = document.createElement('label');
    lbl.textContent = label;
    group.appendChild(lbl);

    const row = document.createElement('div');
    row.className = 'editor-options';
    for (const opt of options) {
      const btn = document.createElement('button');
      btn.className = `editor-opt ${opt === current ? 'selected' : ''}`;
      btn.textContent = display(opt);
      btn.onclick = () => {
        onSelect(opt);
        if (currentResult) {
          currentResult.sets = findSets(currentResult.cards);
          selectedSetId = null;
          const updated = currentResult.cards.find((c) => c.id === editingCardId);
          if (updated) openCardEditor(updated);
          updateUI();
        }
      };
      row.appendChild(btn);
    }
    group.appendChild(row);
    cardEditorBody.appendChild(group);
  };

  addGroup<CardColor>('Farbe', ALL_COLORS, card.color, (v) => COLOR_LABELS_DE[v], (v) => {
    card.color = v;
    card.manualOverride = true;
  });
  addGroup<CardCount>('Anzahl', ALL_COUNTS, card.count, (v) => `${v}×`, (v) => {
    card.count = v;
    card.manualOverride = true;
  });
  addGroup<CardShading>('Füllung', ALL_SHADINGS, card.shading, (v) => SHADING_LABELS_DE[v], (v) => {
    card.shading = v;
    card.manualOverride = true;
  });
  addGroup<CardShape>('Form', ALL_SHAPES, card.shape, (v) => SHAPE_LABELS_DE[v], (v) => {
    card.shape = v;
    card.manualOverride = true;
  });

  const delBtn = document.createElement('button');
  delBtn.className = 'editor-delete';
  delBtn.textContent = 'Karte entfernen (Fehl-Erkennung)';
  delBtn.onclick = () => {
    if (!currentResult) return;
    currentResult.cards = currentResult.cards.filter((c) => c.id !== card.id);
    currentResult.sets = findSets(currentResult.cards);
    selectedSetId = null;
    cardModal.classList.add('hidden');
    updateUI();
  };
  cardEditorBody.appendChild(delBtn);

  cardModal.classList.remove('hidden');
}

// Populate sample picker
for (const s of SAMPLES) {
  const tile = document.createElement('button');
  tile.className = 'sample-tile';
  const thumb = document.createElement('img');
  thumb.src = s.file;
  thumb.alt = s.name;
  thumb.loading = 'lazy';
  const caption = document.createElement('span');
  caption.textContent = s.name;
  tile.appendChild(thumb);
  tile.appendChild(caption);
  tile.onclick = () => loadSample(s.file);
  samplesList.appendChild(tile);
}

// Event listeners
btnStartCamera.onclick = () => void startCamera();
btnEmptyUpload.onclick = () => fileInput.click();
btnEmptySample.onclick = () => loadSample(SAMPLES[0].file);

btnLabels.onclick = () => {
  showLabels = !showLabels;
  updateUI();
};

btnSamples.onclick = () => samplesModal.classList.remove('hidden');
btnCloseSamples.onclick = () => samplesModal.classList.add('hidden');
samplesModal.querySelector('.modal-backdrop')?.addEventListener('click', () => {
  samplesModal.classList.add('hidden');
});

btnCloseCard.onclick = () => cardModal.classList.add('hidden');
cardModal.querySelector('.modal-backdrop')?.addEventListener('click', () => {
  cardModal.classList.add('hidden');
});

btnShutter.onclick = () => {
  if (mode === 'live') {
    analyzeVideoFrame(true);
  } else if (stream) {
    mode = 'live';
    currentResult = null;
    selectedSetId = null;
    updateUI();
    startLiveLoop();
  } else {
    void startCamera();
  }
};

btnLiveToggle.onclick = () => {
  if (mode !== 'live') {
    liveScanEnabled = true;
    if (stream) {
      mode = 'live';
      currentResult = null;
      selectedSetId = null;
      updateUI();
      startLiveLoop();
    } else {
      void startCamera();
    }
    return;
  }
  liveScanEnabled = !liveScanEnabled;
  if (liveScanEnabled) {
    startLiveLoop();
  } else {
    stopLiveLoop();
  }
  updateUI();
};

fileInput.onchange = () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(url);
    void analyzeImageSource(img);
  };
  img.src = url;
  fileInput.value = '';
};

// Tap on card in snapshot mode to edit
overlayCanvas.addEventListener('click', (ev) => {
  if (mode !== 'snapshot' || !currentResult) return;
  const rect = overlayCanvas.getBoundingClientRect();
  const x = ev.clientX - rect.left;
  const y = ev.clientY - rect.top;
  const hit = findCardAtScreenPoint(currentResult, lastRenderRect, x, y);
  if (hit) {
    openCardEditor(hit);
  }
});

window.addEventListener('resize', () => redrawOverlay());
videoEl.addEventListener('loadedmetadata', () => redrawOverlay());

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

updateUI();
