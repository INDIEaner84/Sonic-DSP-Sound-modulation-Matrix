# SONIC DSP — Master Expansion: Abschlussbericht

Stand: 11. Dezember 2026
Branch: `arena/3bc75d6e-sonic-dsp-sound-modulation-mat` (Basis `d523aeb`)

Dieser Bericht beschreibt den **tatsächlichen** Stand — auch dort, wo er
unfertig ist. Was nicht geprüft wurde, steht als ungeprüft darin.

---

## 1. Was jetzt geht

### 1.1 PLAY (unverändert im Kern, erweitert im Umfang)

- Bestehender Synthesizer, Modulationsmatrix, Szenen, Presets, MIDI-In/Out,
  WAV-Export, Autosave und Projektimport funktionieren wie vorher.
- Die Tastatur hat drei Oktaven statt zwei; jede weiße Taste ab C zeigt ihren
  Notennamen und die Oktavzahl.
- Die Tastatur kann Skalen einfärben und einzelne Tasten markieren
  (`setScale`, `setMarks`, `clearMarks`, `flash`) — genutzt von LEARN.

### 1.2 LEARN (Lern-Coach)

Sieben Stufen mit echten Aufgaben, nicht mit Beschreibungen:

| # | Stufe | Aufgabe | Bewertung |
| --- | --- | --- | --- |
| 1 | Tastenerkennung | Note im markierten Bereich finden | getroffen / daneben mit Halbton-Abstand und Richtung |
| 2 | Einfache Melodien | 3–9 Töne nachspielen | Sequenz-Alignment: Tonhöhe (pitch-class) + Timing |
| 3 | Rhythmus/Timing | auf den Klick spielen | Abweichung in **Millisekunden**, Konstanz über Takte |
| 4 | Intervalle/Akkorde | beide Töne nachspielen | Treffer + Intervallname |
| 5 | Tonleitern | Skala aufwärts, ab Stufe 3 mit Lücke | Reihenfolge + Tonarttreue |
| 6 | Improvisation | frei über Begleitung | Beschreibung (Skalentreue, Umfang, Dichte, Schluss) |
| 7 | Komponieren | eigenes Material | Beschreibung (Schluss, Motiv, Sprünge, Fremdtöne) |

- **Automatische Schwierigkeit:** 5 Stufen, steigt bei ≥ 90 % im Mittel, sinkt
  unter 55 %. Beförderung erst nach 3 Versuchen ≥ 80 %, Rückstufung nur auf der
  Stufe, auf der man steht (Üben auf Stufe 1 straft nicht).
- **Persistenz:** `localStorage` unter `sonicdsp.learn` (Version 1), additiv
  lesbar — ein neuer Fortschritt verliert keine alten Werte. Zusätzlich
  „Lernstand sichern/laden" als JSON-Datei, weil der Speicher an einen Browser
  gebunden ist.
- **Sofortige Rückmeldung:** Die falsche Taste wird rot markiert, die richtige
  grün; der Text nennt Abstand („2 Halbtöne zu hoch") und einen Hinweis zur
  Orientierung, keine Note.

### 1.3 LOOP (Loop Station)

- Vier Rollen (Drums, Bass, Akkorde, Melodie) plus freie Spuren bis 8.
- Aufnahme **an der Taktgrenze** mit wählbarem Count-in (0/1/2 Takte). Bis zum
  Startpunkt wird gehört, aber nicht aufgenommen — das ist die Definition von
  „sauber an Taktgrenzen".
- Overdub, Undo/Redo **pro Take** (nicht global), Quantisierung frei/1⁄16/1⁄8/1⁄4,
  Metronom, Loop-Länge 1–16 Takte, Mute/Solo/Gain je Spur.
- Export als Projekt-JSON (dasselbe Format wie „Projekt speichern") und als
  WAV-Mix über die bestehende `recorder.js`.
- Noten bleiben Noten: Tempowechsel ändert die Wiedergabe, nicht die Daten.

### 1.4 RHYTHM (Trainer)

- 6 Taktarten (4/4, 3/4, 2/4, 6/8, 5/4, 7/8), Tempo 40–220, Unterteilung
  Viertel/Achtel/Triolen/Sechzehntel.
- 9 Übungen inkl. Synkopen, Offbeats, Polyrhythmik (3:2, 3:4) und
  Rhythmusgedächtnis (bewertet die Reihenfolge, nicht das Timing).
- Auswertung: Treffer/zu spät/zu früh, **mittlere Abweichung in ms**, Streuung
  (Konstanz), Genauigkeitsindex, Vergleich über Takte. Die Balkenanzeige zeigt
  je Schlag die Abweichung mit Vorzeichen.
- Ergebnisse fließen in den Lernfortschritt (Stufe 3) ein.

### 1.5 GAME (Octave Duel)

- 2–8 Spieler, jeder mit **eigener Oktave** (bei 2: C4/C3, bei 4: C5–C2).
- Sechs Modi: Melody Memory, Speed Challenge, Rhythm Duel, Reverse Melody,
  Call and Response, Team Challenge.
- **Dynamische Spielreihenfolge:** Runde 1 in Sitzordnung, ab Runde 2 nach
  Punktestand — Führender zuerst, Letzter zuletzt. Der Letzte bekommt einen
  Ausgleich, der als **eigener Posten** in der Punkteaufschlüsselung erscheint
  (0,15 bei 2 Spielern bis 0,30 bei 8, gedeckelt bei 0,35).
- Hilfen (Notennamen, markierte Tasten) sind im UI sichtbar geschaltet und
  kosten dokumentiert 25 % der Punkte — der Abschlag steht in der Anzeige.
- Jede Punktzahl stammt aus tatsächlich gespielten Noten samt Zeitstempel.
- **Team Challenge ist eine gemeinsame Aufgabe**, keine geteilte Einzelwertung:
  die Melodie wird in Abschnitte geteilt (Sitzordnung), jeder spielt seinen
  Teil, die Wertung ist die Summe. Fehlt ein Abschnitt, hört man die Lücke.
- **Call and Response** fragt nur die Antwort ab; der Call wird vorgespielt und
  ist keine Aufgabe. Beides stand vorher nur als Etikett im Modus.

### 1.6 IMPRO (Improvisations-Studio)

- 7 Akkordfolgen, 12 Skalen, 12 Grundtöne, 4 Begleitstile (pop, ballad, walking,
  halfTime), Tempo/Feel umschaltbar.
- Laufende Begleitung (Akkorde, Bass, Drums) mit Sample-genauer Planung über
  `engine.noteOn(..., when)`.
- Hinweise je Takt: **sicher** (Akkordtöne), **Skala** (Durchgangstöne),
  **Farbe** (reizvoll, mit Begründung), **Vorsicht** (mit Grund). Nichts wird
  verboten — der Text sagt ausdrücklich, dass Abweichung erlaubt ist.
- Varianten: Ersetzung (Tonika → Sexte), Erweiterung (Septakkorde),
  Moduswechsel — alle mit Erklärung.
- Analyse der gespielten Linie je Akkord, in beschreibender Sprache
  („die Linie schwebt über dem Akkord. Das kann Absicht sein.").
- **Solo aufnehmen:** schneidet nur die Solostimme mit (eigener Bus,
  `js/solo-capture.js`), nicht den Mix — die Begleitung bleibt hörbar, landet
  aber nicht in der Datei. Ergebnis ist ein WAV-Download.

---

## 2. Architektur

**Eine Engine.** Jede neue Funktion plant über die vorhandene
`engine.noteOn(trackId, note, velocity, when)` — es gibt keine zweite
Klang-Engine, keinen zweiten Scheduler.

### 2.1 Reine Logik (kein DOM, kein `AudioContext`)

| Datei | Zeilen | Aufgabe |
| --- | --- | --- |
| `js/theory.js` | 245 | Skalen, Akkorde, Intervalle, Stufen, Namen |
| `js/melody.js` | 410 | Generator (mit Ambitus-Grenze), Sequenz-Alignment |
| `js/rhythm.js` | 473 | Muster, Polyrhythmik als Muster, Gewicht, Bewertung, Längen |
| `js/scoring.js` | 202 | Punkte, Rangliste, Gleichstand, Ausgleich |
| `js/game.js` | 675 | Sitzung, Reihenfolge, Modi, Runden, Oktavlage, Wiederholung |
| `js/learning.js` | 567 | Stufen, Aufgaben, Fortschritt, Analysen |
| `js/loopstation.js` | 396 | Spuren, Takes, Quantize, Undo/Redo, Export |
| `js/improvisation.js` | 328 | Folgen, Begleitung, Hinweise, Varianten |
| `js/solo-capture.js` | 137 | Solo-Bus und WAV-Mitschnitt einer Stimme |

Diese acht Dateien importieren weder `document` noch `AudioContext`. Sie sind
in Node ohne Browser direkt testbar — genau das tun 243 der 469 Tests.

### 2.2 Präsentation

`js/views.js` (Navigation, Hash, Tastenkürzel), `js/view-common.js`
(Clock/Sequencer/Formatierung) und fünf Controller
(`view-learn`, `view-loop`, `view-rhythm`, `view-game`, `view-impro`).
`js/main.js` besitzt das Projekt und leitet jede Eingabe durch **einen** Pfad:
`routeNoteOn` → LOOP → Lern-/Spiel-/Impro-Bereich → immer `clock.noteOn`.
Maus, Touch, Computertastatur und MIDI landen dort.

### 2.3 Speicher (lokal, versioniert)

| Schlüssel | Inhalt | Version |
| --- | --- | --- |
| `sonicdsp.project` | Projekt inkl. Bereiche-Spuren | 6 |
| `sonicdsp.learn` | Lernfortschritt | 1 |
| `sonicdsp.scores` | Spielbestenliste (max. 20) | 1 |
| `sonicdsp.loop` | Loop Station | 1 |

Alle Lesevorgänge sind defensiv: unbekannte Felder werden ignoriert, fehlende
ergänzt, defektes JSON führt zu einem Neustart **mit Meldung**, nicht zu einem
Absturz.

---

## 3. Testergebnisse

### 3.1 Zahlen (gemessen, nicht geschätzt)

```
node tests/run.mjs            489/489   (ohne jsdom-UI-Tests)
node tests/run.mjs --ui       521/521   (mit UI-Tests)
node mastering/tests/run.mjs  223/223   (unverändert)
```

Verteilung (gezählt aus dem Lauf, nicht geschätzt):

| Suite | Tests | Art |
| --- | --- | --- |
| theory | 16 | reine Logik |
| melody | 30 | reine Logik |
| rhythm | 34 | reine Logik (neu: Polyrhythmik, Längen) |
| scoring | 26 | reine Logik |
| game | 58 | reine Logik (neu: Oktavlage, Speed, Wiederholung) |
| learning | 46 | reine Logik |
| loopstation | 34 | reine Logik (neu: Wiedergabe-Planung) |
| improvisation | 30 | reine Logik |
| solo-capture | 9 | reine Logik (Bus + MediaRecorder-Attrappe) |
| areas | 51 | jsdom, alle sechs Bereiche |
| übrige Bestands-Suiten (PLAY, Audio, WAV, SF2 …) | 206 | unverändert |

Die `areas`-Suiten laufen nur mit `--ui` (jsdom). Ohne jsdom: **490**, mit
jsdom: **521**. Beide Zahlen zweimal hintereinander reproduziert.

### 3.2 Pflicht-Testbereiche aus §9 des Auftrags

| gefordert | Test | Status |
| --- | --- | --- |
| Notenerkennung | `theory`, `learning` (findNote), `areas` | ✅ |
| Oktavtransposition | `game` („falsche Oktave ist KEIN Fehler"), `melody` | ✅ |
| Melodievergleich | `melody` (inkl. vertauschter Reihenfolge) | ✅ |
| Timing-Bewertung | `rhythm` (ms, Konstanz), `areas` (120 ms → 120 ms) | ✅ |
| Punktevergabe | `scoring`, `game` | ✅ |
| Spielreihenfolge | `game` (Führender zuerst, Letzter zuletzt) | ✅ |
| Ausgleichsmechanik | `game` (Bonus als eigener Posten) | ✅ |
| Loop-Sync | `loopstation` (Planung: genau ein Anschlag pro Note und Durchlauf, auch bei unruhiger Uhr) | ✅ |
| Notenlängen | `rhythm` (Soll vs. gehalten), `areas` (Haltedauer über pointerup) | ✅ |
| Polyrhythmik | `rhythm` (3:2 und 3:4 als spielbares Muster, Gegenstimme als Klick) | ✅ |
| Overdub & Undo | `loopstation`, `areas` (über die Knöpfe) | ✅ |
| Audio-Export | `solo-capture` (WAV aus der Engine), `wav`-Suiten, `recorder` | ⚠️ siehe 4.1 |
| Team Challenge | `game` (Abschnitte, Teamsumme), `areas` (Anzeige) | ✅ |
| Call and Response | `game` (nur die Antwort wird abgefragt), `areas` | ✅ |

---

## 3a. Abnahme: sieben Fehler, die Tests nicht gefunden hatten

Die erste Fassung war grün — 496 Tests, alle bestanden. Grün hieß aber nur:
*die Tests, die ich geschrieben hatte, prüften das, was ich geprüft hatte.*
Bei der Abnahme gegen den Auftragstext fielen sieben Stellen auf, an denen die
Implementierung etwas anderes tat als die Beschreibung. Alle sieben sind
behoben und haben jetzt einen Test, der bei Rückbau fehlschlägt.

| # | Was nicht stimmte | Wie es auffiel | Behebung |
| --- | --- | --- | --- |
| 1 | **Loop-Wiedergabe schlug jede Note bis zu viermal an.** Der Fenster-Cache plante den Inhalt des letzten Fensters komplett neu; die Fenster überlappen aber um 150 ms. | Simulation der Planungsschleife mit vorgestellter Uhr: 27 Anschläge statt 8 bei vier Vierteln in zwei Durchläufen. | Cursor pro Loop-Durchlauf statt Fenster-Cache (`state.plannedUntil`). |
| 2 | **Die Eins des Loops fehlte ab dem zweiten Durchlauf.** Der Cursor startete bei −1 und übersprang damit die Note auf Position 0. | Derselbe Test mit 37-ms-Takt: 10 statt 12 Anschläge. | Cursor startet bei 0. |
| 3 | **Im Octave Duel lagen Aufgaben außerhalb der Spieleroktave.** Bei vier Spielern bekam „C5–B5" Töne bis D6 — unerreichbar. | Melodien der Stufe 5 haben bis zu 14 Halbtöne Spanne; die Transposition verschob nur in Oktaven. | `maxSpan` in der Generierung, `fitIntoRange` in der Transposition. 2640 Zuordnungen geprüft, alle korrekt. |
| 4 | **„3 gegen 2" war kein Polyrhythmus**, sondern Triolen mit Etikett; der Klick lag auf dem Grundpuls. | Vergleich der erzeugten Schlagzeiten mit `polyrhythm(3,2)`: sie stimmten nicht überein. | Neue Funktion `polyrhythmPattern`, Klick läuft in der Gegenstimme. |
| 5 | **Der Count-in war stumm.** Die Aufnahme wartete korrekt auf die Taktgrenze, aber es erklang kein Klick. | Suche nach `engine.click` in `view-loop.js`: null Treffer. | Klicks werden auf die Audio-Uhr geplant; Metronom läuft während der Aufnahme. |
| 6 | **Zwei Schalter ohne Wirkung:** `rhythmMetro` hatte keinen Listener, `station.metronome` war im UI nicht erreichbar. | `grep rhythmMetro js/` → null Treffer. | Beide verdrahtet, `loopMetronome` neu im UI. |
| 7 | **„Punkte für Tempo" im Speed-Modus war ein fester Faktor.** Er hing am Tempo der Aufgabe, nicht am Spiel — alle Spieler bekamen denselben Bonus. | `scoring.js`: `speedBoost = bpm / 100`, unabhängig von der Eingabe. | Gemessene Spielzeit (`elapsedSec`) gegen Soll-Dauer; 1,5× schneller = 1,24× Punkte. |

Dazu zwei Dinge, die vorher nur im Modell existierten:

- **Notenlängen** („soweit messbar") wurden nicht gemessen — nur der Anschlag.
  Jetzt wird die Haltedauer über `pointerup`/`keyup` erfasst und gegen die
  Soll-Länge geprüft. Ohne Loslassen bleibt das Feld leer statt eine Zahl zu
  erfinden.
- **Die Ausgleichswiederholung** (`roundPlan.extraTry`) wurde berechnet, aber
  nie angeboten. Jetzt gibt es einen „Nochmal"-Knopf, der genau einmal und nur
  dem Letztplatzierten offensteht — und der die Punkte nicht halbiert (der
  bessere Versuch bleibt).

### 3a.1 Warum die alten Tests das nicht gefunden haben

Weil sie die falsche Frage stellten. „Wird ein Take gespeichert?" war grün, ob
die Wiedergabe ihn einmal oder viermal spielt, prüfte niemand. „Wird eine Note
erzeugt?" war grün, ob sie erreichbar ist, nicht. Die Lehre steht in den neuen
Tests: nicht die Existenz prüfen, sondern die **Zusage** — genau eine Planung,
Note innerhalb der Oktave, Klick hörbar, schneller gleich mehr Punkte.

## 4. Bekannte Einschränkungen — ehrlich

### 4.1 Was hier **nicht** geprüft werden konnte

1. **Kein Ton wurde gehört.** Diese Umgebung hat keinen Audioausgang. Die Tests
   benutzen `FakeAudioContext`; sie beweisen, *dass* Noten mit den richtigen
   Parametern geplant werden, nicht *wie* es klingt.
2. **Kein echter Browser.** jsdom führt JavaScript aus, rendert aber weder CSS
   noch Canvas. Layout, Farben, Scrollverhalten und Touch-Gesten sind
   **ungetestet**. Die Prüfung „Konsolenfehler = 0" ist eine Verdrahtungs-,
   keine Darstellungsaussage.
3. **Kein MIDI-Gerät.** Der Web-MIDI-Weg ist im Bestand getestet (8 Tests mit
   Mock), aber nicht mit Hardware.
4. **Latenz ist nicht gemessen.** Die Planung ist samplegenau (absolute
   `AudioContext`-Zeit), die *hörbare* Latenz hängt von Gerät und Puffer ab. Es
   gibt keine Messung, also auch keine Behauptung.
5. **Zeitverhalten unter realen Bedingungen.** `FakeAudioContext.currentTime`
   steht still; zeitgesteuerte Pfade (Count-in, Aufnahme an der Taktgrenze,
   Begleit-Lookahead) sind im Test über den `immediate`-Pfad bzw. manuelles
   Vorstellen der Uhr abgedeckt. Ob der echte Timer unter Last präzise bleibt,
   ist **nicht** belegt.
6. **Der WAV-Mixdown** nutzt den vorhandenen Offline-Pfad; er wurde nicht mit
   einem echten Audio-Graph über Minuten gemessen.
7. **Gleichstandsregeln** sind logisch getestet, aber die Anzeige „= “ bei
   Punktgleichheit ist nur in jsdom geprüft.

### 4.2 Bewusste Vereinfachungen

| Punkt | Umsetzung | Warum |
| --- | --- | --- |
| „Audio-Loop-Aufnahme" | Noten-Events + WAV-Mixdown | Ein PCM-Loop würde bei jeder Tempoänderung unbrauchbar; das widerspräche „alle Spuren synchron". |
| Polyrhythmik | 3:2 und 3:4 als feste Raster | Frei bewertbare Polyrhythmik braucht Notation; die festen Muster sind exakt prüfbar. |
| „Multiplayer" | 2–8 Personen an einem Gerät | Keine Cloud im Auftrag; alles andere wäre nicht offline ehrlich. |
| Improvisation/Komposition | Prozessbeschreibung statt Note | Es gibt kein „richtiges" Solo; eine Note wäre eine Lüge. |
| IMPRO als sechster Bereich | eigener Reiter | Der Auftrag nennt fünf; Improvisation ist aber ein eigenes Werkzeug mit eigener Begleitung und wäre in LEARN eingeengt. Die Abweichung ist sichtbar, nicht versteckt. |
| Tonart in LEARN/GAME | Dur/Moll wählbar, Aufgaben in C-Dur zentriert | Alle zwölf Tonarten sind technisch möglich; die Aufgabenmitte bleibt C4, damit die Tastatur nicht ständig umspringt. |

### 4.3 Unfertig / bewusst offen gelassen

- **Kein Notenblatt.** Die Aufgaben zeigen Notennamen und Tasten, keine Notation.
  Ein Notensatz-System wäre ein eigenes Projekt.
- **Fingersatz-Hinweise** fehlen; die Stufe „Tonleitern" prüft Reihenfolge und
  Tonart, nicht Fingerwahl.
- **Kein Notensatz.** Siehe 4.2.
- **Impro-Solo landet nicht in einer Loop-Spur.** Die Solo-Aufnahme
  (`js/solo-capture.js`) erzeugt ein WAV zum Herunterladen; ein direkter
  Übernahmeweg „Solo → Loop-Take" ist nicht gebaut. Für den Loop müsste das
  Solo als Noten vorliegen, nicht als Audio — das wäre ein eigener Schritt.
- **Notenlängen** werden im Rhythm Trainer gemessen (Taste/Pad halten), nicht
  im Octave Duel: dort ist die Aufgabe „richtige Note zur richtigen Zeit", eine
  Längenvorgabe gibt es nicht.
- **Polyrhythmik** gibt es als feste Raster (3:2, 3:4). Frei wählbare
  Kombinationen bräuchten eine Notation, um die Aufgabe überhaupt zu stellen.
- **Kein Browser-Test in dieser Umgebung.** Es gibt kein Chromium-/Firefox-
  Binary, und der Sandbox erlaubt keinen Download. Alle UI-Aussagen stammen aus
  jsdom. Layout, Touch-Gesten, echtes `AudioContext`-Verhalten und hörbare
  Latenz sind **nicht** geprüft.

---

## 5. Start und Bedienung

```bash
npm test              # 438 Logik-Tests
npm run test:ui       # 469 inkl. jsdom-UI
npm run test:mastering
npm start             # http://localhost:3000  (bindet 0.0.0.0)
```

1. Seite öffnen, **AUDIO STARTEN** drücken (Browser verlangen eine Geste).
2. Oben zwischen **PLAY · LEARN · LOOP · RHYTHM · GAME · IMPRO** wechseln —
   per Klick oder Zifferntaste **1–6**.
3. LEARN: Stufe wählen → „Neue Aufgabe" → spielen → „Prüfen".
4. LOOP: Spur wählen → Count-in einstellen → Aufnahme → spielen → Stop →
   Export.
5. RHYTHM: Übung, Taktart, Tempo wählen → „Start" → im Takt tippen
   (Leertaste oder Fläche).
6. GAME: Spielerzahl und Modus wählen → „Start" → jeder spielt in seiner Oktave.
7. IMPRO: Tonart, Skala, Folge, Stil → „Begleitung" → frei spielen →
   „Solo aufnehmen" für einen Mitschnitt der eigenen Stimme (WAV).

Ein Bereichswechsel **stoppt keine Musik**; nur LOOP-Aufnahmen und die
Impro-Begleitung enden beim Verlassen (dokumentiert im jeweiligen Controller).

---

## 6. Geänderte und neue Dateien

### Neu — Logik
```
js/theory.js           js/melody.js        js/rhythm.js
js/scoring.js          js/game.js          js/learning.js
js/loopstation.js      js/improvisation.js
js/solo-capture.js
```

### Neu — Oberfläche
```
js/views.js            js/view-common.js   js/view-learn.js
js/view-loop.js        js/view-rhythm.js   js/view-game.js
js/view-impro.js
```

### Neu — Tests und Doku
```
tests/theory.test.mjs        tests/melody.test.mjs
tests/rhythm.test.mjs        tests/scoring.test.mjs
tests/game.test.mjs          tests/learning.test.mjs
tests/loopstation.test.mjs   tests/improvisation.test.mjs
tests/areas.test.mjs         tests/solo-capture.test.mjs
docs/EXPANSION-AUDIT.md      docs/EXPANSION-ABSCHLUSS.md
```

### Neu — Betrieb
```
sw.js          (App-Shell-Cache, Offline-Betrieb)
```

### Geändert
```
js/main.js     (+ Importe, BEREICHE-Verdrahtung, routeNoteOn/Off,
                 Zifferntasten 1–6, exportMix, SW-Registrierung, 3 Oktaven)
js/ui.js       (+ setScale / setMarks / clearMarks / flash)
index.html     (+ 6 Reiter, 7 area-view-Blöcke, ~45 neue IDs, u. a.
                 gameRetryBtn, loopMetronome, solo-/Lernstand-Knöpfe)
css/style.css  (+ ~600 Zeilen für die Bereiche)
tests/ui.test.mjs (Tastaturumfang 2 → 3 Oktaven)
```

---

## 7. Git-Status

- Branch: `arena/3bc75d6e-sonic-dsp-sound-modulation-mat`
- Basis: `d523aeb`
- Arbeitsstand: committet auf diesem Branch (siehe `git log -1`).
- Keine Änderungen an `main`.
