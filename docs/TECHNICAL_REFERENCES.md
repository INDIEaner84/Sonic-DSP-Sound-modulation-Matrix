# TECHNICAL REFERENCES — Indieaner Mastering Studio

Stand: 2026-12-11. Dieses Dokument hält fest, **welche Verfahren** implementiert
wurden, **wo sie im Code stehen**, **welche Quellen** die Grundlage bilden und
**welche Grenzen** sie haben. Es ist die technische Rechtfertigung dafür, dass
alle angezeigten Werte aus tatsächlicher Messung stammen.

## 1. Architektur und Datenfluss

```
Datei
  ↓  import.js            (WAV nativ, FLAC/MP3/OGG über decodeAudioData)
Dekodierte Kanäle (Float32, Original unverändert)
  ↓  analysis.js          (Messwerte)
  ↓  music.js (MICA)      (musikalische Schätzungen)
  ↓  mix.js               (Mix-Befunde)
  ↓  decision.js          (Regel-Engine → Processing-Profil + Entscheidungslog)
  ↓  processing.js        (DSP-Kette + Lautheits-Nachregelung)
  ↓  analysis.js + qa.js  (Endmessung + Qualitätskontrolle)
  ↓  export.js            (Resampling, Dither, WAV, Export-QA)
```

Die Analyse- und Entscheidungsschicht **verändert niemals Audiodaten**. Sie erzeugt
ausschließlich ein Profil (JSON), das `processing.js` ausführt. Das ist im Code
strukturell erzwungen: `decision.js` importiert nur `clamp`/`dbToGain` aus
`dsp-core.js`, keine Verarbeitungsfunktionen.

## 2. Lautheit (ITU-R BS.1770-4 / EBU R128)

| Element | Implementierung | Ort |
| --- | --- | --- |
| K-Gewichtung Stufe 1 | High-Shelf, f0 = 1681,97 Hz, +4 dB, Q = 0,70718 | `analysis.js` → `kWeightingCoefficients` |
| K-Gewichtung Stufe 2 | High-Pass (RLB), f0 = 38,14 Hz, Q = 0,50033 | ebd. |
| Koeffizienten für beliebige Raten | analoger Prototyp, bilineare Transformation | ebd. |
| Blöcke | 400 ms, Hop 100 ms | `loudnessBlocks` |
| Absolute Gate | −70 LUFS | `analyzeLoudness` |
| Relative Gate | −10 LU unterhalb des absoluten Gate-Ergebnisses | ebd. |
| Integrated | energiegewichtetes Mittel der gegateten Blöcke | ebd. |
| Short-Term | 3-s-Fenster über Blockenergien | ebd. |
| Momentary | 400-ms-Blöcke | ebd. |
| LRA | 10.–95. Perzentil der Short-Term-Werte | ebd. |
| Kalibrierung | −0,691 dB Offset | ebd. |

**Verifikation (Tests):** 1-kHz-Sinus mit Peak 0,1 ergibt −23,0 LUFS (theoretisch
−23,01 dBFS RMS + 0,7 dB K-Gewichtung). Verdoppelte Amplitude ergibt exakt +6,02 LU.
Die Koeffizienten bei 48 kHz treffen die in BS.1770 tabellierten Werte.

**Grenze:** Bei Signalen unter 400 ms Länge wird ein einzelner Block gebildet
(dokumentiert im Code). LRA ist bei sehr kurzen Dateien nicht aussagekräftig.

## 3. True Peak

Lineare Interpolation mit 4 Zwischenwerten pro Sample-Intervall (BS.1770-4,
Anhang 2, Mindestanforderung). Der wahre Inter-Sample-Peak kann minimal höher
liegen als der so geschätzte Wert; die Messung ist damit eine **konservative
Abschätzung**, keine exakte Rekonstruktion.

Der Limiter nutzt **dieselbe** Interpolationsmethode für die Pegel-Erkennung
(4 Zwischenwerte pro Sample-Intervall, linear). Messung und Begrenzung sind
damit konsistent: was die QA als True Peak misst, ist genau das, was der
Limiter begrenzt. Ein Sinc-Oversampling im Limiter würde eine feinere Kurve
prüfen als die QA messt — der Limiter würde dann mehr wegnehmen als nötig,
ohne dass die Messung den Unterschied sieht.

**Performance:** Die Fenstermaximum-Suche läuft über ein monotones Deque
(O(n) statt O(n·Lookahead)). Gemessen an 5 min Stereo (44,1 kHz): Limiter
und gesamte DSP-Kette 6,5 s statt 14,9 s mit dem naiven Fenster.

**Grenze:** Die lineare Interpolation ist eine konservative Schätzung — ein
echter Inter-Sample-Peak zwischen den 4 Stützstellen kann minimal höher
liegen. Deshalb bleibt ein Sicherheitsabstand zur Decke (QA-Warnschwelle).

## 4. Frequenzanalyse

- FFT: radix-2, Cooley–Tukey, Hann-Fenster, 2048 oder 4096 Punkte
  (bei Dateien > 120 s automatisch größerer Hop zur Speicherschonung).
- Mittelwert über alle Frames → durchschnittliche spektrale Balance.
- 7 Bänder: Sub 20–60, Bass 60–150, Low-Mid 150–400, Mid 400–1000,
  High-Mid 1–4k, Treble 4–10k, Air 10–20k (Hz).
- **Normierung:** Bandanteile summieren sich exakt zu 1. Energie außerhalb
  (DC-Bin, > 20 kHz) wird nicht stillschweigend verteilt; sie ist in
  `spectrum.bandSum` ablesbar.
- Centroid, 85-%-Rolloff und spektrale Flachheit (geometrisches/arithmetisches
  Mittel) werden zusätzlich berechnet.

**Grenze:** Das Spektrum ist ein zeitlicher Mittelwert — ein kurzer Höhen-Boost
in einem Abschnitt verschwindet im Durchschnitt. Einzelabschnitts-Analysen
liefert die Songstruktur (Abschnitts-Timeline), nicht die Bandtabelle.

## 5. Dynamik

- Kurzzeit-RMS in 50-ms-Fenstern → P10/P50/P95, Dynamikumfang = P95 − P10 in dB.
- Crest Factor = Sample-Peak / Gesamt-RMS.
- Transienten: Hüllkurven-Sprünge > 1,8× bei Überschreiten des 90-%-Perzentils
  (5-ms-Auflösung), ausgegeben als Zählung und Dichte pro Sekunde.
- Stille-Anteil: Frames < −60 dBFS RMS.

**Grenze:** „Transientendichte" ist ein relatives Maß; es unterscheidet nicht
zwischen gewollter Percussion und ungewollten Sprüngen.

## 6. Stereo

- Korrelation nach Pearson (normiertes Skalarprodukt).
- L/R-Balance = Pegeldifferenz der Kanal-RMS in dB.
- Mid/Side-Verhältnis in dB (Side relativ zu Mid).
- Mono-Kompatibilität: Korrelation > 0,1 und Mono-Energieanteil.

**Grenze:** Die Korrelation ist ein Globalwert über die ganze Datei. Der
Korrelationsverlauf in der UI wird aus 250-ms-Fenstern neu berechnet.

## 7. Music Intelligence (MICA) — alles Schätzungen

| Bereich | Verfahren | Konfidenz |
| --- | --- | --- |
| Onsets | Energie-Sprung + normierter Spektral-Flux, adaptive Schwelle | implizit über Schwellen |
| Tempo | Autokorrelation der Onset-Hüllkurve, 40–240 BPM, Top-3-Hypothesen inkl. halb/doppelt | Peakhöhe relativ zum stärksten Peak |
| Beats | Kammfilter-Phasensuche auf der Onset-Hüllkurve | keine eigene Konfidenz |
| Chroma | Zero-Padding ×4, Tal-Prominenz ≥10 dB, parabolische Interpolation, 55 Hz–4 kHz, frameweise normiert | — |
| Tonart | Krumhansl-Schmuckler-Profilkorrelation, 24 Kandidaten | Korrelation + Abstand zum Zweitplatzierten |
| Akkorde | Template-Matching (12 Grundtöne × 11 Qualitäten), Top-3 | Korrelationsnormierung |
| Struktur | Self-Similarity auf Chroma + 7 Bandanteilen, Novelty-Peaks, Wiederkehr über Kosinus-Ähnlichkeit > 0,85 | keine harte Aussage |
| Instrumente | regelbasierte Hypothesen aus Bandanteilen, Flachheit, Centroid, Transientendichte | Regelstärke |
| Charakter | 7 bipolare Achsen mit dokumentierter Formel | keine |

**Ausdrückliche Grenzen (im UI sichtbar):**

- Songstruktur-Labels sind **neutral** (`Abschnitt A`, `wiederkehrend`). Das System
  behauptet nicht, einen Chorus erkannt zu haben.
- Instrumentenerkennung ist **ohne trainierte Modelle** nur eingeschränkt möglich.
  Ausgegeben werden Hypothesen mit Evidenz; wenn keine Regel greift, lautet das
  Ergebnis ausdrücklich „unbekannt".
- Emotionale Deutungen („energiegeladen", „gedämpft") sind als **heuristisch**
  gekennzeichnet und von den Messwerten getrennt.
- Das Taktmaß wird **nicht** bestimmt (aus Perkussion allein nicht zuverlässig) —
  die UI zeigt „nicht bestimmt" statt eines geratenen Werts.
- Bei Dateien > 360 s wird nur der Anfang analysiert; das wird im Ergebnis
  (`truncated`, `analyzedSec`) und in der UI ausgewiesen.

### Warum Zero-Padding und Tal-Prominenz (gemessene Herleitung)

Die erste Chroma-Version mappte einfach FFT-Bins auf Tonklassen. Bei 2048
Punkten und 44,1 kHz ist ein Bin **21,5 Hz breit — bei 165 Hz (E3) sind das
213 Cent**, mehr als ein Ganzton. Ein Ton landete dadurch je nach Lage im
Raster im Nachbar-Halbton. Messbar: der Fixture `song-140bpm-e-minor-loud`
(aufgeprägt E-Moll) wurde als **C-Dur** erkannt, mit Geister-Tonklassen
F 13 % und C 18 %, die im Signal nicht vorkommen.

Drei Stufen beheben das, jede mit eigener Messung:

| Stufe | Wirkung | Messung |
| --- | --- | --- |
| Zero-Padding ×4 | Bin-Breite 21,5 → 5,4 Hz (56 Cent bei E3) | Tonhöhen-Fehler < 5 Cent (Test „spektralPeaks: Sinsupeicher") |
| Tal-Prominenz ≥10 dB über ±6 Bins | Hann-Nebenkeulen (−30…−40 dB) zählen nicht als Linien | ein einzelner Sinus ergibt genau 1 Peak, nicht 20 (Test „Hann-Nebenkeulen") |
| Parabolische Interpolation | Frequenz auf Bruchteile eines Bins | s. o., < 5 Cent |

Ergebnis auf dem Referenzdatensatz: **5/5 Tonarten korrekt** (vorher 3/5),
inklusive des E-Moll-Falls. Konfidenzen 0,68–0,92.

Zusätzlich eine absolute Mindesthöhe von −30 dB unter der stärksten Linie
eines Frames: ohne sie erzeugte die Nebenkeulenstruktur eines Hann-Fensters
Ketten von Phantom-Peaks (gemessen: 24 statt 2 Linien bei zwei Tönen).

**Dokumentierte Grenze — reine Sinus-Akkorde:** Zwei gleichzeitig klingende
Töne, die weniger als ~2 Bins auseinanderliegen (z. B. 172 Hz und 194 Hz),
verschmelzen zu einem Peak-Zentrum; das verbindende Tal ist flacher als die
Prominenz-Schwelle. Bei Synth-Pads ohne Obertonreihe bleibt der Akkord dann
unsicher. Reale Instrumente sind eindeutiger, weil die Obertonabstände die
Grundtöne bestätigen. In der UI sind Akkord-Segmente unter 35 % Konfidenz
**gedimmt und gestrichelt** dargestellt, mit Anzahl und Grund als Text.

Der Testdatensatz enthält pro Datei die **aufgeprägte** Tonart (`imposedKey`,
aus dem Generator) getrennt vom **gemessenen** Ergebnis (`detectedKey`). Der
Test prüft gegen die aufgeprägte Wahrheit — nicht gegen die Detektor-Ausgabe,
sonst würde sich die Analyse selbst bestätigen. Für den harmonisch
mehrdeutigen Fixture (Dm–Fm–Am–C) wird nur der Grundton geprüft, der Modus
ist als `ambiguousMode` mit Begründung vermerkt.

## 8. Mastering-Entscheidungen

15 dokumentierte Regeln (`R-PEAK-01/02`, `R-LOUD-01/02/03`, `R-DYN-01/02`,
`R-EQ-01…04`, `R-ST-01/02`, `R-MIX-01…03`) mit Prioritäten 50–100.
Peak-Sicherheit (Prio ≥ 95) schlägt Lautheit (Prio 55–60); MICA-Kontextregeln
(Prio 57–58) verhindern pauschale Genre-Korrekturen.

Jede Regel protokolliert: ID, Vorher-Wert, Nachher-Wert, Begründung.
`evaluateRules()` liefert zusätzlich den Status **aller** Regeln (auch der nicht
ausgelösten) — in der UI als aufklappbare „Regelprüfung" sichtbar.

**Nachregelung R-LOUD-03:** Nach der Kette wird die Lautheit einmal gemessen und
mit maximal ±6 dB auf das Ziel korrigiert; bei **Anhebung** läuft der Limiter
erneut, bei Absenkung nicht (eine Absenkung kann keine neuen
Deckenüberschreitungen erzeugen — der zweite Limiter-Lauf wäre nur Rechenlast).
Ohne Zielwert oder bei Stille erfolgt keine Korrektur (dokumentiert im Log).

**Kritisch:** Die Messung für den Trim erfolgt immer am **Signal nach der
Kette**. Würde die beim Import gemessene Eingangslautheit durchgereicht,
korrigiert der Trim um die falsche Differenz — die Kette selbst verändert
Lautheit und Crest. Dieser Fehler war real vorhanden (Master −18,0 statt
−14,0 LUFS, QA FAIL) und ist durch zwei Regressionstests abgedeckt.

## 9. Referenz-Matching

Verglichen werden Integrated LUFS, True Peak, Crest, Mid/Side und alle 7 Bänder.
Korrekturen sind hart begrenzt: Gain ±6 dB, EQ ±3 dB (Peak ±2,5 dB),
Stereo-Width 0,8–1,3 — und nur, wenn die Korrelation > 0,2 ist.
Der Modus `analysis` verändert kein Profil.

**Grenze:** Das Matching kopiert keine Kurven. Es nähert Bandanteile und Lautheit
an; den Charakter des Zieltracks zu erhalten hat Vorrang (Regel-Grenzen).

## 10. Qualitätskontrolle

10 Prüfungen mit Status PASS/WARNING/FAIL, jeweils mit Messwert und Begründung:

True Peak, Sample Peak, Clipping, NaN/Infinity, Integrated LUFS (gegen Ziel),
DC-Offset, Stereo-Korrelation, Kanalbalance, Signal/Stille, LRA.

Ohne Messung ist das Ergebnis **FAIL** („keine Messung") — es wird nie
„technisch fehlerfrei" behauptet, wenn nicht gemessen wurde.

Eine Lautheitsabweichung ≤ 3 LU ist WARNING (Ziel nicht vollständig erreicht,
z. B. wegen True-Peak-Grenze), nicht FAIL — FAIL nur bei grober Verfehlung.

Exportintegrität wird durch **Re-Decode** der erzeugten Datei geprüft
(Header, Sample-Rate, Länge, Peak).

## 11. Ausgabe

| Format | Implementierung | Dither |
| --- | --- | --- |
| WAV 16-bit PCM | eigener Encoder | TPDF, nur bei Reduktion |
| WAV 24-bit PCM | eigener Encoder | TPDF, nur bei Reduktion |
| WAV 32-bit Float | eigener Encoder | nicht anwendbar |
| Sample-Raten | original / 44,1 / 48 / 96 kHz | Sinc-Resampling, bandbegrenzt |
| Decoder | WAV nativ (8/16/24/32-bit PCM + 32/64-bit Float) | — |
| FLAC/MP3/OGG | Browser-`decodeAudioData` | Bit-Tiefe nicht auslesbar → `null` statt geraten |

**Grenze:** Ein Upsampling über die Quellrate erzeugt keine neue Information; die
UI weist darauf hin. MP3-Export ist **nicht implementiert** (kein lizenzfreier
lokaler Encoder eingebunden) — das ist bewusst so und nicht als Funktion getarnt.

## 12. Speicherverhalten

- Eine Arbeitskopie pro Kanal (`workingCopy`), Verarbeitung in-place.
- Der Originalpuffer bleibt unverändert; es existieren maximal zwei vollständige
  PCM-Kopien (Original + Arbeitskopie).
- Der Limiter hält pro Datei drei Hilfs-Arrays: Pegel (Float32 pro Sample),
  Gain-Kurve (Float32 pro Sample) und das Deque (Int32 pro Sample) — bei 5 min
  Stereo zusammen ≈ 8 MB. Nach dem Lauf freigegeben.
- Gemessener Gesamtbedarf für 5 min Stereo: 15 MB Heap-Delta über die gesamte
  Kette (Analyse + MICA + DSP + Export).
- Dateien > 900 MB geschätzte Last erzeugen eine Warnung vor dem Import.
- IndexedDB speichert standardmäßig **kein** PCM (nur Metadaten, Profil,
  Analyse-Snapshot). Einbetten von Audio ist ein bewusster, separater Vorgang
  (16-bit-Kopie, Größe wird angezeigt).

## 13. Browser-Technologie

| API | Verwendung | Fallback |
| --- | --- | --- |
| Web Audio API (`AudioContext`) | Wiedergabe, A/B-Gain | Ohne API: Analyse/Mastering/Export uneingeschränkt nutzbar (Wiedergabe entfällt) |
| `decodeAudioData` | FLAC/MP3/OGG-Import | Ohne Decoder: nur WAV, klare Fehlermeldung |
| Canvas 2D | alle Diagramme | — |
| IndexedDB | Projekte, Presets, Einstellungen | Ohne IDB: App funktioniert, Speichern meldet Fehler |
| Service Worker | Offline-App-Shell | Ohne SW: App läuft online weiter |
| `navigator.storage` | Speicheranzeige, Persistenz | Werte „nicht verfügbar" |

Nicht verwendet (bewusst): `OfflineAudioContext` (eigene Render-Pipeline ist
deterministischer und testbar), `AudioWorklet` (keine Echtzeit-Verarbeitung nötig),
WebAssembly (keine messbare Notwendigkeit bei aktuellen Dateigrößen).
