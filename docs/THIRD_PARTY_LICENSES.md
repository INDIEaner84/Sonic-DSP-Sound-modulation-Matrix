# THIRD PARTY LICENSES — Indieaner Mastering Studio

Stand: 2026-12-11 · Gilt für das Unterprojekt `mastering/` in diesem Repository.

> Gesamtbilanz über alle geprüften Fremdprojekte (auch der abgelehnten):
> [`docs/OPEN-SOURCE-STRATEGIE.md`](OPEN-SOURCE-STRATEGIE.md)

## Kurzfassung

**Das Mastering Studio enthält genau eine fremde Codedatei.** Alle DSP-,
Analyse-, Musikanalyse- und UI-Module wurden eigenständig implementiert. Die
einzige Ausnahme ist der gzip-Algorithmus für komprimierte Projektdateien:

| Datei | Herkunft | Lizenz | Umfang |
| --- | --- | --- | --- |
| `mastering/vendor/fflate.js` | `fflate` 0.8.4 (Arjun Barrett) | **MIT** | 95 kB, genutzt: `gzipSync`/`gunzipSync` |
| `mastering/vendor/fflate.LICENSE` | Lizenztext wie von der Quelle geliefert | MIT | 1,1 kB |

MIT verlangt die Beibehaltung des Copyright- und Lizenztextes — beides liegt
neben der Datei. Es bestehen **keine** Copyleft-Verpflichtungen (kein GPL/AGPL).
Eine Selbstimplementierung von DEFLATE wäre möglich, aber ein bekannter,
geprüfter Kompressor ist hier die bessere Wahl: der Algorithmus ist
sicherheitsrelevanter Parser-Code, den man nicht aus Übung neu schreibt.

Alle übrigen Module sind eigenständig. Die unten genannten Projekte dienten
ausschließlich als **konzeptionelle und mathematische Referenz**.

## 1. Abhängigkeitsinventar

| Kategorie | Anzahl | Details |
| --- | --- | --- |
| Laufzeit-Abhängigkeiten (Browser) | 1 | `fflate` 0.8.4 (MIT), als Kopie in `mastering/vendor/` — nur gzip für Projektdateien |
| Laufzeit-Abhängigkeiten (Node) | 0 | Testsuite nutzt nur Node-Bordmittel + repo-eigenes Harness |
| Dev-Abhängigkeiten | 2 | `jsdom` (MIT, UI-Tests der bestehenden App) und `fflate` (MIT, nur als Quelle für die Vendor-Kopie; das npm-Paket wird zur Laufzeit nicht geladen) |
| Web-Fonts | 0 | Systemschrift-Stack (`-apple-system`, `Segoe UI`, …) |
| Icons | 0 | Selbst erzeugte SVG/PNG-Grafiken |
| Build-Tools | 0 | Kein Bundler, kein Transpiler — direkt ausgelieferte ES-Module |

## 2. Verwendete Konzepte und ihre Herkunft

Konzepte und Formeln sind **öffentliches, veröffentlichtes Wissen** (Standards,
Papers, Lehrbücher). Formeln und Algorithmen sind nicht urheberrechtlich geschützt;
eine Übernahme von Quellcode fand nicht statt.

| Konzept | Quelle | Lizenz der Quelle | Verwendung im Projekt |
| --- | --- | --- | --- |
| Biquad-Filter (Bell, Shelves, HP/LP) | Robert Bristow-Johnson, „Audio EQ Cookbook" (öffentlich publizierte Formelsammlung) | keine Code-Lizenz (Formelsammlung) | `dsp-core.js` → `Biquad`, eigenständig implementiert |
| Lautheit Integrated/Momentary/Short-Term/LRA | ITU-R BS.1770-4, EBU R128 | ITU-Empfehlung (frei nutzbarer Standard) | `analysis.js` → `kWeightingCoefficients`, `analyzeLoudness` |
| K-Gewichtung für beliebige Sample-Raten | BS.1770-4, analoger Prototyp + bilineare Transformation | Standard, öffentlich dokumentierte Herleitung | `analysis.js` (verifiziert gegen die 48-kHz-Tabelle) |
| True-Peak-Messung | ITU-R BS.1770-4 Anhang 2 (Inter-Sample-Peak) | Standard | `analysis.js` → `truePeak` (lineare Interpolation, 4×) |
| FFT (radix-2, Cooley–Tukey) | Lehrbuchalgorithmus (1965) | gemeinfreies Verfahren | `analysis.js` → `fftMagnitude` |
| Spektral-Flux-Onset-Erkennung | Standardverfahren der Music Information Retrieval (u. a. Bello et al. 2005) | Verfahren, kein Code | `music.js` → `onsetEnvelope`, `detectOnsets` |
| Tempo per Autokorrelation | Standardverfahren der MIR | Verfahren | `music.js` → `estimateTempo` |
| Tonartschätzung | Krumhansl & Schmuckler (1990), publizierte Profilkonstanten | wissenschaftliche Publikation | `music.js` → `estimateKey` |
| Chroma-Features | Standardverfahren (Fujishima 1999) | Verfahren | `music.js` → `computeChroma` |
| Self-Similarity / Novelty für Songstruktur | Foote (2000) | Verfahren | `music.js` → `analyzeStructure` |
| Pink-Noise-Generator (Test-Signal) | Paul Kellet, „Economy" IIR-Approximation (public domain) | public domain | `tests/signals.mjs` |
| TPDF-Dither | Standardverfahren der Digital-Audio-Quantisierung | Verfahren | `dsp-core.js` → `applyDither` |

## 3. Bewusst nicht übernommene Projekte

| Projekt | Lizenz | Entscheidung |
| --- | --- | --- |
| [Matchering](https://github.com/sergree/matchering) | GPL-3.0 | **Keine Codeübernahme.** Nur konzeptionelle Inspiration für den Referenz-Matching-Modus (Frequenz-/RMS-/Peak-Abgleich). Eine GPL-Übernahme hätte das gesamte Projekt unter GPL-3.0 gestellt. |
| [Spotify Pedalboard](https://github.com/spotify/pedalboard) | GPL-3.0 | **Keine Codeübernahme.** Nur Architektur-Inspiration für die Effektkette (Reihenfolge EQ → Compressor → Limiter). |
| [Essentia](https://github.com/MTG/essentia) | AGPL-3.0 | **Keine Codeübernahme.** AGPL würde eine Quellcode-Offenlegungspflicht auch für netzbasierte Nutzung auslösen. Analysefunktionen eigenständig implementiert. |
| [librosa](https://github.com/librosa/librosa) | ISC | Keine Übernahme (Python; für Browser ungeeignet). Nur als Referenz für Verfahren gelesen. |
| [aubio](https://github.com/aubio/aubio) | GPL-3.0 | Keine Übernahme (GPL + C-Bibliothek). Onset/Tempo eigenständig implementiert. |
| [Music21](https://github.com/cuthbertLab/music21) | BSD-3 | Keine Übernahme (Python, Notationsfokus). Nicht benötigt. |

## 4. Pflichten für dieses Modul

- **Keine** Copyleft-Pflichten (kein GPL/AGPL-Code enthalten).
- **Keine** Attributionspflichten aus fremden Lizenzen (kein fremder Code).
- **Keine** Patentklauseln Dritter.
- Die Nennung der oben gelisteten Projekte erfolgt freiwillig als technische Referenz
  (siehe `TECHNICAL_REFERENCES.md`) und begründet keine Lizenzbeziehung.

## 5. Prüfhinweis für eine spätere Erweiterung

Wird künftig fremder Code eingebunden (z. B. ein FLAC-Decoder als WASM), muss vorher:

1. die Lizenz der Bibliothek und **aller** transitiven Abhängigkeiten erfasst,
2. die Kompatibilität mit der Projektlizenz geprüft,
3. der Lizenztext mitgeliefert und
4. dieses Dokument aktualisiert werden.

Insbesondere GPL-3.0- und AGPL-3.0-Bibliotheken dürfen nur eingebunden werden, wenn
das Gesamtprojekt bewusst unter diese Lizenz gestellt wird.
