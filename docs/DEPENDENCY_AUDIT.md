# DEPENDENCY AUDIT — Indieaner Mastering Studio

Stand: 2026-12-11 · Prüfumfang: `mastering/` (Unterprojekt) und die
Beeinflussung des bestehenden Sonic-DSP-Projekts.

> Vollständige Bilanz aller geprüften Fremdprojekte inkl. abgelehnter Kandidaten:
> [`docs/OPEN-SOURCE-STRATEGIE.md`](OPEN-SOURCE-STRATEGIE.md)

## 1. Ergebnis in einem Satz

**Das Mastering-Modul hat keine externen Laufzeit-Abhängigkeiten** — kein
CDN-Aufruf, kein Web-Font, kein Tracking, keine WASM-Bibliothek. Es läuft
vollständig offline aus den Dateien, die im Repository liegen.

Eine einzige Fremddatei wird mitgeliefert: `fflate` (MIT) als Kopie in
`mastering/vendor/fflate.js` für gzip-komprimierte Projektdateien. Sie liegt im
Repo, wird nicht nachgeladen und ist damit auch offline verfügbar. Begründung
und Umfang: Abschnitt 2 und `docs/OPEN-SOURCE-STRATEGIE.md` §10.1.

## 2. Direkte Abhängigkeiten

| Paket | Version | Typ | Lizenz | Verwendet von | Risiko |
| --- | --- | --- | --- | --- | --- |
| `jsdom` | ^24.1.3 | devDependency | MIT | UI-Tests der **bestehenden** Sonic-DSP-App (`npm run test:ui`) | keins — nicht im Mastering-Modul referenziert, nicht ausgeliefert |
| `fflate` | ^0.8.4 | devDependency (Quelle) | MIT | Nur als Quelle für die Kopie `mastering/vendor/fflate.js` (gzip für Projektdateien) | niedrig — 0 transitive Pakete, reine Funktionen ohne I/O |

`package.json` enthält weiterhin **keine** `dependencies`-Sektion: beide Pakete
sind devDependency. `fflate` wird zur Laufzeit nicht aus `node_modules` geladen —
der Browser bekommt die kopierte Datei. Der Grund ist der fehlende Build-Schritt:
ein nackter Modul-Spezifizierer (`import 'fflate'`) würde im Browser scheitern.

Transitiv bringt `fflate` **null** Pakete mit.

## 3. Transitive Abhängigkeiten

`jsdom` bringt 63 transitive Pakete (per `npm install` im Sandbox geprüft).
Diese sind ausschließlich Entwicklungs-Werkzeug und werden **nicht** an den
Browser ausgeliefert. Relevante Lizenzen im Baum: MIT, ISC, BSD-2/3, Apache-2.0
— alle permissiv, keine Copyleft-Abhängigkeit.

**Wichtig für den produktiven Betrieb:** Das Mastering-Modul benötigt `jsdom`
nicht. Ein Deployment kann `node_modules` vollständig weglassen.

## 4. Nicht-Abhängigkeiten (bewusst nicht verwendet)

| Kandidat | Warum nicht | Alternative im Projekt |
| --- | --- | --- |
| Matchering (GPL-3.0) | Copyleft würde das Gesamtprojekt unter GPL-3.0 stellen | eigener `referenceMatch()` |
| Spotify Pedalboard (GPL-3.0) | dito, plus Python/C++-Laufzeit | eigene DSP-Kette |
| Essentia (AGPL-3.0) | AGPL-Pflichten auch bei Netz-Nutzung | eigene Analyse |
| librosa (ISC) | Python, nicht browserfähig | eigene MIR-Verfahren |
| aubio (GPL-3.0) | GPL + C-Build | eigene Onset/Tempo-Erkennung |
| lamejs / MP3-Encoder | Lizenzlage (Fraunhofer-Patente, LGPL-Varianten) unklar | MP3-Export **nicht implementiert**, WAV only |
| FFmpeg.wasm | sehr groß (≈ 25 MB), GPL/LGPL-Varianten | native WAV-Dekodierung + `decodeAudioData` |
| Flutter/React/Vite/TypeScript-Toolchain | kein Bedarf; Repo ist bewusst build-frei | Vanilla ES-Module (konsistent mit dem Bestand) |
| Web-Fonts (Google Fonts) | Netzabhängigkeit, DSGVO-Thema | Systemschrift-Stack |

## 5. Sicherheits- und Datenschutz-Prüfung

| Prüfpunkt | Ergebnis |
| --- | --- |
| Netzwerkaufrufe zur Laufzeit | **keine** (kein `fetch` zu externen Hosts, kein `XMLHttpRequest`, kein `<script src>` extern) |
| Audio-Upload | **kein** Upload-Pfad im Code |
| Telemetrie/Analytics | keine |
| `eval` / `new Function` | keine |
| `innerHTML` mit Nutzerdaten | Nur bei Zahlen/Strings aus eigenen Messungen; Track-Namen werden über `textContent` gesetzt (kein HTML-Injection-Pfad) |
| Service-Worker-Cache | nur eigene Origin, nur statische Dateien; Audiowiedergabe wird nie gecacht |
| IndexedDB-Inhalte | Projekte/Presets/Einstellungen; Audio nur auf ausdrückliche Nutzeraktion („einbetten") |
| Externe Links | keine im App-Code |

## 6. Auswirkung auf das bestehende Projekt

Änderungen am Bestand (bewusst minimal):

| Datei | Änderung | Risiko |
| --- | --- | --- |
| `server.cjs` | MIME-Typ für `.webmanifest`, Verzeichnis-Index (`/mastering` → `/mastering/` → `index.html`) | additive Erweiterung; bestehende Routen und Tests unverändert (145/145 Tests grün) |
| `package.json` | Skripte `test:mastering`, `test:all` ergänzt | additiv, keine Abhängigkeiten hinzugefügt |

Der bestehende Sonic-DSP-Code (`index.html`, `js/`, `css/`) wurde **nicht**
angetastet.

## 7. Lizenz-Kompatibilitätsurteil

Das Repository enthält kein Copyleft in ausgelieferten Dateien. Das
Mastering-Modul kann unter derselben Lizenz wie das Hauptprojekt
veröffentlicht werden, ohne zusätzliche Pflichten auszulösen. Details:
`THIRD_PARTY_LICENSES.md`.

## 8. Prüfmethodik

1. `grep` über `mastering/js/**` nach `import … from` — alle Importe zeigen auf
   `./`-Module innerhalb von `mastering/js/`.
2. `grep` nach `http`, `fetch`, `XMLHttpRequest`, `cdn`, `googleapis` — keine
   externen Referenzen in ausgelieferten Dateien.
3. Prüfung von `mastering/index.html` auf `<script src>`, `<link href>`,
   `@import` — ausschließlich lokale Pfade.
4. `npm ls --all` für die Node-Seite (nur `jsdom`-Baum, dev-only).
5. Service-Worker-Prüfung: Cache-Liste enthält ausschließlich lokale Pfade.

Wiederholbar mit:

```bash
grep -rn "from '" mastering/js/ | grep -v "from './" || echo "keine externen Imports"
grep -rnE "https?://|fetch\(|XMLHttpRequest" mastering/js/ mastering/index.html mastering/css/ | grep -v "example" || echo "keine Netzwerkreferenzen"
npm ls --all 2>/dev/null | head -20
```
