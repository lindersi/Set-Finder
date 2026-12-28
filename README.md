# Set Finder

**Set Finder** ist eine mobile Web-App (PWA), die ausgelegte Karten des Kartenspiels **Set** direkt per Kamera oder Foto erkennt und alle gültigen Sets farbig markiert – komplett lokal im Browser, ohne Server, ohne Cloud und ohne externe CV-/ML-Bibliotheken.

🔗 **Live-Demo (GitHub Pages):** https://lindersi.github.io/Set-Finder/

---

## Funktionen

- **Live-Kamera & Snapshot-Modus:** Erkennt Karten laufend im Kamerabild oder friert ein hochauflösendes Standbild zur Analyse ein.
- **Foto-Upload & integrierte Testfotos:** Funktioniert auch mit Fotos aus der Galerie oder den mitgelieferten Beispielbildern.
- **Farbige Set-Markierung:** Gefundene Sets werden farbig und nummeriert umrandet. Gehört eine Karte zu mehreren Sets gleichzeitig, werden konzentrische Rahmen gezeichnet. Über die Set-Filter-Pills lassen sich einzelne Sets gezielt hervorheben.
- **Optionale Karten-Labels & manuelle Korrektur:** Einblendbare Kurzlabels pro Karte (z. B. `2× Rot / Schr. Nüssli`) sowie Tippen auf eine Karte im Snapshot-Modus, um Farbe, Anzahl, Füllung oder Form manuell anzupassen oder eine Fehlerkennung zu entfernen.
- **PWA / Offline-fähig:** Installierbar auf dem Smartphone (`manifest.webmanifest` + Service Worker).

---

## Beispielbild

Beispielaufnahme aus den Testdaten (`public/samples/Set-9_tischdecke-12.jpg` – 12 Karten auf gemusterter Tischdecke, 3 gültige Sets werden automatisch erkannt):

<p align="center">
  <img src="public/samples/Set-9_tischdecke-12.jpg" alt="Beispielaufnahme mit 12 ausgelegten Set-Karten auf einer grünen Punkt-Tischdecke" width="340" />
</p>

Weitere Testbilder für verschiedene Unterlagen und Perspektiven (weisser Tisch, dunkler Tisch, schräg, ungeordnet, Holztisch, eng liegende Karten auf Tischdecke) liegen in [`public/samples/`](public/samples/).

---

## Aufbau & Technik

Die App ist eine schlanke **TypeScript + Vite** Anwendung ohne Runtime-Abhängigkeiten. Die gesamte Computer-Vision-Pipeline läuft rein clientseitig auf RGBA-Pixelbuffern (`Canvas 2D`).

### Projektstruktur

```text
.
├── index.html                  # App-Shell (Kamera-Stage, HUD, Modals)
├── vite.config.ts              # Vite-Konfiguration (base: './' für GitHub Pages)
├── public/
│   ├── manifest.webmanifest    # PWA-Manifest
│   ├── sw.js                   # Service Worker
│   ├── icon.svg                # App-Icon
│   └── samples/                # 9 gelabelte Testfotos (Set-1 bis Set-9)
├── scripts/
│   └── test-cv.ts              # Automatisierte CV-Regressionstests auf allen Samples
├── src/
│   ├── main.ts                 # UI-Steuerung, Kamera-Stream, Snapshot & Karten-Editor
│   ├── overlay.ts              # Canvas-Overlay (Set-Rahmen, Badges, Labels, Hit-Testing)
│   ├── setLogic.ts             # Set-Regeln, Solver (findSets) & deutsche Labels
│   ├── types.ts                # Gemeinsame Datenstrukturen
│   ├── styles.css              # Mobile-first Dark-UI
│   └── vision/
│       ├── analyzer.ts         # End-to-End-Pipeline (Detektion → Warp → Klassifikation → Sets)
│       ├── cardDetector.ts     # Papiersegmentierung, Symbolgruppen-Aufteilung & Quads
│       ├── cardClassifier.ts   # Weißabgleich, Anzahl, Farbe, Füllung & Form
│       └── geometry.ts         # Konvexe Hülle, MinAreaRect, 3×3-Homographie & Bilinear-Warp
└── .github/workflows/
    └── deploy.yml              # Automatisches Deployment auf GitHub Pages
```

### CV-Pipeline im Überblick

1. **Adaptive Kartensegmentierung (`cardDetector.ts`):**
   - Berechnung eines Weißpapier-Scores (`min(R, G, B)` mit Chroma-Abzug), um farbige Unterlagen (z. B. Holz, Tischdecken) vom Kartenpapier zu trennen.
   - Lokale adaptive Schwellwertbildung über ein 2D-Integralbild gleicht ungleichmäßige Beleuchtung und Lichtreflexionen aus; ein zusätzliches Neutralweiß-Kriterium hält das Innere großer, dicht liegender Kartenblöcke geschlossen.
2. **Aufteilung sich berührender Karten nach Symbolgruppen (`cardDetector.ts`, `analyzer.ts`):**
   - Zusammenhängende helle Bereiche mit mehreren Karten werden lochgefüllt und auf enthaltene Symbole untersucht.
   - Die exakte Symbol-Orientierung wird über **PCA (zentrale Momente 2. Ordnung)** bestimmt (funktioniert stabil für Ovale, Nüssli und Rauten).
   - Symbole werden anhand von Farbe, Größe, Parallelität, seitlicher Ausrichtung und Stapelabstand zu Karten-Gruppen gebündelt und in orientierte Karten-Quads aufgeteilt. Ein Klassifikator-Check stellt sicher, dass einzelne Karten nicht fälschlich zerteilt werden.
3. **Perspektivisches Entzerren (`geometry.ts`):**
   - Jedes gefundene Karten-Quad wird über eine 3×3-Homographie mit bilinearer Interpolation auf ein normiertes `120 × 180` Hochformat entzerrt.
4. **Merkmalsklassifizierung (`cardClassifier.ts`):**
   - **Weißabgleich:** Schätzung der Papierfarbe aus dem Kartenrand.
   - **Anzahl (`1–3`):** Zusammenhängende Symbol-Blobs nach horizontalem Closing.
   - **Farbe (`Rot`, `Grün`, `Violett`):** Normierte RGB-Verhältnisse der stärksten Tintenpixel.
   - **Füllung (`Voll`, `Schraffiert`, `Leer`):** Innenraum-Tintenanteil, mittlere Dunkelheit und horizontale Streifenenergie (`stripeEnergy`).
   - **Form (`Oval`, `Raute`, `Nüssli`):** Geometrische Deskriptoren (`extent`, `solidity` via Konvexe Hülle, `tipWidthRatio`, `waveAsym`).
5. **Set-Suche (`setLogic.ts`):**
   - Prüft alle Dreierkombinationen auf die Set-Regel (je Merkmal alle gleich oder alle verschieden) und liefert die gefundenen Sets an das Overlay.

---

## Lokales Setup

### Voraussetzungen

- **Node.js** ≥ 22 (inkl. `npm`; für `npm run test:cv` wird native TypeScript-Ausführung in Node genutzt)

### Installation & Entwicklung

```bash
git clone https://github.com/lindersi/Set-Finder.git
cd Set-Finder
npm install
npm run dev
```

Der Dev-Server startet auf Port `5178` (`--host` ist aktiv, sodass die App im lokalen Netzwerk getestet werden kann).

> **Hinweis zur Kamera:** `navigator.mediaDevices.getUserMedia` erfordert im Browser entweder `localhost` oder **HTTPS**. Auf einem Smartphone im lokalen Netzwerk am besten über das GitHub-Pages-Deployment (HTTPS) testen oder die Funktion *„Foto wählen / aufnehmen“* verwenden.

### CV-Tests & Production-Build

```bash
# Alle 9 Beispielbilder in public/samples/ gegen die Soll-Karten und Soll-Sets prüfen
npm run test:cv

# TypeScript-Prüfung und Production-Build nach ./dist
npm run build

# Gebauten Stand lokal vorschauen
npm run preview
```

---

## GitHub-Pages Deployment

Das Repository enthält bereits einen fertigen GitHub-Actions-Workflow unter [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml).

### Einmalige Einrichtung auf GitHub

1. Im GitHub-Repository **Settings → Pages** öffnen.
2. Unter **Build and deployment → Source** die Option **GitHub Actions** auswählen.

### Automatisches Deployment

- Bei jedem **Push auf `main`** (oder manuell über **Actions → Deploy to GitHub Pages → Run workflow**) baut der Workflow das Projekt mit `npm ci` und `npm run build` (Node 22) und veröffentlicht den Ordner `./dist` auf GitHub Pages.
- Dank `base: './'` in [`vite.config.ts`](vite.config.ts) funktionieren alle relativen Pfade (Assets, Manifest, Service Worker, Testfotos) automatisch unter `/<repo-name>/`.
