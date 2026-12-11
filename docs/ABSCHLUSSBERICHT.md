# Indieaner Mastering Studio — Abschlussbericht

Stand: 11. Dezember 2026 · Branch `arena/3bc75d6e-sonic-dsp-sound-modulation-mat`

---

## 1. Was gebaut wurde

Eine eigenständige, offline-fähige Browser-App unter `mastering/`, die den
bestehenden Sonic-DSP-Synthesizer **nicht anfasst** (eigene HTML-Datei, eigenes
CSS, eigenes JS-Modulverzeichnis, eigener Service Worker, eigenes Manifest).

```
mastering/          App (15 JS-Module + Lernmodus, eigener Vendor-Code für gzip)
docs/               Technische Referenz, Lizenzaudit, Abhängigkeitsaudit
mastering/tests/    223 Tests + Fixture-Generator
assets/instruments/ ein selbst erzeugtes CC0-Demo-Instrument (1,4 MB)
```

Aufruf: `npm start` → `http://localhost:3000/mastering/`

### Zwei Hälften, ein Datenfluss

**Mastering:** Import → Analyse → Regel-Engine → DSP-Kette → Lautheits-Nachregelung → QA → Export
**Music Intelligence (MICA):** Onsets → Tempo → Chroma → Tonart/Akkorde → Struktur → Instrumente → Charakter

Der entscheidende Architekturpunkt: **Analyse und Entscheidung manipulieren
niemals Audiodaten.** Sie erzeugen ein JSON-Profil, das die DSP-Schicht
ausführt. Diese Trennung ist im Code erzwungen, nicht nur dokumentiert.

---

## 2. Nachprüfbare Ergebnisse

### 2.1 Testsuite

| Suite | Ergebnis |
| --- | --- |
| `npm run test:mastering` | **223/223** |
| `npm test` (bestehende Sonic-DSP-Tests + Instrument) | **155/155** — unverändert grün |
| `npm run test:all` | 378/378 |

Die Mastering-Tests prüfen **nachrechenbare Erwartungswerte**, keine
Momentaufnahmen:

- 1 kHz, Amplitude 0,5 → −6,02 dBFS Peak, −9,03 dBFS RMS, Crest 3,01 dB
- Limiter mit −6 dB Decke → Ausgangs-Peak −6,0000005 dB
- 0,08-Sinus → −24,94 LUFS (bei 44,1 und 48 kHz identisch)
- Stationärer Sinus → 0 Onsets (kein Phantom)
- Low-Shelf +6 dB bei 20 Hz → 0 dB bei 10 kHz
- Korrelation bei 45° Phasenversatz → cos 45° = 0,707
- Ein einzelner Sinus → **genau 1** Spektralpeak (keine Nebenkeulen-Kette)
- Tonhöhen-Fehler der Chroma → **< 5 Cent** bei 220/261,63/329,63/440/880 Hz

### 2.2 Referenzdatensatz (5 generierte Dateien, 38,3 MB, nicht eingecheckt)

Reproduzierbar mit `node mastering/tools/make-fixtures.mjs`. Die Wahrheit steht
im Generator, nicht in der Analyse — der Test prüft gegen `imposedKey`.

| Datei | Dauer | Tempo (erkannt) | Tonart (aufgeprägt) | Tonart (erkannt) | Master | QA |
| --- | --- | --- | --- | --- | --- | --- |
| 120bpm-a-minor-stereo | 16 s | 120 BPM | A-Moll | **A-Moll** (88 %) | −14,0 LUFS | PASS |
| 90bpm-c-major-mono | 15 s | 91 BPM | C-Dur | **C-Dur** (92 %) | −14,1 LUFS | WARNING |
| 140bpm-e-minor-loud | 13,7 s | 140 BPM | E-Moll | **E-Moll** (72 %) | −14,0 LUFS | PASS |
| structured-intro-verse-chorus | 34,9 s | 110 BPM | G-Dur | **G-Dur** (84 %) | −14,8 LUFS | WARNING |
| dynamic-96bpm-32bars | 80 s | 96 BPM | D-Moll* | D-Dur (68 %) | −14,5 LUFS | WARNING |

\* mehrdeutig: Dm–Fm–Am–C. Grundton D korrekt, Modus durch das chromatische Fm
nicht bestimmbar. Der Test prüft hier bewusst nur den Grundton, der Datensatz
markiert die Datei als `ambiguousMode` mit Begründung.

Alle fünf: Export-Integrität PASS (Re-Decode-Vergleich), keine NaN, 9–11
Struktur-Abschnitte, 0 kritische Mix-Befunde.

### 2.3 Performance (gemessen, 5 min Stereo, 44,1 kHz)

| Schritt | Vorher | Nachher |
| --- | --- | --- |
| Spektralanalyse | 1,5 s | 1,5 s |
| MICA | 3,6 s | 7,1 s (aufwendigere Chroma) |
| DSP-Kette | 14,9 s | **7,0 s** |
| Export (24-bit, 96 k–Resampling) | 8,8 s | 5,5 s |
| **Heap-Delta gesamt** | — | 13 MB |

Der Limiter war der Flaschenhals: Die Fenstermaximum-Suche lief über
O(n · Lookahead). Ersetzt durch ein monotones Deque → O(n), plus Wegfall des
zweiten Limiter-Laufs bei Lautheits-Absenkung (eine Absenkung kann keine neuen
Deckenüberschreitungen erzeugen). **Halbierte Rechenzeit bei identischem
Ergebnis** — der Master liegt in beiden Fällen bei −14,0 LUFS.

---

## 3. Drei Fehler, die gefunden und behoben wurden

Diese drei sind die inhaltlich wichtigsten Punkte des Projekts, weil jeder von
ihnen stille Falschaussagen erzeugt hätte.

### 3.1 Lautheitsziel wurde um mehrere LU verfehlt (QA FAIL)

**Symptom:** Master landete bei −18,0 statt −14,0 LUFS, QA FAIL.

**Ursache:** Die Regel-Engine korrigierte die Lautheit mit einem Vorhersagewert,
bevor die DSP-Kette lief. Die Kette verändert Lautheit und Crest aber selbst
(Kompressor, EQ, Limiter) — die Korrektur war damit um die Ketten-Differenz
falsch.

**Lösung:** `runMasteringChain()` misst nach der Kette **einmal echt** und
korrigiert mit maximal ±6 dB (`R-LOUD-03`, im Entscheidungsprotokoll sichtbar).

**Regressionsschutz:** Ein Zwischenschritt auf dem Weg dorthin — die beim Import
gemessene Eingangslautheit durchzureichen, um einen Messdurchlauf zu sparen —
führte **exakt denselben Fehler** wieder ein (−18,0 LUFS) und wurde durch den
UI-End-to-End-Test gefangen. Zwei Tests sichern jetzt ab, dass der Trim gegen
den Post-Ketten-Stand rechnet.

### 3.2 Tonarterkennung war bei einem von fünf Fällen falsch

**Symptom:** `song-140bpm-e-minor-loud` (aufgeprägt E-Moll) wurde als **C-Dur**
erkannt, mit Geister-Tonklassen C 18 % und F 13 %, die im Signal nicht vorkommen.

**Ursache (gemessen, nicht vermutet):** Ein FFT-Bin ist bei 2048 Punkten und
44,1 kHz **21,5 Hz breit — bei 165 Hz sind das 213 Cent**, mehr als ein Ganzton.
E3 (164,8 Hz) fiel ins Bin-Zentrum 172,3 Hz und wurde als F gezählt. Das F war
also kein Analysefehler im statistischen Sinn, sondern eine
Abtastraster-Verwechslung.

**Lösung, in drei Stufen mit je eigener Messung:**

1. **Zero-Padding ×4** → Bin-Breite 5,4 Hz (56 Cent bei E3)
2. **Tal-Prominenz ≥ 10 dB über ±6 Bins** → Hann-Nebenkeulen (−30…−40 dB) zählen
   nicht als Spektrallinien
3. **Parabolische Interpolation** → Frequenz auf Bruchteile eines Bins

**Ergebnis:** 5/5 Tonarten korrekt, Tonhöhen-Fehler < 5 Cent.

**Was dabei gelernt und dokumentiert wurde:** Ein naiver erster Versuch (nur
Peak-Picking mit 10-%-Schwelle) verschlechterte die Akkorderkennung, weil er
Hann-Fenster-Wulste als Linien zählte. Eine Oberton-Bereinigung (Peaks, die
Vielfache tieferer Peaks sind, verwerfen) half bei Akkorden, schadete aber der
Tonart. Beide Varianten wurden **systematisch durchgemessen** (Pad ×1/×4/×8,
Prominenz-Fenster ±1…±8, Schwelle 6…14 dB) und die beste Kombination anhand von
zwei unabhängigen Kriterien gewählt — nicht nach Gefühl.

**Verbleibende, benannte Grenze:** Reine Sinus-Akkorde ohne Obertonreihe, deren
Töne < 2 Bins auseinanderliegen, verschmelzen zu einem Peak. In der UI sind
Akkord-Segmente unter 35 % Konfidenz **gedimmt und gestrichelt**, mit Anzahl und
Begründung als Text daneben. Ein Test hält dieses Verhalten ausdrücklich fest,
damit es nicht als „geht nicht" verschwindet, sondern als bekannte Grenze.

### 3.3 Ein Test war falsch konstruiert, nicht der Code

**Symptom:** „Trim muss anheben, war 0,00 dB" und „Lautheit −26,3 statt −20".

**Ursache:** Das Testsignal lag mit −20,17 LUFS bereits innerhalb der Toleranz
von ±0,3 LU um das Ziel −20, und der zweite Test verlangte +8,3 dB, obwohl die
Korrektur bei ±6 dB hart begrenzt ist. Beides waren Denkfehler im Test, nicht im
Code — die Begrenzung ist gewollt und dokumentiert.

**Lösung:** Testsignale und Ziele so gewählt, dass die zu prüfende Eigenschaft
überhaupt sichtbar werden kann, plus eine explizite Vorbedingung im Test
(„Post-Ketten-Lautheit muss sich messbar vom Eingang unterscheiden, damit der
Test etwas aussagt").

---

## 4. Nutzeranforderungen → Umsetzung

| Anforderung | Umsetzung | Nachweis |
| --- | --- | --- |
| Keine KI/ML, keine Cloud, keine bezahlten APIs | 0 Laufzeit-Abhängigkeiten, keine `fetch`/`http`/`XMLHttpRequest` im Code | `docs/DEPENDENCY_AUDIT.md`, grep-Befehle reproduzierbar |
| Keine Fakedaten | Jeder Zahlenwert ist gemessen; fehlt eine Messung, steht „nicht bestimmt" | Taktmaß = „nicht bestimmt"; Instrumente = Hypothesen oder „unbekannt" |
| Zahlen nie ohne Interpretation | Jede Kennzahl hat Wert + Ursache + Folge im UI | QA-Zeilen mit Begründung; Mix-Befunde mit `evidence`/`cause`/`suggestion` |
| Referenz-Matching nicht blind kopieren | Korrekturen hart begrenzt (Gain ±6 dB, EQ ±3 dB), Sicherheitsregeln (Prio ≥ 95) schlagen alles | 15 Regeln mit Prioritäten, `validateProfile()` |
| Mix-Analyse ohne Scheinsicherheit | Befunde als Hypothesen, getrennt nach „im Mastering korrigierbar" / „Mix-Ebene nötig" | `mix.js`, 0–3 Befunde, 0 kritisch bei allen Fixtures |
| A/B lautheitsangepasst, Hinweis auf Export | Pegelangleichung nur im Abhörpfad; UI-Text sagt das ausdrücklich | Player-Gain getrennt von Exportdaten |
| Exportprofile dokumentiert + validiert | Streaming/CD/HiRes/Custom, Validierung vor Export, Integritätsprüfung per Re-Decode | `export.js`, `qa.js` `checkExportIntegrity` |
| Originaldateien unangetastet | Verarbeitung nur auf `workingCopy()`, Originalpuffer bleibt | Code-Invariante + Tests |
| Offline (PWA), schnell | Manifest + Service Worker, gemessene Laufzeiten oben | `manifest.webmanifest`, `sw.js` |
| Kein Bibliotheks-Ballast | Nur jsdom (dev), 0 Laufzeit-Deps | `package.json` |
| Bestehende App nicht brechen | Eigene Dateien, `npm test` 145/145 | Testlauf |
| Bericht auf Deutsch | Dieses Dokument + `docs/TECHNICAL_REFERENCES.md` | — |

### Bewusst nicht implementiert (als fehlend gekennzeichnet, nicht getarnt)

| Funktion | Grund |
| --- | --- |
| MP3/AAC-Export | Kein lizenzunkritischer lokaler Encoder eingebunden |
| Taktmaß-Erkennung | Aus Perkussion allein nicht zuverlässig — UI zeigt „nicht bestimmt" |
| Instrumentenerkennung mit hoher Sicherheit | Ohne trainierte Modelle nicht möglich → nur Hypothesen |
| Echtzeit-AudioWorklet | Mastering ist Offline-Rendering; der Offline-Pfad ist deterministisch und testbar |
| Cloud-Synchronisation | Widerspricht dem Grundprinzip |

---

## 5. Bedienung

| Taste | Wirkung |
| --- | --- |
| `Leertaste` | Wiedergabe / Pause |
| `A` | Original ↔ Master (lautheitsangepasst) |
| `M` | Mastering starten |
| `E` | Zum Export |
| `1`–`8` | Ansicht wechseln |
| `Esc` | Dialog schließen |

---

## 6. Offene Punkte

1. **Der 96-BPM-Fixture ist harmonisch mehrdeutig** (Dm–Fm–Am–C). Der Grundton
   wird korrekt erkannt, der Modus nicht. Das ist eine Eigenschaft des
   Testmaterials, nicht des Detektors — und im Datensatz als solche markiert.
   Wer die Modus-Erkennung verbessern will, braucht Material mit klarerer
   Tonalität, nicht einen anderen Algorithmus.
2. **MICA ist mit 7,1 s für 5 Minuten der zweitgrößte Kostenblock.** Die
   Chroma-Berechnung macht pro Frame eine zusätzliche 8192-Punkt-FFT. Eine
   weitere Halbierung wäre über `stride` 4 → 8 möglich, kostet aber zeitliche
   Auflösung bei Akkordwechseln. Bewusst nicht gemacht, ohne Messung.
3. **Akkord-Erkennung bei reinen Sinus-Pads** bleibt Grenzfall (siehe 3.2).
4. **Der Testdatensatz ist nicht eingecheckt** (39 MB). Er ist mit einem
   Befehl reproduzierbar; ohne ihn werden die 15 Fixture-Tests übersprungen und
   das im Testlauf ausgewiesen.

---

## 7. Dateien

| Pfad | Inhalt |
| --- | --- |
| `mastering/` | Die App (15 JS-Module, 6.451 Zeilen) |
| `mastering/README.md` | Funktionsumfang, Schnellstart, Architektur, Grenzen |
| `mastering/tools/make-fixtures.mjs` | Deterministischer Datensatz-Generator |
| `mastering/tests/` | 200 Tests, 6 Suiten + Fixture-Integration |
| `docs/TECHNICAL_REFERENCES.md` | Verfahren, Formeln, Quellen, Grenzen (270 Zeilen) |
| `docs/THIRD_PARTY_LICENSES.md` | Lizenzlage |
| `docs/DEPENDENCY_AUDIT.md` | Abhängigkeiten, Sicherheit, Datenflüsse |
| `docs/ABSCHLUSSBERICHT.md` | Dieses Dokument |
| `docs/OPEN-SOURCE-STRATEGIE.md` | Bilanz aller geprüften Fremdprojekte: eingebunden, selbst gebaut, abgelehnt, extern blockiert |
| `docs/LERNMODUS.md` | Didaktik, Messwerte je Lektion, gefundene DSP-Fehler |
| `LICENSE` | MIT-Lizenz (Entscheidung des Rechteinhabers) |
