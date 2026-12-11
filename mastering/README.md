# Indieaner Mastering Studio

Lokale, KI-freie Audio-Mastering- und Musik-Analyse-PWA.
Deterministische Signalverarbeitung + regelbasierte Entscheidungen + nachvollziehbare
Qualitätskontrolle. **Keine KI, keine ML-Modelle, keine Cloud, keine kostenpflichtigen
APIs** — Audiowiedergabe und Verarbeitung erfolgen ausschließlich im Browser,
Audiodateien werden nie hochgeladen.

```
http://localhost:3000/mastering/
```

## Was tatsächlich funktioniert

| Bereich | Umfang |
| --- | --- |
| Import | WAV nativ (PCM 8/16/24/32, Float 32/64, Mono/Stereo/Multichannel) · FLAC/MP3/OGG/M4A über `decodeAudioData` |
| Analyse | Integrated/Short-Term/Momentary LUFS (BS.1770-4), LRA, RMS, Sample+True Peak, Crest, 7-Band-FFT-Spektrum, Centroid, Rolloff, Flachheit, Dynamik/Transienten, Stereo-Korrelation/Mid-Side/Mono-Kompatibilität |
| Regel-Engine | 15 dokumentierte Regeln mit ID, Priorität, Bedingung, Korrektur, Begrenzung, Begründung + vollständiges Entscheidungsprotokoll (auch nicht ausgelöste Regeln) |
| Profile | Neutral / Warm / Powerful als echte DSP-Parametersätze (EQ-Bänder, Kompressor, Transienten, Limiter) — kein reiner Lautstärkeregler |
| DSP-Kette | Input Gain → DC-Blocker → Highpass → Parametric EQ (Bell/Low-Shelf/High-Shelf/HP/LP) → Compressor (mit GR-Anzeige) → Transient Control → Stereo Width → Brickwall-Limiter (Lookahead + 4× True-Peak) → Output Gain → Lautheits-Nachregelung |
| Referenz | Import Referenztrack, Delta-Analyse aller Metriken, 5 Modi (Analyse/Frequenz/Loudness/Stereo/Vollständig), hart begrenzte Korrekturen |
| QA | 9–10 Prüfungen mit PASS/WARNING/FAIL, jeweils Messwert + Begründung; Export-Integrität per Re-Decode |
| Export | WAV 16/24-bit PCM, 32-bit Float · Original/44,1/48/96 kHz (Sinc-Resampling) · TPDF-Dither nur bei echter Bit-Reduktion · Profile Streaming/CD/HiRes/Custom |
| Music Intelligence | Tempo (Top-3-Hypothesen), Beats, Chroma, Tonart (Krumhansl + Konfidenz), Akkorde (Top-3), Songstruktur (neutrale Labels), Instrumenten-Hypothesen, Klangcharakter-Achsen |
| Mix-Analyse | Frequenz-/Dynamik-/Stereo-/Technik-Befunde mit Schweregrad, Ursache, Vorschlag und Kennzeichnung „im Mastering korrigierbar" vs. „Mix-Ebene nötig" |
| PWA | Manifest, Service Worker (Offline-App-Shell), IndexedDB (Projekte/Presets/Einstellungen), Speicherverwaltung |
| **Lernmodus** | 5 Lektionen, je ein Regler mit Live-Messung und Hörprobe am echten DSP — inkl. Übungsbett (deterministisch, 8 s) |
| Projektdatei | Backup als `*.mastering.json.gz` (gzip, typisch 80–90 % kleiner, deterministisch). Lesen akzeptiert auch altes unkomprimiertes JSON. Enthält Metadaten, Analysen und Einstellungen — **keine Audiodaten** |
| A/B | Lautheitsangepasster Vergleich (Original/Neutral/Warm/Powerful) — Pegelangleichung nur für die Abhöre, nie in der Exportdatei |

## Schnellstart

```bash
npm start                 # statischer Server auf :3000
# → http://localhost:3000/mastering/
```

Für die PWA-Installation muss die Seite über `http://localhost` oder HTTPS laufen
(Service-Worker-Voraussetzung).

## Tests

```bash
npm run test:mastering            # 176 Unit-/Integrationstests (synthetische Signale)
node mastering/tools/make-fixtures.mjs   # Testdatensatz erzeugen (~38 MB, nicht im Repo)
npm run test:mastering            # danach 191 Tests (inkl. 15 Fixture-Tests)
npm run test                      # bestehende Sonic-DSP-Tests (145) — bleiben unberührt
npm run test:all                  # beides
```

Die Tests prüfen **nachrechenbare Erwartungswerte**, keine Momentaufnahmen:
z. B. „Sinus mit Peak 0,5 hat Crest 3,01 dB", „1 kHz @ −20 dBFS ergibt ≈ −23 LUFS",
„Low-Shelf +6 dB bei 20 Hz, 0 dB bei 10 kHz", „Korrelation bei 45° Phasenversatz = cos 45°".

## Architektur

```
mastering/
├── index.html              App-Shell, 8 Ansichten
├── manifest.webmanifest    PWA-Manifest
├── sw.js                   Service Worker (App-Shell-Cache)
├── css/style.css           Dunkles Studio-Design, responsiv
├── icons/                  SVG + PNG-Icons (192/512/maskable)
├── js/
│   ├── tutorial.js          Lernmodus: 5 Lektionen mit echtem DSP
│   ├── import.js           Dekodierung + Metadaten + Speicherschätzung
│   ├── wav.js              WAV-Encoder/Decoder (nativ, bitgenau)
│   ├── analysis.js         FFT, LUFS (BS.1770-4), True Peak, Stereo, Dynamik
│   ├── music.js            MICA: Onsets, Tempo, Chroma, Tonart, Akkorde, Struktur, Instrumente, Charakter
│   ├── mix.js              Mix-Problem-Erkennung
│   ├── decision.js         Regel-Engine, Profile, Referenz-Matching
│   ├── dsp-core.js         Biquad, DC-Blocker, Kompressor, Limiter, Transienten, Stereo, Resampling, Dither
│   ├── processing.js       DSP-Kette + Lautheits-Nachregelung
│   ├── qa.js               Qualitätskontrolle + Export-Integrität
│   ├── export.js           Exportprofile, Rendering, Dither-Logik
│   ├── report.js           Analysebericht + komprimierte Projektdatei (.gz)
│   ├── storage.js          IndexedDB, Speicherverwaltung
│   ├── charts.js           Canvas-Visualisierungen (reale Daten)
│   ├── player.js           Wiedergabe + Lautheitsangepasster A/B
│   └── app.js              UI-Verdrahtung
├── tests/                  Testsuites + Fixture-Generator-Ausgabe
└── tools/make-fixtures.mjs Testdatensatz-Generator
```

**Datenfluss (verbindlich):**
`Import → Dekodierung → Analyse → Messwerte/QA → Decision Engine → Processing-Profil → DSP-Kette → erneute Analyse → QA → Export`

Die Analyse- und Entscheidungsschicht manipuliert **niemals** Audiodaten. Sie erzeugt
ein JSON-Profil, das `processing.js` ausführt. Das ist strukturell im Code erzwungen.

**Projektdatei (`.mastering.json.gz`):** Ein Backup enthält Projekte, Presets und
Einstellungen als gzip-komprimiertes JSON. Gemessen an einem Projekt mit zwei
Mastern: 24,6 kB → 3,9 kB (84 % kleiner). Der gzip-Header wird mit `mtime: 0`
geschrieben, damit gleiche Inhalte byte-identische Dateien ergeben. Beim Laden
werden auch unkomprimierte Backups älterer Versionen akzeptiert; beschädigte
gzip-Daten und fremde Dateien werden mit konkreter Meldung abgelehnt
(`1F 8B` erwartet). Es wird **nichts gelöscht**: gleiche IDs werden
überschrieben, alles andere bleibt. Der Lernfortschritt wird bewusst *nicht*
aus einem Backup übernommen — er gehört zur Person am Gerät, nicht zum Projekt.

## Was bewusst nicht implementiert ist

Keine Attrappen — diese Funktionen fehlen und sind als fehlend gekennzeichnet:

| Funktion | Grund |
| --- | --- |
| MP3/AAC-Export | Kein lizenzunkritischer lokaler Encoder eingebunden. WAV-Export ist vollständig. |
| Demo-Instrument | Ein einziges, selbst erzeugtes CC0-Instrument (`assets/instruments/indieaner-demo-synth.sf2`, 1,4 MB). Kein Nachladen, keine Fremdaufnahme. Andere `.sf2`-Dateien sind willkommen. |
| Taktmaß-Erkennung | Aus Perkussion allein nicht zuverlässig bestimmbar — die UI zeigt „nicht bestimmt" statt eines geratenen Werts. |
| Instrumentenerkennung mit hoher Sicherheit | Ohne trainierte Modelle nicht möglich. Es werden ausschließlich Hypothesen mit Evidenz und Konfidenz ausgegeben; ohne Treffer lautet das Ergebnis „unbekannt". |
| Emotionale Klassifikation | Nur als klar getrennte, als „heuristisch" markierte Nebenbemerkung, nie als Messung. |
| Echtzeit-AudioWorklet-Verarbeitung | Nicht nötig — Mastering ist Offline-Rendering; der Offline-Pfad ist deterministisch und testbar. |
| Cloud-Synchronisation | Widerspricht dem Grundprinzip. |

## Dokumentation

- [`docs/TECHNICAL_REFERENCES.md`](../docs/TECHNICAL_REFERENCES.md) — Verfahren, Formeln, Quellen, Grenzen
- [`docs/THIRD_PARTY_LICENSES.md`](../docs/THIRD_PARTY_LICENSES.md) — Lizenzlage (eine Fremddatei: fflate, MIT)
- [`docs/DEPENDENCY_AUDIT.md`](../docs/DEPENDENCY_AUDIT.md) — Abhängigkeiten, Sicherheit, Datenflüsse

## Lernmodus

Tab **„Lernen"** (Taste `6`): fünf Lektionen zu Dynamik/Crest, Transienten,
Stereobreite, EQ und Kompressor. Jede Lektion hat genau einen Regler, dessen
Wirkung sofort gemessen und hörbar wird — mit denselben DSP-Modulen wie das
Mastering. Fortschritt liegt in IndexedDB, keine Audiodaten.

Details in [`docs/LERNMODUS.md`](../docs/LERNMODUS.md).

## Lizenz

MIT — siehe [`LICENSE`](../LICENSE).

Eine einzige fremde Codedatei wird mitgeliefert: `fflate` 0.8.4 (MIT) in
`vendor/fflate.js`, samt Lizenztext in `vendor/fflate.LICENSE`. Sie liegt im
Repo und wird nicht nachgeladen — die App bleibt offline lauffähig. Alles
andere ist eigene Arbeit; `jsdom` ist dev-only für die UI-Tests.

## Tastatur

| Taste | Wirkung |
| --- | --- |
| `Leertaste` | Wiedergabe / Pause |
| `A` | Original ↔ Master |
| `M` | Mastering starten |
| `E` | Zum Export |
| `1`–`9` | Ansicht wechseln |
| `6` | Lernmodus |
| `Esc` | Dialog schließen |
