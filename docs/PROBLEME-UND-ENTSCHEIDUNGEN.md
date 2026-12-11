# Probleme, Befunde und Entscheidungen (Wellen 2–10 + Master Expansion)

Stand: Branch `arena/3bc75d6e-sonic-dsp-sound-modulation-mat`, Basis `76fa476`.
Fortgeschrieben über mehrere Sessions; die Ledger-Einträge dieses Dokuments
gelten kumulativ. Die Master-Expansion-Session und ihre Abschlussprüfung
stehen in **§ Ledger: Master Expansion (M-01…M-14)** am Ende.

Historischer Stand der Wellen 2–10: Branch
`arena/63e00fdc-sonic-dsp-sound-modulation-mat`, Basis `7afa23b`.
Bezug: `docs/PLAN-WELLE-2-3.md` (P2.1–P2.6, P3.1–P3.3, P4.1–P4.3),
`docs/PLAN-WELLE-4-5.md` (P4.1–P4.5, P5.1–P5.3) und
`docs/PLAN-WELLE-6.md` (P6.1–P6.5) sowie die Pläne `docs/SOUNDFONT-PLAN.md` und
`docs/PLAN-SONG-MODUS.md`.
Dieses Dokument hält fest, **was entschieden wurde, warum, mit welcher Folge** und
**was noch offen oder nur teilweise geprüft ist**.

## Entscheidungen

### E-01 — `js/project.js` ist die einzige Quelle der Wahrheit

Das Projekt (`{name, bpm, bars, quantizeStep, swing, metronome, master, modWheel,
activeTrackId, tracks[]}`) liegt in genau einem Modul; alles andere (Engine, Clock, UI)
liest und schreibt darüber. Ein Track ist `{id, name, patchName, patch, mute, solo, gain,
clip}`.

**Folge:** Ein neues Feld braucht drei Stellen (Schema, Default, UI) und einen Test im
JSON-Roundtrip — dafür gibt es keinen zweiten Zustand, der auseinanderlaufen kann.
`validateProject` lehnt im Zweifel ab, statt still zu reparieren.

### E-02 — Patch, Matrix und Rack gehören der **aktiven Spur**

Vorher gab es einen globalen Patch. Jetzt hat jede Spur einen eigenen; das Rack
(Oszillatoren, Filter, Hüllkurven, Matrix, Preset-Auswahl, LFO-Vorschauen) zeigt und
bearbeitet immer den Patch der aktiven Spur. `master` und `modWheel` bleiben global.

**Folge:** Presetwechsel wirkt nur auf die aktive Spur (bewusst, sonst würde ein Klick
das ganze Arrangement umschreiben). Aufnahme geht immer in die aktive Spur.

### E-03 — MIDI-Export/-Import ohne Fremdbibliothek

`js/midi-io.js` schreibt/liest Standard-MIDI-Dateien selbst (Format 1, PPQ 480,
Tempo-Meta 4/4, Spurnamen, Note-On/Off, Running Status, VLQ, SysEx wird übersprungen).

**Begründung:** Das Projekt läuft ohne Build-Tools und ohne CDN; `@tonejs/midi` wäre die
einzige Laufzeit-Dependency und im Browser nur per Bundler/Import-Map einzubinden.
Der Codec ist ~300 Zeilen, vollständig testbar und liefert reproduzierbare Bytes.

**Grenzen (bewusst):** SMPTE-Division wird abgelehnt, Format 2 nicht unterstützt,
keine Automation/Controller-Daten (nur Noten + Tempo), Import max. 8 Spuren/20 000 Noten.

### E-04 — Persistenz lokal: JSON-Datei + `localStorage`-Autosave

Speichern = Download einer JSON-Datei; Autosave = `localStorage['sonicdsp.project']`
(seit Schema 2; der alte Schlüssel wird weiter gelesen, siehe E-11)
mit 700 ms Debounce plus Sofortspeicherung bei `beforeunload`. Google Drive ist nicht
angebunden (Browser-OAuth mit Client-ID ist kein Repo-Schritt, Kategorie C).

**Folge:** Alles funktioniert offline; ein Wechsel auf Drive berührt nur
`saveLocal`/`loadLocal`-Aufrufer, nicht das Schema.

### E-05 — Projektobjekt behält seine Identität

`replaceProject()` (Laden/Import/Neu) **mutiert** das bestehende Projektobjekt, statt die
Variable neu zu binden. Grund: UI-Bindings, Engine-, Clock- und Test-Referenzen zeigen
sonst auf einen veralteten Stand — genau dieser Fehler ist beim MIDI-Import-Test
aufgefallen (Import lief, `project.name` blieb alt).

**Folge:** Das exportierte `project` (`js/main.js`) ist über die gesamte Laufzeit dieselbe
Referenz; ein `let`-Rebind ist verboten, ohne alle Halter mitzuziehen.

### E-06 — Mute/Solo wirken auf den Spur-Gain, nicht auf die Notenlogik

Die Engine berechnet pro Spur `audible = trackAudible(project, track)` und rampt den
Gain (20 ms). Die Clock plant weiterhin alle Spuren.

**Folge:** Ein Mute mitten im Ton erzeugt keinen hängenden Ton und keinen Klick; ein
Unmute mitten im Loop funktioniert ohne Neu-Planung. Preis: stumm geschaltete Spuren
kosten weiterhin Stimmen (bei max. 8 Spuren unkritisch).

### E-07 — Taktposition, nicht Phase, ist die Invariante bei Tempo-/Taktwechsel

`Clock.setBpm()`/`setBars()` rechnen über die **Tick-Position** (`loopStart = now −
ticks · secPerTick`); bei Taktwechsel wird `ticks % loopTicks` verwendet.

**Folge:** Ein Tempowechsel bei laufendem Transport verschiebt den Playhead nicht, ein
Taktwechsel schneidet den Loop an der richtigen Stelle. Zwei echte Bugs wurden dadurch
gefunden und behoben (siehe B-02).

### E-08 — Tests im Repo ohne Test-Framework

`tests/run.mjs` ist ein eigener Mini-Runner (`test/eq/near/assert/throws`), `jsdom` ist
die einzige Dev-Dependency (nur für `npm run test:ui`). Audio wird über
`tests/support/fake-audio.mjs` (deterministische Zeit, keine Ausgabe) geprüft.

**Folge:** `npm test` läuft ohne Installation, `npm run test:ui` braucht `npm install`.
Kein CI-Zwang, keine Snapshot-Dateien, keine versteckten Zeitabhängigkeiten.

### E-09 — Explizites ES-Modul-Paket, Server als `.cjs`

`package.json` hat `"type": "module"`; der statische Server heißt deshalb `server.cjs`.
**Folge:** Kein `MODULE_TYPELESS_PACKAGE_JSON`-Warning mehr, `js/*` sind eindeutig ESM,
der Server bleibt `require`-basiert und dependency-frei. `npm start` ist unverändert.

## Befunde (durch Tests gefunden, behoben)

| Nr. | Befund | Beleg | Fix |
| --- | --- | --- | --- |
| B-01 | MIDI-Encoder schrieb `chunks.length + 1` als Trackzahl → Datei mit einem Phantom-Track, Import scheiterte | `midi.test.mjs`: Header-Prüfung nach `encodeProject` | Trackzahl = Anzahl geschriebener Chunks |
| B-02 | `Clock.setBpm/setBars` rechneten über die Phase → Playhead sprang hörbar | `clock.test.mjs`: Position bleibt bei Tempowechsel erhalten | Tick-Position als Invariante (E-07) |
| B-03 | `validateProject` brach beim ersten fehlerhaften Notenfeld ab und warnte nicht bei unbekannten Unterfeldern | `project.test.mjs`: mehrere Fehler werden gesammelt, Tippfehler im Patch warnen | Alle Felder prüfen, `DEFAULT_PATCH`-Abgleich, `KNOWN_PROJECT_KEYS` |
| B-04 | Spurenliste wurde nach Anlegen/Löschen/Auswahl/Aufnahme nicht neu gebaut (Zeile fehlte oder zeigte alte Notenzahl) | `ui.test.mjs`: „Neue Spur anlegen", „Aufnahme landet im Loop der aktiven Spur" | `trackList.build()` in `addTrack`, `deleteTrack`, `onSelect`, `clock.onChange` |
| B-05 | `requestAnimationFrame` wurde ohne Guard aufgerufen → Import in Umgebungen ohne rAF (Node/jsdom-Test, eingebettete Viewer) brach ab | `ui.test.mjs` (Import von `main.js`) | `raf()`-Fallback auf `setTimeout` |

## Prüfstand

| Prüfung | Kommando | Ergebnis |
| --- | --- | --- |
| Unit-/Integrationstests | `npm test` | **119/119** |
| inkl. UI (jsdom) | `npm run test:ui` | **144/144** |
| Syntax aller Module | `node --check js/*.js` | fehlerfrei |
| Server-Smoke | `node server.cjs` + `curl /` | 200, korrekte Content-Types |
| Browser-Verhalten (Klang, Layout) | manuell | **nicht** automatisiert prüfbar (jsdom ohne Canvas/Audio) |

## Status der Pakete

| Paket | Status |
| --- | --- |
| P2.1 Projekt-Schema/Validierung/JSON | umgesetzt, getestet |
| P2.2 Mehrspur-Engine | umgesetzt, getestet |
| P2.3 Clock spurbewusst | umgesetzt, getestet |
| P2.4 Spuren-UI / Rack auf aktiver Spur | umgesetzt, UI-getestet |
| P2.5 Projektleiste + Autosave | umgesetzt, UI-getestet |
| P2.6 Tests im Repo | umgesetzt (71 ohne UI, 87 mit UI) |
| P3.1 SMF-Encoder/Decoder | umgesetzt, Roundtrip + Fehlerfälle getestet |
| P3.2 Import ins Projekt | umgesetzt, Grenzen getestet |
| P3.3 MIDI-Buttons in der UI | umgesetzt, UI-getestet |
| P4.1 dieses Dokument | fertig |
| P4.2 README/Konzept | README aktualisiert; Konzept-Doc bleibt gültig |
| P4.3 Gesamtlauf | grün, Ergebnisse oben |

**Kategorien:** Welle 2 und 3 = **A** (umgesetzt und automatisiert geprüft, im Browser
nur manuell beurteilbar). SoundFont-Sounds und Google-Drive-Sicherung = **C** (extern
blockiert). WAV-Bounce und Spur-Effekte = **B** (bewusst zurückgestellt).

## Offene Punkte / Risiken

1. **Browser-Abnahme steht aus:** Klang, Latenz und Layout sind nur im echten Browser
   beurteilbar; die UI-Tests prüfen Verdrahtung, nicht Optik oder Höreindruck.
2. **Schema-Migration:** `PROJECT_VERSION = 2`, Version 1 wird additiv migriert (E-10).
   Unbekannte künftige Versionen werden abgelehnt (klare Fehlermeldung, kein Datenverlust).
   Jede weitere Schemaänderung braucht wieder einen eigenen Migrationsschritt plus Test.
3. **`localStorage`-Grenze:** sehr große Projekte (viele Noten) können das 5-MB-Limit
   treffen; dann meldet die Statusanzeige „nicht gespeichert", die JSON-Datei bleibt als
   Ausweg.
4. **MIDI-Import-Fidelity:** Nur Noten und Tempo werden übernommen; Spur-Mute/Solo,
   Effekte und Velocity-Kurven über Controller gehen verloren (dokumentiert).
5. **Kein Push möglich, falls das Remote-Token fehlt** — dann bleibt der Stand lokal
   committet (siehe Abschlussbericht).
6. **Web MIDI** ist nur im Browser prüfbar (Berechtigung, Geräteliste). Ohne Zugriff bleibt
   das Panel bei „AUS“; Tastatur, Pads, Aufnahme und Export sind davon unberührt.
7. **Klavier/Drums sind synthetisch**: ein sample-basiertes Instrument (SF2/`smplr`) ist der
   nächste sinnvolle Schritt, braucht aber Assets und eine Lizenzentscheidung (Kategorie C);
   Einbauplan: `docs/SOUNDFONT-PLAN.md`.
8. **Song-Modus fehlt**: ein Loop pro Projekt. Zuschnitt, Datenmodell und Tests liegen in
   `docs/PLAN-SONG-MODUS.md`.

## Entscheidungen Welle 4 + 5

### E-10 — Schema v2 mit additiver Migration

Neu: `track.sends {delay, reverb}` und `project.fx {delayDivision, delayFeedback,
delayTone, reverbSize, reverbDamp}`. `PROJECT_VERSION = 2`, `SUPPORTED_VERSIONS = [1, 2]`;
`migrate()` ergänzt bei Version 1 ausschließlich Defaults, alles andere bleibt unverändert.
Unbekannte Versionen werden weiterhin abgelehnt.

**Folge:** Alte JSON-Dateien bleiben ohne Nutzeraktion lesbar, `migratedFrom` und eine
Warnung landen im Ladeergebnis. Ein Entfernen oder Umdeuten von Feldern ist in einer
Migration nicht vorgesehen — dafür bräuchte es einen eigenen, getesteten Schritt.

### E-11 — Storage-Schlüssel gewechselt, alter Stand bleibt erreichbar

Der Schlüssel heißt jetzt `sonicdsp.project` (versionslos), `sonicdsp.project.v1` wird
weiterhin gelesen (`LEGACY_STORAGE_KEYS`) und nach dem nächsten erfolgreichen Speichern
entfernt. `saveLocal()` meldet ein volles Kontingent (QuotaExceededError) als eigenen Text.

**Folge:** Kein Nutzer verliert sein Autosave durch die Schemaänderung; der Schlüssel
muss künftig nicht mehr je Version geändert werden.

### E-12 — Zwei Aux-Busse statt Insert-Effekte pro Spur

Ein Delay- und ein Reverb-Bus, die Sends hängen **hinter** dem Spur-Fader.

**Begründung:** acht Spuren × zwei Inserts wären 16 zusätzliche Knotenketten, hörbar
kaum besser als ein gemeinsamer Bus, aber deutlich teurer und in der Oberfläche
unübersichtlich. Post-Fader bedeutet: Mute/Solo wirkt automatisch auch auf die Effekte,
und es gibt keine zweite Pegel-Wahrheit.

**Grenze:** kein Effekt pro Spur einzeln einstellbar (nur der Anteil). Wenn das gebraucht
wird, ist ein Spur-Insert ein eigenes Paket mit eigener Kette.

### E-13 — Reverb ohne Assets: prozedurale Impulsantwort

`_buildImpulse(seconds)` erzeugt abklingendes, deterministisches Rauschen (Mulberry32),
normalisiert auf gleiche Energie; die IR wird nur bei geänderter Größe neu gebaut.

**Folge:** kein Download, keine Lizenzfrage, offline lauffähig, reproduzierbar in Tests.
Klanglich weniger „Raum" als eine echte IR — für einen Sketch ausreichend.

### E-14 — Rauschen als Wellenform statt Percussion-Samples

`'noise'` ist ein zusätzlicher Wert der Wellenform-Enums; die Stimme nutzt dann eine
geloopte Rausch-Buffer-Quelle statt eines Oszillators.

**Grenze (bewusst):** ein laufender Noise-Ton wechselt seine Quelle nicht, wenn die
Wellenform umgestellt wird (`refreshVoices` überspringt Buffer-Quellen). Der nächste Ton
nutzt die neue Einstellung.

### E-15 — WAV-Export als Echtzeit-Mitschnitt, nicht als Offline-Rendering

`recordOutput()` hängt einen `MediaStreamAudioDestinationNode` an den Analyser und nimmt
mit `MediaRecorder` auf; `blobToWav()` dekodiert und kodiert mit `js/wav.js`.

**Begründung:** Die Engine rechnet ihre Modulation in JS auf Control-Rate und hängt an
`currentTime` des laufenden Kontexts. Ein `OfflineAudioContext` würde einen zweiten,
parallel zu pflegenden Synthesepfad (AudioParam-Automation) erzwingen — genau die zweite
Wahrheitsquelle, die dieses Projekt vermeidet. Der Mitschnitt benutzt deshalb die echte
Kette und kostet Zeit in Echtzeit (1/2/4 Loops + 1,6 s Ausklang).

**Grenzen:** `MediaRecorder` nötig (Chrome/Firefox: ja); das Metronom wird für die Dauer
des Mitschnitts stummgeschaltet (es hängt am Master und wäre sonst im Mix); die Ausgabe
muss hörbar geroutet sein;
das Ergebnis ist so gut wie die laufende Session (keine Offline-Genauigkeit, kein
Sample-Accurate-Bounce bei Überlastung).

### E-16 — Testbarkeit an den Rändern

`throws(fn, /regex/)` prüft jetzt auch die Fehlermeldung; WAV-Kodierung und Dauer-Rechnung
liegen in reinen Funktionen ohne DOM/Web-Audio, die Browser-Teile (`MediaRecorder`,
`decodeAudioData`) werden über schmale Fakes geprüft.

**Folge:** Der einzige nicht automatisierbare Rest ist der echte Mitschnitt im Browser —
er ist isoliert, klein und ohne Folgen für Aufnahme, Speichern oder MIDI abschaltbar.

## Befunde Welle 4 + 5

| Nr. | Befund | Beleg | Behandlung |
| --- | --- | --- | --- |
| B-06 | Schema-2-Wechsel hätte den alten Autosave verwaist (Schlüssel enthielt die Version) | Projekt-Test „Alter Autosave-Schlüssel wird gelesen und ersetzt" | Legacy-Schlüssel wird gelesen, migriert und nach erfolgreichem Speichern entfernt |
| B-07 | Testannahmen, keine App-Fehler: Preset-Auswahl enthält zusätzlich „Custom" (+1 Option); Autosave-Test verglich ein festes Delay-Raster | UI-Tests | Tests an den tatsächlichen Zustand angepasst (Custom-Option, aktuelles Raster statt Literal) |

## Status Welle 4 + 5

| Paket | Status |
| --- | --- |
| P4.1 Schema v2 + Migration | umgesetzt, getestet (Roundtrip, Migration, Grenzen, Legacy-Storage) |
| P4.2 FX-Busse in der Engine | umgesetzt, getestet (Verdrahtung, Sends, Delay-Zeit, IR-Cache, Grenzen) |
| P4.3 UI für Sends und FX | umgesetzt, UI-getestet |
| P4.4 Noise-Wellenform + 3 Presets | umgesetzt, getestet (Quelle, Preset-Validierung) |
| P4.5 Dokumentation | fertig (README, dieses Dokument, Plan) |
| P5.1 WAV-Encoder | umgesetzt, getestet (Header, Interleaving, Clamping, Fehlerfälle) |
| P5.2 Recorder | umgesetzt, Encoder-Pfad und Fehlerfälle getestet; **Browser-Teil manuell zu prüfen** |
| P5.3 UI-Knopf „Mix ⤓ WAV" | umgesetzt, UI-getestet (Fehlerpfad ohne MediaRecorder) |

## Entscheidungen Welle 6

### E-17 — Instrument ist eine Spur-Eigenschaft

`track.instrument` ist `'synth' | 'piano' | 'drums'`; der Patch bleibt bei allen Typen
gespeichert. Die Engine wählt beim `noteOn` die Stimmenklasse über diese Eigenschaft.

**Folge:** Umschalten ist verlustfrei (der Patch bleibt), MIDI-Export, Aufnahme, Mute/Solo
und Effekte gelten unverändert für alle Instrumente. Ein Spur-Instrument ist keine zweite
Wahrheitsquelle neben dem Patch, sondern eine Auswahl, welche Stimme ihn nutzt.

### E-18 — Klavier synthetisch statt Sample-Instrument

`PianoVoice`: fünf verstimmte Sinus-Partiale, Hammer-Rauschimpuls, velocity-abhängiges
Tiefpassfilter, exponentielles Ausklingen (tiefe Lagen länger). Alles über
AudioParam-Automation, ohne Control-Rate-Ticks.

**Begründung:** „VST" im engeren Sinn ist im Browser nicht möglich; ein Sample-Klavier
bräuchte Assets + Lizenzfreigabe (Kategorie C). Die synthetische Stimme ist offline
lauffähig, deterministisch testbar und klingt für Skizzen brauchbar.

**Grenze:** kein echtes Konzertflügel-Sample; ein SF2-/SoundFont-Paket kann später als
zweiter Instrumenttyp daneben treten, ohne diesen zu ersetzen.

### E-19 — Drum-Kit synthetisch mit GM-Belegung

Acht Ein-Schuss-Stimmen (Kick, Snare, Clap, Hat zu/offen, Tom, Rim, Crash), Notennummern
nach General-MIDI: 36, 38, 39, 42, 46, 45, 37, 49. Unbekannte Noten fallen auf die
geschlossene Hat zurück, damit ein Controller-Pad nie stumm bleibt.

**Folge:** Pads, Tastatur und MIDI sprechen dieselben Noten; die Belegung ist eine
projektweite Kit-Definition (`DRUM_KIT` in `js/state.js`), kein Kit-Wechsel pro Spur.

### E-20 — Web MIDI als dünne Schicht plus testbarer Router

`js/midi-input.js` trennt drei Dinge: `parseMidiMessage` (Bytes → Ereignis),
`createMidiRouter` (Ereignis → Noten-/CC-Aktion inkl. Learn) und `openMidiAccess`
(Browser-Zugriff, Geräteliste, Zustandswechsel). Nur der letzte Teil braucht einen Browser.

**Folge:** Parser, Routing, Learn und Fehlerpfade sind in Node vollständig getestet; übrig
bleibt die Berechtigungsabfrage, die nur im Browser beurteilbar ist.

### E-21 — CC-Bindungen liegen im Projekt, mit Kanal und Omni

`project.midi.binds[]` enthält `{cc, channel, target}`; `channel: 0` bedeutet alle Kanäle.
15 Ziele: Master, Mod-Wheel, FX-Werte, Pegel/Sends der aktiven Spur, Play/Stop/Play-Stop/
Record, Loop leeren, Panic. Numerische Ziele laufen über `applyControl()` (eine Stelle für
Bereiche und Log-Kurven), Transportziele über Aktionen in `main.js` mit Flankenerkennung
(CC ≥ 0.5 und vorher < 0.5), damit ein Tastendruck nicht doppelt feuert.

**Folge:** Bindungen wandern mit der Projektdatei, sind versioniert und validiert
(CC 0…127, Kanal 0…16, Ziel aus der Liste, maximal 32 Bindungen). Doppelte CC/Kanal-Kombination:
letzte Bindung gilt, mit Warnung.

### E-22 — Keine geratenen Nektar-CC-Nummern

Der Nektar Impact sendet Pads als Noten (typisch Kanal 10) und Transport-/Mixer-Tasten je
nach Modell und Firmware mit unterschiedlichen CC-Nummern. Deshalb gibt es **keine**
fest eingebaute Belegtabelle, sondern Learn + MIDI-Monitor (`CH 1 · CC 74 · Wert 96`).

**Folge:** „Programmieren" heißt: Ziel im Panel wählen, „CC anlernen", Taste am Gerät
drücken. Das ist ehrlicher als eine Tabelle, die bei anderer Firmware falsch wäre, und
funktioniert für jedes andere Gerät genauso.

### E-23 — Schema v3 in der Migrationskette

`migrate()` arbeitet jetzt als Kette: v1 → v2 (Sends/FX) → v3 (Instrument, MIDI-Bindings).
Jeder Schritt ist additiv und einzeln getestet.

## Befunde Welle 6

| Nr. | Befund | Beleg | Behandlung |
| --- | --- | --- | --- |
| B-08 | Testannahme, kein App-Fehler: `dataset.instrument` sitzt am Pad-Raster (`.pads`), nicht am Container `#pads` | UI-Test „Instrument je Spur umschalten" | Test auf das tatsächliche Element korrigiert |
| B-09 | Testannahme, kein App-Fehler: nach dem MIDI-Import enthält die erste Spur bereits zwei Noten; die Pad-Aufnahme muss als Differenz geprüft werden | UI-Test „Pads spielen Noten …" | Test misst `+1` statt Absolutwert |

## Status Welle 6

| Paket | Status |
| --- | --- |
| P6.1 Schema v3 + Migration | vollständig abgenommen |
| P6.2 Piano-/Drum-Stimmen | vollständig abgenommen (Engine-Tests) |
| P6.3 MIDI-Parser/Router/Learn | vollständig abgenommen (Node-Tests); Browser-Zugriff manuell |
| P6.4 UI (Instrument, Pads, MIDI-Panel) | umgesetzt, UI-getestet |
| P6.5 Doku | fertig |

## Entscheidungen Welle 7

### E-24 — Drive als Insert **vor** dem Fader

`track.insert.drive` (0…1) schaltet eine Sättigungskette `Pan → Vorverstärkung →
WaveShaper (tanh) → Makeup → Fader` in jede Spurkette. Die Kurve wird einmal pro Engine
gebaut und geteilt; Vorverstärkung und Makeup folgen dem Spurwert im Control-Rate-Takt.

**Begründung:** Ein Insert vor dem Fader ist musikalisch der Unterschied zwischen
„Zerre“ und „lauter“; hinter dem Fader würde ein leiser Kanal nicht anzerren. Die Sends
bleiben post-fader, damit Effekte weiterhin der Mute/Solo-Regel folgen.

**Folge:** Schema v4 (Migration v3 → v4 additiv), Drive ist pro Spur im Projekt gespeichert
und über den Regler `DRV` bedienbar.

### E-25 — Status-Panel statt „Browser-Abnahme nach Gefühl“

Das Panel zeigt live Audio-Zustand/Samplerate, Schema-Version mit Spuren und Notenzahl,
MIDI-Verbindung, Verfügbarkeit des WAV-Mitschnitts und den Autosave-Zustand.

**Begründung:** Die einzige verbleibende Abnahme (Klang, Layout, echter Mitschnitt) kann nur
im Browser passieren. Ein sichtbarer Systemstatus macht in Sekunden klar, ob Web Audio,
Web MIDI und `MediaRecorder` dort verfügbar sind, statt es aus Symptomen zu raten.

**Folge:** `renderDiagnostics()` wird bei Zustands- und UI-Änderungen aktualisiert und
vermeidet DOM-Churn über einen Cache-Schlüssel.

### E-26 — Song-Modus bleibt eine eigene Welle (Plan liegt vor)

Ein Arrangement über mehrere Szenen braucht ein neues Datenmodell (Szenen, Kette), einen
Lookahead-fähigen Szenenwechsel in der Clock und eine neue Szenen-/Ketten-UI. Diesen Umbau
„nebenbei“ zu beginnen, würde Clip, Clock, UI und Export gleichzeitig halbfertig machen.

**Folge:** `docs/PLAN-SONG-MODUS.md` beschreibt Datenmodell (Schema v5), Auswirkungen je
Schicht, fünf Pakete, Tests und Rücknahme. Die App ist ohne Song-Modus vollständig nutzbar.

### E-27 — SoundFont bleibt Kategorie C (Plan liegt vor)

`docs/SOUNDFONT-PLAN.md` hält Optionen mit geprüften Lizenzen (smplr MIT, js-synthesizer
BSD-3, spessasynth Apache-2.0, webaudio-tinysynth Apache-2.0), den Einbau als weiteres
Instrument über die bestehende Stimmen-Schnittstelle und die Abnahmekriterien fest.
Ohne freigegebene Assets wird nichts davon vorgetäuscht.

## Status Welle 7

| Paket | Status |
| --- | --- |
| P7.1 Schema v4 + Drive-Insert (Engine) | vollständig abgenommen |
| P7.2 Drive-Regler in der Spurenliste | umgesetzt, UI-getestet |
| P7.3 Status-Panel | umgesetzt, UI-getestet |
| P7.4 Pläne für Song-Modus und SoundFont | fertig (Kategorie B bzw. C) |

### E-28 — Szenen-IDs in der Kette, Namen nur als Anzeige

`project.scenes = [{ id: 'scn-A', name: 'A' }, …]`, die Kette speichert **IDs**.

**Begründung:** Ein späteres Umbenennen einer Szene darf das Arrangement nicht zerstören;
Namen sind Beschriftung, IDs sind Identität. Das Kettenfeld in der UI akzeptiert Namen
(`A A B`), übersetzt sie beim Übernehmen und zeigt die normalisierte Kette zurück.

**Folge:** Validierung entfernt unbekannte IDs aus der Kette mit Warnung, statt das Projekt
abzulehnen; die UI meldet unbekannte Namen sofort als Toast und stellt das Feld zurück.

### E-29 — `track.clip` bleibt als Alias auf die aktive Szene

`track.clips` ist die einzige gespeicherte Wahrheit; `track.clip` ist ein nicht-enumerierbarer
Getter auf `clips[activeSceneId]`.

**Begründung:** Der Umbau berührt Dutzende Zugriffe in Clock, Piano-Roll, MIDI und Tests.
Ein Alias hält alten Code korrekt, ohne zwei Datenquellen zu erzeugen — JSON enthält nur
`clips`, und der Getter kann nicht versehentlich mitgespeichert werden.

**Folge:** Nach `validateProject`/`Clip.fromTakes` wird der Alias neu angehängt
(`attachClipAlias`); andernfalls wäre `track.clip` nach dem Laden `undefined`.

### E-30 — Reparieren statt Ablehnen bei Szenen-Referenzen

Unbekannte `activeSceneId` fällt auf die erste Szene zurück, unbekannte Ketten-Schritte
werden entfernt, fehlende Szenen-Clips werden leer ergänzt — jeweils mit Warnung.
Harte Fehler bleiben nur für strukturell Unlesbares (keine Szene, > 8 Szenen, Clip kein
Objekt, Event außerhalb des Loops).

**Begründung:** Ein Arrangement ist ein Komfort-Feature; ein einzelner verwaister Verweis
soll nicht das ganze Projekt unladbar machen. Noten gehen dabei nicht verloren.

**Folge:** Tests prüfen beide Wege: Reparatur + Warnung für Referenzen, Fehler für Struktur.

### E-31 — Song-Export als explizite Sequenz

`encodeProject(project, { sequence })` schreibt je Ketten-Schritt einen Loop-Block; ohne
`sequence` gilt `repeats` für die aktive Szene (max. 16).

**Begründung:** Die Kette kann bis zu 64 Schritte haben — das ist als MIDI-Datei sinnvoll,
aber nicht über `repeats` ausdrückbar. Der Aufrufer entscheidet, ob er Loop oder Song hört
(`main.js` übergibt `playOrder(project)`, wenn `song.enabled`).

**Folge:** Import erzeugt weiterhin **eine** Szene (A) mit der Loop-Länge der Datei;
eine importierte Kette wird als Notenfolge übernommen, nicht als Szenen-Struktur.

### E-32 — WAV-Mitschnitt der Kette ohne zweiten Renderpfad

Der Mix-Mitschnitt nimmt die laufende Ausgabe auf; im Song-Modus läuft die Kette durch das
Mikrofon des `MediaRecorder`-Pfades, also ohne Sonderfall.

**Begründung:** Ein Offline-Render der Kette müsste Szenenwechsel, Sends und Insert doppelt
nachbauen — genau die Art Parallelpfad, die später auseinanderläuft. Der vorhandene
Echtzeit-Mitschnitt ist bereits die Abnahme für „klingt wie gehört“.

**Folge:** Die Aufnahmedauer richtet sich weiterhin nach Loops × Loop-Länge; im Song-Modus
entspricht ein „Loop“ einem Ketten-Durchlauf (`chain.length` Loops).

### E-33 — Instrumente als Registry statt `if`-Kette

`Engine.noteOn` holt die Stimmen-Klasse aus `voiceFactoryFor(track.instrument)`;
`registerVoice(id, factory)` ergänzt Instrumente zur Laufzeit, unbekannte IDs fallen auf den
Synth zurück, `synth` ist nicht entfernbar.

**Begründung:** Ein sample-basiertes Instrument braucht eine andere Stimme, aber dieselbe
Engine-Logik (Stealing, Releases, Pegel, Aufnahme). Eine Registry macht den späteren Einbau
zu einer Zeile plus Klasse — ohne zweiten Audio-Pfad. Der Rückfall auf den Synth verhindert,
dass ein Projekt mit unbekanntem Instrument stumm lädt.

**Folge:** `docs/SOUNDFONT-PLAN.md` beschreibt den verbleibenden Rest (Schema v6, `Sf2Voice`,
Assets + Lizenz). Es wurden **keine** Samples, keine Fremd-URLs und kein SoundFont-Synth
eingebaut — der Klang ist ohne freigegebene Assets nicht abnehmbar.

### E-34 — Eigener SF2-Parser statt Fremdbibliothek

`js/sf2.js` liest SF2-Dateien selbst (RIFF, `pdta`, Generatoren, 16-Bit-PCM). Keine
Fremdabhängigkeit, kein CDN, kein Build-Schritt.

**Begründung:** Das Projekt soll verkaufbar sein. Eigener Code erzeugt keine
Lizenzpflichten (kein `NOTICE`, keine Copyleft-Frage, kein LGPL-WASM). `smplr` (MIT) wäre
erlaubt, hätte aber eine weitere Abhängigkeit plus UMD-Parser-Shim bedeutet.

**Folge:** Fehlerfälle sind hausgemacht und getestet (kaputter Formtyp, fehlende Chunks,
abgeschnittene Datei, Größenlimit); 24-Bit-Samples werden gemeldet statt still falsch
gespielt. `docs/SOUNDFONT-PLAN.md` nennt die verbleibenden Schritte.

### E-35 — Asset-Politik: CC0 oder Nutzer-Datei, sonst nichts

Im Repo liegen keine Audio-Assets. Samples kommen entweder vom Nutzer (`.sf2` per
Datei-Dialog, Lizenz bleibt seine) oder — nach ausdrücklicher Freigabe — als einzelnes
CC0-Instrument mit `LICENSES.md`. CC BY nur mit sichtbaren Credits; GPL-Soundfonts und
„free for music"-Bänke sind ausgeschlossen.

**Begründung:** Bei einem Verkauf muss der Rechteinhaber die Herkunft jeder Datei belegen
können. CC0 ist die einzige Asset-Lizenz ohne Auflagen; alles andere erzeugt Pflichten, die
man in einem Produkt sichtbar erfüllen muss.

**Folge:** `docs/LIZENZEN.md` enthält die Ampelliste (Code, Assets, geprüfte Kandidaten) und
eine Checkliste vor dem Verkauf, inklusive Hinweis auf die Marke „SoundFont".

## Status Welle 8

| Paket | Status |
| --- | --- |
| P8.1 Schema v5, Szenen, Kette, Migration v4→v5 | umgesetzt, 6 Projekttests |
| P8.2 Clock: Szene je Loop, Aufnahme in aktive Szene, Position mit Szene/Schritt | umgesetzt, 3 Clock-Tests |
| P8.3 Szenenleiste (Chips, +/−, Song-Schalter, Kettenfeld, Löschen) | umgesetzt, 3 jsdom-Tests, Browser-Abnahme offen |
| P8.4 MIDI-Export der Kette, Import in aktive Szene | umgesetzt, 3 MIDI-Tests |
| P8.5 Doku (README, Plan, Entscheidungen) | dieses Update |
| P8.6 SoundFont/Sample-Instrumente (Kategorie B) | Anbindungspunkt fertig (`registerVoice`, 2 Engine-Tests); Assets/Lizenz extern blockiert |

### E-36 — SF2-Bank nur im Speicher, Projekt speichert nur die Referenz

`track.sample = { preset, name, program, bank }` (Schema v6). Die Audiodaten bleiben im
Browser-Speicher der laufenden Sitzung; nach einem Neuladen muss die Datei erneut gewählt
werden. Ohne Bank oder ohne passende Zone spielt die Spur das Klavier.

**Begründung:** Audiodaten im Projekt (JSON oder localStorage) würden Autosave und Dateien
unbrauchbar groß machen; ein Cache in IndexedDB hätte eine zweite Datenhaltung mit eigener
Invalidierung eröffnet. Preset-Name + Programm reichen, um die Spur wieder zuzuordnen, sobald
die Datei da ist — und der Rückfall auf das Klavier verhindert Stille ohne Hinweis.

**Folge:** UI und Diagnose zeigen den Bankzustand; ein späterer IndexedDB-Cache kann hinter
derselben Schnittstelle (`Engine.setSampleBank`) ergänzt werden, ohne Schemaänderung.

## Status Welle 9

| Paket | Status |
| --- | --- |
| P9.1 Eigener SF2-Parser (`js/sf2.js`) | umgesetzt, 5 Tests gegen erzeugte SF2-Bytes |
| P9.2 Test-Fixture-Writer (spezifikationskonform) | umgesetzt, `tests/support/sf2-fixture.mjs` |
| P9.3 Lizenz-/Verkaufsstrategie | `docs/LIZENZEN.md` (Ampelliste, Checkliste) |
| P9.4 SampleVoice + Projektfeld + UI | umgesetzt (`js/sampler.js`, SF2-Panel, Schema v6) |

## Status Welle 10

| Paket | Status |
| --- | --- |
| P10.1 Schema v6 (`track.sample`) + Migration v5→v6 | umgesetzt, 1 Projekttest |
| P10.2 Sample-Bank + Sample-Stimme (`js/sampler.js`) | umgesetzt, 5 Sampler-Tests |
| P10.3 Engine-Anbindung (`registerVoice('sf2')`, Rückfall Klavier) | umgesetzt, in Sampler-Tests geprüft |
| P10.4 UI: Panel „SF2“, Preset-Wahl, Diagnose | umgesetzt, 1 jsdom-Test |
| P10.5 Abnahme mit echter Datei | erledigt — CC0-Demoinstrument im Repo, „Demo laden" im Panel, Test liest die Samples (`tests/ui.test.mjs`) |

---

# Ledger: Master Expansion (M-01…M-14)

**Arena Session:** `arena/3bc75d6e-sonic-dsp-sound-modulation-mat`
**Basis:** `76fa476` · **Stand:** `d956c54` (+ Abschlussprüfung)
**Dokumentiert am:** 2026-12-11 · **Prüfart:** Code-Durchsicht, Testlauf,
HTTP-Smoke, Rückschreib-Tests. Kein Browser, kein Audio, kein MIDI.

Statuswerte: `gelöst` · `offen` · `in Bearbeitung` · `blockiert`

---

## M-01 — Loop-Wiedergabe plante jede Note bis zu viermal

| Feld | Inhalt |
| --- | --- |
| **Session** | Master Expansion (`3bc75d6e`) |
| **Bereich** | `js/view-loop.js` → `pump()`, Loop-Wiedergabe |
| **Sachverhalt** | Die Wiedergabe merkte sich nur das *letzte* Fenster und plante dessen Inhalt vollständig. Bei 160 ms Vorlauf und 40 ms Ticker überlappen elf Fenster; jede Note wurde mehrfach angeschlagen. Simulation: **27 Anschläge statt 8**. |
| **Ursache** | Fenster-Cache (`state.lastWindow`) statt Fortschritts-Cursor. |
| **Auswirkung** | Hoch — hörbares Stottern, Spur „läuft schneller als der Klick". Betraf jede Loop-Wiedergabe. Gefunden erst in der Abnahme, nicht durch Tests. |
| **Status** | **gelöst** (`d956c54`) — Cursor `state.plannedUntil` pro Durchlauf; 5 Tests in `tests/loopstation.test.mjs`. |
| **Nächste Maßnahme** | Keine. Hörprüfung im Browser steht aus (M-12). |

## M-02 — Die Eins des Loops fehlte ab dem zweiten Durchlauf

| Feld | Inhalt |
| --- | --- |
| **Bereich** | `js/view-loop.js` → Cursor-Initialisierung |
| **Sachverhalt** | Der Cursor startete bei `-1`; das erste Fenster eines Durchlaufs lag dadurch hinter der Note auf Position 0. Bei 37-ms-Ticker: **10 statt 12 Anschläge**. |
| **Ursache** | Off-by-one in der Cursor-Initialisierung, verdeckt durch ein Rückfenster. |
| **Auswirkung** | Mittel-Hoch — der Loop verlor seinen Downbeat. |
| **Status** | **gelöst** (`d956c54`) — Cursor startet bei 0, Rückfenster entfernt. Test „auch bei unruhiger Uhr keine Doppelanschläge". |
| **Nächste Maßnahme** | Keine. |

## M-03 — Aufgaben im Octave Duel lagen außerhalb der Spieleroktave

| Feld | Inhalt |
| --- | --- |
| **Bereich** | `js/game.js`, `js/melody.js` |
| **Sachverhalt** | Stufe 5 erzeugte Melodien mit bis zu 14 Halbtönen Spanne; `expectedForPlayer` verschob nur in Oktaven. Bei vier Spielern bekam „C5–B5" Töne bis **D6** — auf einer Oktave nicht spielbar. |
| **Ursache** | Keine Ambitus-Grenze bei der Generierung, keine Bereichsprüfung bei der Transposition. |
| **Auswirkung** | Hoch — der Kern des Spiels („jeder in seiner Oktave") war für höhere Stufen unspielbar. |
| **Status** | **gelöst** (`d956c54`) — `maxSpan: 11` in `startRound`, `fitIntoRange()` in der Transposition. **2640 Zuordnungen** geprüft (5 Spielerzahlen × 5 Stufen × 8 Tonarten), 0 Abweichungen. |
| **Nächste Maßnahme** | Keine. |

## M-04 — „3 gegen 2" war kein Polyrhythmus

| Feld | Inhalt |
| --- | --- |
| **Bereich** | `js/rhythm.js`, `js/view-rhythm.js` |
| **Sachverhalt** | Die Übungen `poly32`/`poly43` liefen als **Triolen**; der Klick lag auf dem Grundpuls, nicht auf der Gegenstimme. Gespielt wurde also nur die obere Stimme. |
| **Ursache** | `polyrhythm()` existierte nur als Vorführfunktion, war nie mit dem Übungsmuster verbunden. |
| **Auswirkung** | Mittel — Auftragspunkt „Polyrhythmik" war nur ein Etikett. |
| **Status** | **gelöst** (`d956c54`) — neue Funktion `polyrhythmPattern()`; Klick läuft in der Gegenstimme. 5 Tests. |
| **Nächste Maßnahme** | Frei wählbare Kombinationen (z. B. 5:4) bleiben bewusst offen — siehe M-11. |

## M-05 — Count-in war stumm, Metronom nicht schaltbar

| Feld | Inhalt |
| --- | --- |
| **Bereich** | `js/view-loop.js`, `js/view-rhythm.js`, `index.html` |
| **Sachverhalt** | (a) Der Count-in wartete korrekt auf die Taktgrenze, aber `engine.click` wurde **nirgends** aufgerufen — kein hörbarer Klick. (b) `rhythmMetro` hatte keinen Listener. (c) `station.metronome` war im UI nicht erreichbar. |
| **Ursache** | UI-Elemente und Modellfelder angelegt, Verdrahtung fehlte. |
| **Auswirkung** | Hoch für die Praxis — ohne Einzähler trifft niemand die Eins. |
| **Status** | **gelöst** (`d956c54`) — Klicks auf die Audio-Uhr geplant, `loopMetronome` ergänzt, beide Listener vorhanden. 3 UI-Tests. |
| **Nächste Maßnahme** | Keine. |

## M-06 — „Punkte für Tempo" war ein fester Faktor

| Feld | Inhalt |
| --- | --- |
| **Bereich** | `js/scoring.js`, `js/game.js` |
| **Sachverhalt** | Der Speed-Bonus hing am **Tempo der Aufgabe** (`bpm / 100`), nicht am Spiel. Alle Spieler bekamen denselben Bonus, unabhängig davon, wie schnell sie spielten. |
| **Ursache** | Keine Zeitmessung im Versuch; `elapsedSec` existierte nicht. |
| **Auswirkung** | Mittel — Wertungszusage („Punkte für Tempo") war unwahr. |
| **Status** | **gelöst** (`d956c54`) — gemessene Spielzeit gegen Soll-Dauer, `speedFactor` in der Aufschlüsselung sichtbar. 1 Test (schneller > normal > langsam). |
| **Nächste Maßnahme** | Der Bonus ist auf 0,5–2,0 begrenzt; Feinabstimmung braucht echte Spielerdaten (M-13). |

## M-07 — Ausgleichswiederholung wurde berechnet, aber nie angeboten

| Feld | Inhalt |
| --- | --- |
| **Bereich** | `js/game.js`, `js/view-game.js`, `index.html` |
| **Sachverhalt** | `roundPlan.extraTry` wurde gesetzt, aber es gab weder Funktion noch Knopf. Auftrag: „optional eine zusätzliche Wiederholung oder reduzierte Schwierigkeit". |
| **Ursache** | Modellseite fertig, UI-Seite fehlte. |
| **Auswirkung** | Mittel — dokumentierte Ausgleichsmechanik war zur Hälfte Behauptung. |
| **Status** | **gelöst** (`d956c54`) — `retryState()`/`useRetry()`, Knopf „Nochmal", genau einmal, nur für den Letztplatzierten; der bessere Versuch zählt. 4 Logik- + 1 UI-Test. |
| **Nächste Maßnahme** | Keine. |

## M-08 — Notenlängen wurden nicht gemessen

| Feld | Inhalt |
| --- | --- |
| **Bereich** | `js/rhythm.js`, `js/view-rhythm.js` |
| **Sachverhalt** | Auftrag: „Notenlängen, soweit messbar". Gemessen wurde nur der Anschlag; ein Staccato-Spieler und ein Legato-Spieler erhielten dasselbe Ergebnis. |
| **Ursache** | Keine Halte-Erkennung; `tap()` kannte nur einen Zeitpunkt. |
| **Auswirkung** | Mittel — eine geforderte Kennzahl fehlte vollständig. |
| **Status** | **gelöst** (`d956c54`) — `compareLengths()`, Haltedauer über `pointerup`/`keyup`. Ohne Loslassen bleibt das Feld leer statt einer erfundenen Zahl. 3 Logik- + 1 UI-Test. |
| **Nächste Maßnahme** | Im Octave Duel bewusst nicht aktiv (keine Längenvorgabe in der Aufgabe). |

## M-09 — Loop-Wiedergabe war stumm: falscher Map-Schlüssel

| Feld | Inhalt |
| --- | --- |
| **Bereich** | `js/main.js` → `onCreateTracks`, `js/view-loop.js` → `engineTrack` |
| **Sachverhalt** | `ensureAreaTracks` legte die Zuordnung unter `loop:<id>` an (Projekt-`areaId`), die Wiedergabe fragte `<id>` ab. `engineTrack()` lieferte `null`, `pump()` übersprang **jeden** Ton. Verifiziert am laufenden System: `engineTrack("ltmxit2vx1-0") = null`, `engineTrack("loop:ltmxit2vx1-0") = trk-…`. |
| **Ursache** | Zwei Namensräume (Projekt-Schlüssel vs. Loop-Spur-ID) ohne Brücke. |
| **Auswirkung** | **Hoch — die Loop Station war vollständig stumm**, obwohl Aufnahme, Quantisierung und Anzeige funktionierten. Der schwerwiegendste Fund der Session. |
| **Status** | **gelöst** (diese Prüfung) — `onCreateTracks` registriert jede Spur zusätzlich unter der Loop-ID. Neuer Test „Engine-Spuren sind unter dem Loop-Schlüssel auffindbar"; bei Rückbau nachweislich rot. |
| **Nächste Maßnahme** | Hörprüfung (M-12). Das Muster „zwei Schlüssel für eine Sache" sollte bei künftigen Bereichen vermieden werden. |

## M-10 — `js/solo-capture.js` fehlte im Service-Worker-Cache

| Feld | Inhalt |
| --- | --- |
| **Bereich** | `sw.js` |
| **Sachverhalt** | Die Datei wurde nach dem ersten SW-Bau ergänzt; ohne SHELL-Eintrag wäre die Solo-Aufnahme offline nicht verfügbar gewesen. |
| **Auswirkung** | Niedrig (nur offline, nur IMPRO-Solo). |
| **Status** | **gelöst** — in `sw.js` SHELL eingetragen, `CACHE_VERSION` auf `sonicdsp-v2`. Alle SHELL-Pfade per HTTP geprüft (200). |
| **Nächste Maßnahme** | Bei jeder neuen JS-Datei: SHELL + Version prüfen (im Test „Bereiche: keine Konsolenfehler" teilweise abgedeckt). |

## M-11 — Bewusste Vereinfachungen (keine Fehler, aber Grenzen)

| Feld | Inhalt |
| --- | --- |
| **Bereich** | Rhythmus, Loop, GAME |
| **Sachverhalt** | (a) Polyrhythmik nur als feste Raster 3:2/3:4. (b) Loop speichert Noten, nicht PCM — ein PCM-Loop würde bei Tempowechsel unbrauchbar. (c) „Multiplayer" = 2–8 Personen an **einem** Gerät (keine Cloud, auftragsgemäß). (d) IMPRO ist ein sechster Bereich, der Auftrag nennt fünf. (e) Kein Notensatz, keine Fingersatz-Hinweise. |
| **Auswirkung** | Niedrig — dokumentierte Auslegung, keine stille Lücke. |
| **Status** | **offen (akzeptiert)** — in `docs/EXPANSION-ABSCHLUSS.md` §4.2 begründet. |
| **Nächste Maßnahme** | Nur bei geändertem Auftrag anfassen. |

## M-12 — Kein Browser-, Audio- oder MIDI-Test in dieser Umgebung

| Feld | Inhalt |
| --- | --- |
| **Bereich** | gesamte Session, Abnahme |
| **Sachverhalt** | Kein Chromium-/Firefox-Binary vorhanden; `cdn.playwright.dev` und `playwright.azureedge.net` sind aus der Sandbox **nicht erreichbar** (SSL-Fehler, verifiziert). `FakeAudioContext.currentTime` steht still. Kein MIDI-Gerät, kein Audioausgang. |
| **Auswirkung** | **Hoch für die Aussagekraft** — Layout, Touch, echte Latenz und Klang sind ungeprüft. Der Fehler M-09 wäre im Browser in Sekunden hörbar gewesen. |
| **Was ersatzweise geprüft wurde** | HTTP-Smoke über den echten Server: 29 Skripte ausgeliefert (Status + MIME), App startet ohne Konsolenfehler, Gate gibt frei, alle sechs Bereiche umschaltbar. Das ist mehr als „Datei existiert", aber **kein** Browser-Test. |
| **Status** | **blockiert** (Umgebung) — nicht durch Code lösbar. |
| **Nächste Maßnahme** | Ein Hördurchlauf im echten Browser durch eine Person: LOOP starten, vier Noten aufnehmen, Loop zwei Durchläufe hören (M-09/M-01/M-02), dann GAME mit 4 Spielern auf Stufe 5 (M-03). |

## M-13 — Wertungsfeinabstimmung ohne empirische Daten

| Feld | Inhalt |
| --- | --- |
| **Bereich** | `js/scoring.js` |
| **Sachverhalt** | Die Faktoren (Trefferpunkte, Timing-Bonus, Ausgleich 10–35 %, Tempobonus 0,5–2,0, Hilfe-Abschlag 25 %) sind **gesetzt, nicht kalibriert**. Es gibt keine Spielerdaten. |
| **Auswirkung** | Niedrig für Funktion, mittel für Spielbalance. |
| **Status** | **offen** — bewusst, da ohne Nutzerdaten jede Kalibrierung geraten wäre. |
| **Nächste Maßnahme** | Nach realen Partien: Verteilung der Punktzahlen prüfen, Ausgleichsprozente nachziehen. |

## M-15 — Fremde Fortschrittsdatei konnte Daten verfälschen

| Feld | Inhalt |
| --- | --- |
| **Bereich** | `js/learning.js` → `parseProgress` |
| **Sachverhalt** | Beim Einlesen wurde jeder Stufen-Eintrag per Spread übernommen (`...entry`). Eine Datei mit `attempts: "viele"` oder `recent: ["x", 1]` landete damit ungeprüft im Lernstand; eine unbekannte `version: 99` wurde mitgeschleppt und beim nächsten Speichern wieder geschrieben. |
| **Ursache** | Additives Zusammenführen ohne Typprüfung der Einzelfelder. |
| **Auswirkung** | Niedrig-Mittel — betrifft Import und beschädigten `localStorage`, nicht den Normalbetrieb. Datenintegrität war aber nicht garantiert. |
| **Status** | **gelöst** (diese Prüfung) — Felder werden einzeln geprüft (`attempts`/`best` numerisch, `recent` nur Zahlen, `unlocked`/`completed` boolesch), unbekannte Version wird additiv gelesen und gemeldet. 3 Tests. |
| **Nächste Maßnahme** | Keine. Die Härtung hat beim ersten Versuch `completed`/`unlocked` verloren — die **bestehenden** Tests haben das sofort gefangen; das ist der Beleg, dass die Suite Regressionen erkennt. |

## M-14 — Session-Abschluss und Übergabe

| Feld | Inhalt |
| --- | --- |
| **Bereich** | Git, Doku, Ledger |
| **Sachverhalt** | Working Tree sauber, Branch gepusht (`5e94efa`). Branch ist **9 Commits vor `main`**, keine Konflikte (`git merge-tree`: 0 Marker), Diff 94 Dateien / ~30 000 Zeilen. **PR #2** angelegt (Basis `main`), Status OPEN, `mergeable: MERGEABLE`, **ohne CI-Prüfläufe** (`no checks reported`). Tests: **494** Logik, **525** mit UI, **223** Mastering; `npm run smoke:http` bestanden. |
| **Auswirkung** | — |
| **Status** | **gelöst** (Abschlussprüfung) |
| **Nächste Maßnahme** | **Merge nicht durchgeführt.** Zwei Gründe: (1) Branch-Protection für `main` war mit den vorhandenen Rechten nicht einsehbar (`gh api …/protection` → HTTP 403 „Resource not accessible by integration"), ein Merge wäre Improvisation; (2) es gibt keine Freigabe für diese Session. Ohne CI-Prüfläufe im Repo ist der einzige Nachweis der lokale Testlauf. Ein Merge sollte erst nach einem Hördurchlauf im Browser (M-12) erfolgen. |

## M-16 — Keine CI-Prüfläufe im Repository

| Feld | Inhalt |
| --- | --- |
| **Bereich** | Repository-Konfiguration (`.github/workflows`) |
| **Sachverhalt** | `gh pr checks 2` meldet „no checks reported". Es gibt keine GitHub-Actions-Workflow-Datei; alle Tests laufen nur lokal. |
| **Ursache** | Das Repo ist bewusst ohne Build-Tools und ohne CI aufgesetzt (offline-first, keine Abhängigkeiten). |
| **Auswirkung** | Mittel für die Nachvollziehbarkeit — ein PR ist auf GitHub nicht „grün", weil dort nichts läuft. Reviewer müssen lokal testen. |
| **Status** | **offen** |
| **Nächste Maßnahme** | Ein Minimal-Workflow (`.github/workflows/test.yml`: `npm ci && npm test && npm run test:ui`) würde den Nachweis auf GitHub tragen. Nicht umgesetzt, weil das die Repo-Konfiguration ändert und nicht zum Auftrag gehörte. |

---

## Zusammenfassung der Session (Stand der Abschlussprüfung)

| Kennzahl | Wert |
| --- | --- |
| Behobene Fehler in der Abnahme | 9 (M-01…M-10, M-15) |
| Davon erst in der Abschlussprüfung gefunden | **2** (M-09 Loop stumm, M-15 Datenintegrität) |
| Bewusst offene Punkte | 4 (M-11 akzeptiert, M-12 blockiert, M-13 offen, M-16 offen) |
| Tests | 494 Logik · 525 mit jsdom · 223 Mastering |
| Laufzeit-Abhängigkeiten | 0 (nur devDeps `jsdom`, `fflate`) |
| Externe Netzaufrufe | 0 (verifiziert) |
| Secrets im Repo | 0 (verifiziert) |
| Server-Path-Traversal | geprüft, geschützt (`startsWith(ROOT)`), 3 Angriffe → 404 |
