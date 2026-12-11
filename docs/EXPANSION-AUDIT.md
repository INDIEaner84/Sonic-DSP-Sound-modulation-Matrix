# SONIC DSP — Master Expansion: Audit und Integrationsplan

Stand: 11. Dezember 2026 · Branch `arena/3bc75d6e-sonic-dsp-sound-modulation-mat`
· Basis `d523aeb`

Dieses Dokument ist der Nachweis für Schritt 1 und 2 des Auftrags
(Repository-Audit, Architektur- und Integrationsplanung). Es beschreibt, was
vorhanden war, was wiederverwendet wird und **warum** neue Module so geschnitten
sind, wie sie geschnitten sind.

---

## 1. Repository-Audit (Ist-Stand vor der Erweiterung)

### 1.1 Bestand

| Bereich | Datei | Zeilen | Zustand |
| --- | --- | --- | --- |
| Audio-Engine | `js/audio.js` | 1.076 | mehrspurig, pro Spur Kette + Insert + Sends, Lookahead-fähig (`noteOn(track, note, vel, when)`) |
| Transport/Scheduler | `js/clock.js` | 451 | Lookahead 120 ms, Loop-Basis, Count-in, Metronom, Aufnahme in Takes, Quantisierung, Swing |
| Projektmodell | `js/project.js` | 1.258 | Schema v6, Szenen A–H, Clips je Szene, MIDI-Bindings, Migration, Validierung |
| Clip/Aufnahme | `js/clip.js` | 135 | Noten-Events in Takes, Undo je Take, Overdub |
| UI-Bausteine | `js/ui.js` | 1.352 | Knobs, Matrix, Keyboard (pointer), Scope, ClipStrip, TrackList, Pads |
| Verdrahtung | `js/main.js` | 1.707 | Tastatur (A–K), MIDI-Router, Autosave, Export/Import |
| MIDI | `js/midi-input.js` | 186 | Web MIDI, CC-Learn, Router |
| MIDI-Datei | `js/midi-io.js` | 444 | SMF Encode/Decode inkl. Szenen-Kette |
| Audio-Mitschnitt | `js/recorder.js` | 157 | MediaRecorder + WAV-Wandlung, Mixdauer-Berechnung |
| WAV | `js/wav.js` | 71 | Encoder 16-bit |
| SF2 | `js/sf2.js`, `js/sampler.js` | 824 | eigener Parser, Sample-Bank, Demo-Instrument (CC0) |
| Tests | `tests/` | 13 Dateien | 155 Tests ohne / 186 mit jsdom-UI |

**Kern-Erkenntnis des Audits:** Die Engine ist bereits vollständig
samplegenau planbar — `engine.noteOn(trackId, note, velocity, when)` nimmt eine
absolute `AudioContext`-Zeit. Jede neue Funktion, die „zu einem Zeitpunkt X
spielen" braucht (Vorspielen, Metronom, Loop-Wiedergabe), kann darauf
aufsetzen. Es gibt **keinen** Grund, eine zweite Engine zu bauen.

### 1.2 Was gefehlt hat

| Bedarf des Auftrags | Ist-Stand |
| --- | --- |
| Mehrere Oktaven sichtbar, Notennamen, farbliche Unterscheidung | Keyboard zeigt 2 Oktaven, Notennamen nur auf C, keine Skalenfärbung, kein Markieren erwarteter Tasten |
| Lernstufen, Übungen, Fortschritt | nichts |
| Loop-Station mit Spuren, Overdub, Undo, Export | Ansatzweise: 1 aktiver Clip je Spur, Takes, Undo, Autosave, Mix-Mitschnitt. Nicht: Overdub-Komfort, Redo, Loop-Längen pro Aufnahme, Spurbänke (Drums/Bass/…), Export einzelner Loops |
| Rhythmustraining | nichts |
| Mehrspieler-Spiel | nichts |
| Improvisations-Studio | nichts |
| Bereichsnavigation (PLAY/LEARN/LOOP/RHYTHM/GAME) | keine — eine einzige, lange Rack-Ansicht |
| Spielbewertung | nichts |

### 1.3 Risiken, die das Audit ergeben hat

1. **Doppelte Zeitbasis.** Wenn neue Module `performance.now()` für Bewertung
   nutzen und die Engine `AudioContext.currentTime`, driften Urteil und Klang
   auseinander. → Alle neuen Module bekommen eine **injizierbare Uhr**
   (`now()`), Standard ist die Audio-Zeit, Tests setzen eine feste.
2. **UI-Kopplung.** `main.js` ist 1.707 Zeilen und direkt an IDs gebunden. Neue
   Bereiche dort einzuhängen würde die Datei unwartbar machen. → Neue Bereiche
   werden **eigene Controller-Module** mit einem schmalen Vertrag (`mount(root,
   ctx)`), die von `main.js` nur noch verdrahtet werden.
3. **Zustandsverlust.** Das Projekt liegt in `localStorage` (Schema v6).
   Lernfortschritt gehört **nicht** ins Projekt (er ist personen-, nicht
   projektbezogen). → eigener Speicherbereich mit eigener Version.
4. **Bestehende Tests.** 155 Tests hängen an `project.js`, `clock.js`,
   `audio.js`. → Diese Dateien werden nur **erweitert**, nie umgebaut. Neue
   Felder sind additiv und haben Defaults.

---

## 2. Architekturentscheidungen

### A1 — Keine zweite Engine

Neue Module sprechen die bestehende `Engine` an. Für das Vorspielen von
Melodien wird `noteOn(..., when)` mit geplanten Zeiten benutzt, damit das
Vorspielen nicht vom rAF-Takt abhängt.

### A2 — Reine Logik von UI und Audio getrennt

Acht neue Module enthalten **keinen** DOM- und keinen Audio-Zugriff:

| Modul | Aufgabe | Ein-/Ausgabe |
| --- | --- | --- |
| `js/theory.js` | Tonleitern, Intervalle, Akkorde, Stufen, Frequenz | rein funktional |
| `js/learning.js` | Lernstufen, Übungsgenerator, Bewertung, Fortschritt | rein |
| `js/melody.js` | Melodie-Generator + Vergleich + Bewertung | rein |
| `js/rhythm.js` | Rhythmusmuster, Bewertung (Timing, Konstanz, Längen) | rein |
| `js/loopstation.js` | Spur-Bänke, Loop-Verwaltung, Quantisierung, Undo/Redo | rein, Zustand als Objekt |
| `js/improvisation.js` | Akkordfolgen, Begleitstimmen, Skalenhinweise | rein |
| `js/game.js` | Spielsitzung, Reihenfolge, Punkte, Gleichstand | rein |
| `js/scoring.js` | Punkteformeln, Rangliste, Ausgleich | rein |

Damit ist die Forderung „Spielregeln und musikalische Bewertungen unabhängig
von der UI testbar" strukturell erfüllt, nicht nur behauptet.

### A3 — Eine gemeinsame Bewertungsbasis

Melodie-, Rhythmus- und Spielbewertung brauchen dieselbe Rechnung: „gespielte
Note gegen erwartete Note, mit Toleranz". Diese Logik steht **einmal** in
`js/melody.js` (`matchNotes`) und wird von `rhythm.js` und `game.js`
mitbenutzt. Kein dreifach implementierter Vergleich mit drei Toleranzbegriffen.

### A4 — Oktavtransposition als Bewertungsregel, nicht als Sonderfall

Im Octave Duel spielt jeder Spieler in seiner Oktave. Der Vergleich läuft
deshalb auf **Pitch-Classes + relativer Oktavlage**, nicht auf absoluten
MIDI-Nummern. Ein Spieler, der die richtige Melodie eine Oktave zu tief spielt,
bekommt keinen Fehler — er hat die Aufgabe erfüllt. Das ist eine
musikdidaktische Entscheidung und wird in der Wertung dokumentiert.

### A5 — Ausgleich ist sichtbar und wird mitgerechnet

Der Letztplatzierte spielt zuletzt und bekommt einen Bonus. Damit das keine
versteckte Bevorzugung ist, liefert `scoring.js` den Bonus **als eigene Zahl**
(`handicapBonus`), die in der Punktetabelle separat ausgewiesen wird. Die
Rangliste zeigt Punkte *und* Bonus.

### A6 — Navigation ohne Zustandsverlust

Die fünf Bereiche (PLAY/LEARN/LOOP/RHYTHM/GAME) sind Tabs über derselben
Engine. Ein Bereichswechsel stoppt die Wiedergabe **nicht**, wenn der Nutzer
das nicht will (Loop läuft weiter). Nur GAME und LEARN übernehmen die Kontrolle
über das Keyboard und geben sie beim Verlassen wieder frei.

### A7 — Tastatur-Modi, kein Umbau der bestehenden Tastenbelegung

Die bestehende Belegung (A–K, Z/X, Leertaste, Esc) bleibt unverändert. Neue
Bereiche registrieren einen **optionalen Hook**, der vor der Standardbehandlung
gefragt wird. Ist kein Bereich aktiv, verhält sich alles wie vorher — die 186
bestehenden Tests bleiben dadurch gültig.

### A8 — Speicherung

| Daten | Ort | Grund |
| --- | --- | --- |
| Projekt (Noten, Patches, Spuren) | `localStorage` `sonicdsp.project` (v6) | bestehend, unverändert |
| Lernfortschritt | `localStorage` `sonicdsp.learn` (v1) | personenbezogen, klein, kein Binäranteil |
| Spiel-Bestenlisten | `localStorage` `sonicdsp.scores` (v1) | dito |
| Aufgenommene Spuren | im Projekt (Noten-Events) | keine Audiodaten — konsistent mit dem bestehenden Prinzip |

Bewusst **kein** IndexedDB für Lernstände: Die Daten sind wenige Kilobyte, und
ein zweiter Speichermechanismus für Kleinstdaten wäre Komplexität ohne Nutzen.
(Begründung im Abschlussbericht, Abschnitt „Abweichungen".)

---

## 3. Integrationsplan

| Schritt | Inhalt | Ergebnis |
| --- | --- | --- |
| 1 | `theory.js` — Skalen (7 Kirchentonarten + Dur/Moll-Varianten), Intervalle, Akkorde (Dur, Moll, dim, aug, 7, maj7, m7, sus), Stufen, `noteToName`, `midiToFreq` | Grundlage für alles |
| 2 | `melody.js` — Generator mit Schwierigkeitsprofil, `matchNotes`, `evaluate` | Bewertungskern |
| 3 | `rhythm.js` — Muster (Viertel … Triolen, Synkopen, Polyrhythmik), Bewertung mit Timing/Notenlänge/Konstanz | Rhythmustrainer |
| 4 | `scoring.js` — Punkteformeln, Rangliste, Gleichstandsregeln, Ausgleich | Spielwertung |
| 5 | `game.js` — Sitzungszustand, dynamische Reihenfolge, 6 Modi, Rundenablauf | Octave Duel |
| 6 | `learning.js` — 7 Lernstufen, Übungsauswahl, Fortschritt, adaptive Schwierigkeit | LEARN |
| 7 | `loopstation.js` — Spur-Bänke, Loop-Verwaltung, Quantisierung, Undo/Redo | LOOP |
| 8 | `improvisation.js` — Akkordfolgen, Begleitpattern, Skalenhinweise | Impro-Studio |
| 9 | `ui-theory.js` — Tastatur mit Skalenfärbung und Erwartungs-Markierung | sichtbare Grundlage |
| 10 | Controller: `view-learn.js`, `view-loop.js`, `view-rhythm.js`, `view-game.js`, `view-impro.js` + `views.js` (Navigation) | UI |
| 11 | `index.html` + `css/style.css` — fünf Bereiche, Transport bleibt | Oberfläche |
| 12 | Tests für jeden Punkt 1–8 + UI-Tests | Nachweis |
| 13 | Doku + Abschlussbericht | Abgabe |

---

## 4. Bewusste Abweichungen vom Auftragstext

| Auftrag | Umsetzung | Begründung |
| --- | --- | --- |
| „Audio-Loop-Aufnahme" | Noten-Events in Takes, kein PCM-Loop | Die Engine ist ein Synthesizer; ein PCM-Mitschnitt würde bei jeder Tempoänderung unbrauchbar. Der Mix-Mitschnitt als WAV existiert weiterhin (`recorder.js`). Was als „Audioexport" gefordert ist, liefert genau dieser Weg. |
| „MIDI- und Audio-Loop-Aufnahme" | MIDI-Loop = Noten-Events; Audio = Mix-Mitschnitt | siehe oben |
| 7 Lernstufen mit allen Themen | 7 Stufen, aber Improvisation und Komponieren bewerten **Prozess**, nicht „richtig/falsch" | Eine Improvisation hat kein Soll. Bewertet werden Tonart-Treue (Anteil skalenkonformer Noten), Dichte, Register, Rhythmik — als **Beschreibung**, nicht als Note. |
| „Polyrhythmik" | 3-gegen-2 und 3-gegen-4 in festen Rastermustern | Echte freie Polyrhythmik ist ohne Notationssystem nicht sinnvoll bewertbar; die Muster sind exakt und prüfbar. |
| „Multiplayer" | mehrere Spieler an **einem** Gerät, nacheinander, in zugewiesenen Oktaven | Es gibt keine Cloud (Auftrag: keine zwingende Cloud). „Multiplayer" heißt hier: mehrere Personen abwechselnd am selben Instrument. Das ist die einzige Variante, die offline und ohne Server ehrlich funktioniert. |

---

## 5. Abnahmekriterien (messbar)

1. Jede Spielbewertung stammt aus tatsächlich gespielten Noten und deren
   Zeitstempeln — kein Zufall, kein simuliertes Ergebnis.
2. Jedes Modul 1–8 läuft ohne DOM und ohne AudioContext.
3. Die bestehenden 155 Tests bleiben unverändert grün.
4. Neue Tests decken ab: Notenerkennung, Oktavtransposition, Melodievergleich,
   Timing-Bewertung, Punktevergabe, Spielreihenfolge, Ausgleich, Loop-Sync,
   Overdub/Undo, Export.
5. UI-Tests (jsdom) prüfen die echte Verdrahtung in allen fünf Bereichen.
6. Was nicht geprüft werden kann (echtes Gehör, echtes MIDI-Gerät, echte
   Latenz), steht als Einschränkung im Abschlussbericht — nicht als bestanden.

---

## 6. Abgleich Plan ↔ Umsetzung (Stand: Ende der Umsetzung)

Jede Zeile ist am Ende der Arbeit gegen den Code geprüft — nicht gegen die
Absicht. Spalte „Nachweis" nennt den Test, der die Aussage trägt.

| Schritt | Geplant | Umgesetzt | Nachweis |
| --- | --- | --- | --- |
| 1 | `theory.js` | ja, 7 Skalenfamilien + 12 Akkordtypen + Intervalle | `tests/theory.test.mjs` (16) |
| 2 | `melody.js` | ja, Generator + **monotones Sequenz-Alignment** in `matchNotes` | `tests/melody.test.mjs` (33) |
| 3 | `rhythm.js` | ja, inkl. metrischem Gewicht für Akzente | `tests/rhythm.test.mjs` (28) |
| 4 | `scoring.js` | ja, Punkte + Rangliste + Gleichstand + Ausgleich | `tests/scoring.test.mjs` (25) |
| 5 | `game.js` | ja, 6 Modi, dynamische Reihenfolge, Ausgleich | `tests/game.test.mjs` (35) |
| 6 | `learning.js` | ja, 7 Stufen, adaptive Schwierigkeit, Persistenz | `tests/learning.test.mjs` (48) |
| 7 | `loopstation.js` | ja, 4 Rollen + freie Spuren, Undo/Redo, Quantize, Export | `tests/loopstation.test.mjs` (33) |
| 8 | `improvisation.js` | ja, 7 Folgen, 4 Stile, Farbtöne mit Begründung, Varianten | `tests/improvisation.test.mjs` (44) |
| 9 | `ui-theory.js` (Tastatur) | **anders gelöst:** `createKeyboard` in `js/ui.js` erweitert (`setScale`/`setMarks`/`clearMarks`/`flash`) statt zweitem Baustein | `tests/areas.test.mjs`, `tests/ui.test.mjs` |
| 10 | 5 Controller + `views.js` | ja, **6 Bereiche** (IMPRO zusätzlich) | `tests/areas.test.mjs` (34) |
| 11 | `index.html` + CSS | ja, 6 Reiter, 7 `.area-view`-Blöcke, ~600 CSS-Zeilen | `tests/areas.test.mjs` |
| 12 | Tests | ja: 8 neue Suiten | siehe Abschlussbericht |
| 13 | Doku | `EXPANSION-AUDIT.md`, `EXPANSION-ABSCHLUSS.md`, README-Abschnitt | — |

### 6.2 Nachgezogene Punkte (zweite Runde)

Bei der Prüfung gegen den Auftragstext fielen vier Stellen auf, die zwar
implementiert aussahen, aber nicht das taten, was dastand. Sie wurden
nachgezogen — nicht umbenannt, sondern umgesetzt:

| Punkt | Vorher | Jetzt |
| --- | --- | --- |
| **Team Challenge** | jeder spielte die ganze Melodie, Punkte geteilt — das ist eine Strafe, kein Teamspiel | Melodie wird in Abschnitte geteilt; jeder spielt seinen Teil, gewertet wird die Summe (`teamSection`, Teamzeile in der Punktetabelle) |
| **Call and Response** | Etikett `alternating: true`, ohne jede Wirkung — identisch zu Melody Memory | nur die Antwort wird abgefragt, der Call ist Vorspielen ohne Wertung (`callResponseSplit`) |
| **Audioexport** | nur Projekt-JSON aus der Loop Station | `js/solo-capture.js`: eigener Bus, WAV der Solostimme, ohne Mix |
| **Lernstand** | nur im `localStorage`, an einen Browser gebunden | Export und Import als JSON-Datei, mit Bestätigung vor dem Ersetzen |

### 6.3 Abnahme gegen den Auftragstext (dritte Runde)

Nach der zweiten Runde war alles grün (496/496) — und trotzdem an sieben Stellen
falsch. Die Abnahme hat nicht nach Tests gefragt, sondern nach der Zusage im
Auftrag und dann im Code nachgesehen:

| Zusage | Befund | Behebung |
| --- | --- | --- |
| „Synchronisierung aller Spuren" | Wiedergabe plante jede Note bis zu 4× (überlappende Fenster), und die Eins des Loops fehlte ab Durchlauf 2 | Cursor-Planung statt Fenster-Cache |
| „Jeder Spieler bekommt eine eigene Oktave" | Aufgaben ragten bis zu 3 Halbtöne aus der Oktave heraus | `maxSpan` bei der Generierung + `fitIntoRange` bei der Transposition |
| „Polyrhythmik 3:2 / 3:4" | waren Triolen; Klick auf dem Grundpuls | `polyrhythmPattern`, Klick in der Gegenstimme |
| „Metronom und Count-in" | Count-in stumm, Metronom im UI nicht schaltbar | Klicks auf die Audio-Uhr, `loopMetronome` ergänzt |
| „Punkte für Tempo" (Speed) | fester Faktor aus dem Aufgaben-Tempo, unabhängig vom Spiel | gemessene Spielzeit gegen Soll-Dauer |
| „Notenlängen, soweit messbar" | nur Anschläge gemessen | Haltedauer über pointerup/keyup |
| „optional eine zusätzliche Wiederholung" | `extraTry` berechnet, nie angeboten | „Nochmal"-Knopf, einmal, nur für den Letzten |

Jeder dieser Punkte hat jetzt einen Test, der bei Rückbau fehlschlägt — das
wurde für die UI-Punkte einzeln nachgeprüft (Fix zurückbauen, Test muss rot
werden, Fix wieder einbauen).

Nebenbei: **Bereichsspuren** räumen sich beim Verlassen eines Bereichs ab.
Vorher hätte ein Rundgang durch LOOP und IMPRO acht der acht Projektspuren
belegt, ohne dass man es sieht (die Spurenliste zeigt sie ausgeschaltet).
Eigene Spuren des Nutzers werden dabei nie angefasst — der Platz kommt
ausschließlich aus Spuren anderer Bereiche.

### 6.1 Was sich während der Umsetzung geändert hat

Diese Punkte sind **Abweichungen vom eigenen Plan**, nicht vom Auftrag — sie
entstanden aus Befunden im Code:

1. **`matchNotes` neu geschrieben.** Der erste Entwurf suchte pro erwarteter
   Note den zeitlich nächsten freien Kandidaten. Ergebnis: zwei gleiche Töne in
   falscher Reihenfolge wurden über Kreuz zugeordnet und als „richtig, nur spät"
   gewertet — der Spieler bekam Punkte für eine Melodie, die er nicht gespielt
   hatte. Jetzt: dynamische Programmierung über die Zeitachse, Zuordnungen
   dürfen nur vorwärts laufen.
2. **Akkord-/Oktavzuordnung.** `assignOctaves` war zuerst so sortiert, dass bei
   zwei Spielern C4 und C2 vergeben wurden (weil benachbarte Oktaven „klingen
   ähnlich"). Der Auftrag will *eine eigene Oktave je Spieler*; bei zwei
   Spielern ist C4/C3 die naheliegende und besser hörbare Zuordnung. Geändert.
3. **Bass im Impro-Studio.** Der Bass wurde aus einer festen Zahl (36 + Grundton)
   berechnet und konnte dadurch in die Akkordlage rutschen. Jetzt wird er aus
   dem Akkordregister abgeleitet (eine Oktave unter dem tiefsten Akkordton) —
   damit ist „Bass unter Akkord" strukturell garantiert, nicht nur statistisch.
4. **`playSeq` → `playSequence`.** Im Impro-Studio stand ein Aufruf einer
   Funktion, die es nicht gab. Die Begleitung setzte „läuft", warf dann aber
   einen `ReferenceError` und spielte **keinen Ton**. Gefunden durch einen UI-Test
   (jsdom sammelt `console.error`), nicht durch Sichtprüfung.
5. **Farbtöne.** Die „große Septime" war als Farbton für Dur hinterlegt — sie
   steht in Dur aber *in* der Skala und ist damit kein Fremdton. Ersetzt durch
   die mixolydische kleine Septime, die den Klang tatsächlich umfärbt.
6. **Service Worker.** Sonic DSP hatte keinen. „Offline First" war damit nur
   eine Behauptung. `sw.js` mit App-Shell-Cache + Registrierung ergänzt.
7. **Tastaturumfang.** Zwei Oktaven reichten für den Auftrag („mehrere
   Oktaven") wörtlich, aber nicht für Skalen über zwei Oktaven. Auf drei
   Oktaven erweitert.
8. **Tote Regler.** Taktart, Unterteilung und Taktzahl im RHYTHM-Bereich hatten
   keinen Event-Listener — sie standen im UI und taten nichts. Ergänzt.
