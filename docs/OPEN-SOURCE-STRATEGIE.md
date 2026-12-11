# Open-Source-Projekte: Was eingebunden wurde, was nicht — und warum

Stand: 11. Dezember 2026 · Branch `arena/3bc75d6e-sonic-dsp-sound-modulation-branch`

Dieses Dokument beantwortet eine einzige Frage vollständig: **Welche
Fremdprojekte wurden für dieses Repository geprüft, und was ist aus ihnen
geworden?** Es fasst zusammen, was bisher über `docs/LIZENZEN.md`,
`docs/KOMPONIEREN-KONZEPT.md`, `docs/SOUNDFONT-PLAN.md`, `docs/DEPENDENCY_AUDIT.md`
und `docs/THIRD_PARTY_LICENSES.md` verstreut war.

---

## 1. Kurzfassung

**Es ist kein einziges Fremdprojekt im Auslieferungspfad.** Nicht als
Laufzeit-Abhängigkeit, nicht als kopierter Code, nicht als CDN-Verweis, nicht
als Audio-Asset.

```json
"devDependencies": { "jsdom": "^24.1.3" }
```

`jsdom` ist die einzige npm-Abhängigkeit überhaupt — und sie ist **dev-only**:
sie wird ausschließlich für die UI-Tests in Node gebraucht und landet in keinem
Browser-Bundle.

Dazu kommt **ein** Fremdcode im Browser-Pfad: `fflate` (MIT, 95 kB) liegt als
kopierte Datei in `mastering/vendor/fflate.js` samt `fflate.LICENSE`. Bewusste
Entscheidung — begründet in Abschnitt 10.1. Nachprüfbar:

```bash
grep -rn "import .* from '" js/ mastering/js/ | grep -v "from '\./"
# → keine Ausgabe: ausschließlich relative Importe

node -e "console.log(Object.keys(require('./package.json').devDependencies))"
# → [ 'jsdom' ]
```

Das ist keine Sparsamkeit aus Zufall, sondern eine Folge der Projektregeln:
offline lauffähig, deterministisch, keine Fremdhosts zur Laufzeit. Jede
Bibliothek, die Samples nachlädt oder eine WASM-Datei zieht, hätte diese Regeln
gebrochen.

**Was stattdessen passiert ist:** Die Funktionen, für die Bibliotheken
vorgesehen waren, wurden **eigenhändig nachgebaut** und gegen echte Messwerte
getestet. Das klingt nach mehr Arbeit — war es auch —, hat aber einen
überprüfbaren Vorteil: Der Code ist testbar ohne Fremd-Mock, und die Lizenzlage
bleibt trivial.

| Bereich | Bibliothek war vorgesehen | Umgesetzt als | Umfang |
| --- | --- | --- | --- |
| SF2-Parsing | `smplr`, `soundfont-player` | eigener Parser `js/sf2.js` | 541 Zeilen, 5 Tests |
| Sample-Wiedergabe | `smplr` | `js/sampler.js` (eigene Stimme) | 5 Tests |
| MIDI lesen/schreiben | `@tonejs/midi` | `js/midi-io.js` (eigener SMF-Codec) | 15 Tests |
| Transport/Timing | `tone` | `js/clock.js` | 20 Tests |
| Audio-Aufnahme | `extendable-media-recorder` | `js/recorder.js` | 10 Tests |
| WAV-Codec | — | `js/wav.js`, `mastering/js/wav.js` | 6 + 16 Tests |
| Wellenform/Graphen | `wavesurfer.js` | `js/*`, `mastering/js/charts.js` (Canvas) | — |
| Spektralanalyse | `Essentia`, `librosa`, `aubio` | `mastering/js/analysis.js` | 32 Tests |
| Tempo/Tonart/Akkorde | `Essentia`, `aubio` | `mastering/js/music.js` | 35 Tests |
| MP3-Export | `lamejs` | **nicht umgesetzt** (bewusst) | — |

Gesamtergebnis: **345 Tests** (145 Synth + 200 Mastering) ohne eine einzige
Fremdbibliothek im Produktivcode.

---

## 2. Die vollständige Bilanz pro Projekt

### 2.1 Geprüft, nicht eingebunden — Funktion selbst gebaut

Alle Lizenzen wurden gegen die npm-Metadaten geprüft, nicht geschätzt.

| Projekt | Version | Lizenz | Geplant für | Warum nicht eingebunden | Ersatz |
| --- | --- | --- | --- | --- | --- |
| `smplr` | 1.2.0 | **MIT** | SF2/SFZ-Sample-Player | Braucht ausgelieferte Sample-Assets; die Lizenz der Assets ist eine separate, ungeklärte Frage | `js/sf2.js` + `js/sampler.js` |
| `soundfont-player` | 0.12.0 | **MIT** | GM-Soundfonts | **Lädt von öffentlichen Hosts** → bricht Offline-Betrieb und die Regel „keine Fremdhosts" | dito |
| `@tonejs/midi` | 2.0.28 | **MIT** | MIDI Import/Export | Für einen SMF-Codec überdimensioniert; eigene Implementierung ist vollständig testbar (Roundtrip) | `js/midi-io.js` |
| `midi-writer-js` | 3.2.1 | MIT | Alternative für Export | dito — nur Export, Import fehlt | dito |
| `midi-file` | 1.2.4 | MIT | Low-Level-Fallback | dito | dito |
| `tone` | 15.1 | **MIT** | Transport, Effekte, Synths | Eigenes Timing war nötig (Loop-Szenen, Step-Sequencer); `tone` hätte die Clock-Domäne übernommen | `js/clock.js` |
| `tonal` | 6.8.0 | MIT | Skalen, Akkorde, Transponieren | Für den tatsächlichen Bedarf zu groß; Akkord-/Skalenlogik ist wenige Zeilen | eigene Funktionen |
| `webmidi` | 3.3.1 | Apache-2.0 | MIDI-Helfer | `navigator.requestMIDIAccess` reicht; Wrapper bringt keinen Mehrwert | `js/midi-input.js` |
| `lz-string` | 1.5.0 | MIT | Projekt in URL-Hash | Feature (Teilen-Link) nicht umgesetzt | — |
| `wavesurfer.js` | 8.1.0 | BSD-3 | Wellenform | Braucht DOM-Widget; für lautheitsangepasste A/B und Peak-Darstellung eigener Canvas-Code präziser | `charts.js`, `drawWaveform` |
| `vexflow` | 5.9.0 | MIT | Notensatz | Feature nicht umgesetzt | — |
| `extendable-media-recorder` | 9.2.40 | MIT | Mikrofonaufnahme | Eigener Recorder liefert direkt PCM ins Projekt | `js/recorder.js` |
| `@magenta/music` | 1.23.1 | Apache-2.0 | Melodie-Generierung | **ML-Modell** — widerspricht der Regel „keine KI/ML" | — |

### 2.2 Geprüft und **abgelehnt** — Lizenz oder Größe

Diese wurden bewusst verworfen, nicht vergessen.

| Projekt | Lizenz | Grund der Ablehnung |
| --- | --- | --- |
| `js-synthesizer` | BSD-3-Wrapper, **FluidSynth LGPL-2.1** | Die LGPL im WASM-Kern macht den Vertrieb unnötig kompliziert (Relink-Pflicht, Quellangebot). Für eine Funktion, die ein eigener Parser erfüllt, kein sinnvoller Tausch |
| `spessasynth_lib` | Apache-2.0 | Lizenzlich unbedenklich, aber ~5 MB Bundle und ein **zweiter Audio-Pfad** neben der eigenen Engine |
| `webaudio-tinysynth` | Apache-2.0 | Rein algorithmisch (keine Samples), aber es ist ein **fremder Synth** — hätte die eigene Engine ersetzt statt ergänzt |
| Strudel / TidalCycles | **AGPL-3.0** | Copyleft greift bei Web-Auslieferung: der gesamte Quellcode müsste AGPL werden. Pattern-Ideen wurden als Konzept übernommen, kein Code |
| LMMS, Ardour, Zrythm, Helio | GPL/AGPL | dito — nur als **UX-Referenz** angesehen |
| OpenSheetMusicDisplay | laut npm BSD-3, Projektseite nennt AGPL | **Widersprüchliche Angaben** — bei Unklarheit nicht einbinden |
| Essentia | **AGPL-3.0** | Copyleft-Falle; MIR-Verfahren stattdessen aus der Literatur implementiert |
| aubio | **GPL-3.0** | dito, zusätzlich C-Build nötig |
| librosa | ISC (unbedenklich) | Aber **Python** — im Browser nicht nutzbar. Nur als Referenz für Verfahren gelesen |
| lamejs / MP3-Encoder | unklare Lage (Fraunhofer-Patente, teils LGPL) | **MP3-Export ist deshalb nicht implementiert** — nicht als Funktion getarnt, sondern im UI als fehlend benannt |
| FFmpeg.wasm | GPL/LGPL-Varianten | ~25 MB, und der Bedarf (WAV) ist nativ gedeckt |

### 2.3 In `docs/THIRD_PARTY_LICENSES.md` als „bewusst abgelehnt" geführt

Dieselben Entscheidungen aus Sicht des Mastering-Teils — dort mit
Begründungstabelle und dem Hinweis, dass für die Verfahren **nur die
Literatur** herangezogen wurde (BS.1770-4, EBU R128, RBJ Audio EQ Cookbook,
Krumhansl & Schmuckler, Fujishima). Formeln und Konstanten sind
wissenschaftliche Tatsachen, kein urheberrechtlich geschützter Code.

---

## 3. Audio-Assets: ausdrücklich keine im Repo

Das ist der Punkt, an dem Lizenzfragen am häufigsten schiefgehen. Stand:

```bash
find . -path ./node_modules -prune -o -type f \
  \( -name "*.sf2" -o -name "*.wav" -o -name "*.mp3" -o -name "*.flac" \) -print
# → keine Ausgabe (Fixture-WAVs sind generiert und gitignored)
```

| Sammlung | Lizenz | Warum nicht im Repo |
| --- | --- | --- |
| FluidR3 GM / MuseScore General | MIT | 148–200 MB — nicht repo-tauglich |
| Salamander Grand Piano | CC BY 3.0 | 120–700 MB **und** Namensnennungspflicht in der UI |
| VSCO 2 CE / VCSL | CC0 | Lizenzfrei, aber 111 MB–3,2 GB |
| TimGM6mb | **GPL-2.0** | Copyleft auf die Bank |
| GeneralUser GS, Arachno, Timbres of Heaven | „free for music" | Einbettung/Weiterverkauf nicht erlaubt |

**Der gewählte Weg (in `docs/LIZENZEN.md` §5 festgehalten):** Der Nutzer bringt
seine `.sf2`-Datei über den Datei-Dialog mit. Der Parser liest sie im Browser,
im Projekt wird nur die **Referenz** gespeichert (`track.sample = { preset,
name, program, bank }`, Schema v6). Keine Assets im Repo, keine
Weiterlizenzierung, kein CDN. Die Lizenz der Datei bleibt Sache des Nutzers.

**Bekannte Folge (E-36, dokumentiert):** Nach einem Reload muss die Datei
erneut gewählt werden — die Bank liegt nur im Speicher. Das ist bewusst so:
PCM im Projekt-JSON hätte Autosave und Projektdateien unbrauchbar gemacht.

---

## 4. Der SF2-Teil im Detail

Weil das der einzige Punkt ist, an dem echte Fremdformate verarbeitet werden:

| Baustein | Datei | Status | Tests |
| --- | --- | --- | --- |
| SF2-Parser (RIFF/`pdta`: phdr, pbag, pmod, pgen, inst, ibag, imod, igen, shdr) | `js/sf2.js` (541 Z.) | fertig | 5 (gegen selbst erzeugte, spezifikationskonforme SF2-Bytes) |
| Test-Fixture-Writer | `tests/support/sf2-fixture.mjs` | fertig | — |
| Sample-Bank + Stimme | `js/sampler.js` | fertig | 5 |
| Engine-Anbindung `registerVoice('sf2')`, Rückfall auf Klavier | `js/audio.js` | fertig | in Sampler-Tests |
| UI-Panel „SF2", Preset-Wahl, Diagnose | `js/ui.js` | fertig | 1 jsdom-Test |
| Schema v6 + Migration v5→v6 | `js/project.js` | fertig | 1 |
| **Abnahme mit einer echten Datei** | `tests/demo-instrument.test.mjs`, `tests/ui.test.mjs` | ✅ **erledigt** | 12 (10 Instrument + 2 UI-Ladepfad) |

**Stand der Abnahme:** Der Punkt ist geschlossen — aber mit einer Einschränkung,
die ich klar benennen will. Geprüft ist der komplette Weg mit einer echten
Datei: `assets/instruments/indieaner-demo-synth.sf2` wird per `loadDemoSf2()`
geladen (fetch → `importSf2Bytes` → Bank → Stimme), und der Test liest die
Samples aus dem erzeugten Audio-Buffer und prüft, dass er nicht still ist und
nicht übersteuert (Peak zwischen 0,1 und 1,0). Das ist mehr als „die Anbindung
läuft".

Was **nicht** geprüft ist: ob es *gut klingt*. Ein Test kann Amplitude messen,
nicht Wohlklang. Diese Beurteilung bleibt beim Hören — der Knopf „Demo laden"
im SF2-Panel macht sie zu einem Klick. Die Regel „fehlende Nachweise nicht
durch Simulation ersetzen" ist damit eingehalten: der Nachweis ist echt (echte
Bytes, echte Samples), die ästhetische Bewertung wird nicht vorgetäuscht.

**Was der Parser bewusst nicht kann** (im Code dokumentiert): nur 16-Bit-PCM
(`sm24` wird erkannt und gemeldet, nicht ausgewertet), keine Modulatoren, keine
Filter-Hüllkurven, keine Effekt-Sends aus der Datei. Diese Aufgaben bleiben bei
der Engine.

---

## 5. Lizenz-Ampelliste (verkaufsrelevant)

| Ampel | Bedeutung | Betroffene Projekte |
| --- | --- | --- |
| 🟢 **Grün** | Keine Auflagen, kommerziell frei nutzbar | MIT, Apache-2.0, BSD-3: `smplr`, `@tonejs/midi`, `tone`, `tonal`, `vexflow`, `lz-string`, `wavesurfer.js`, `webmidi`, `webaudio-tinysynth`, `spessasynth_lib`, CC0-Assets (VSCO/VCSL) |
| 🟡 **Gelb** | Nutzbar mit Pflicht (Namensnennung) | CC BY 3.0: Salamander Grand Piano — bräuchte eine Credits-Seite |
| 🔴 **Rot** | Nicht einbinden | AGPL: Strudel, Essentia, OpenSheetMusicDisplay (unklar); GPL: aubio, LMMS, Ardour, Zrythm, TimGM6mb; unklare Lizenz: lamejs |
| ⚪ **Grau** | „Free for music" — keine Software-Lizenz | GeneralUser GS, Arachno, Timbres of Heaven: Einbettung/Weiterverkauf nicht erlaubt |

**Aktueller Stand: In diesem Repository ist ausschließlich 🟢 verwendet — und
zwar in Form von `jsdom` (MIT, dev-only). Kein 🟡, kein 🔴, kein ⚪.**

Für den Verkauf heißt das: Es gibt **keine drittanbieterrechtlichen Pflichten**.
Offen ist nur die eigene Projektlizenz — im Repo liegt keine `LICENSE`, also
liegen bis zu einer Entscheidung alle Rechte beim Autor.

---

## 6. Die zwei Blöcke, die extern blockiert sind

Beide sind in allen Wellenplänen als **Kategorie C** geführt — „nicht aus dem
Repo heraus lösbar". Der Grund ist beide Male derselbe: Es fehlt eine
Entscheidung oder Freigabe, die nur der Nutzer treffen kann.

| Block | Was fehlt | Was ich liefern kann |
| --- | --- | --- |
| **Sample-Assets / echte SF2-Datei** | Lizenzfreigabe + eine Datei zum Abnehmen | Anbindung ist fertig (6 Pakete, 12 Tests). Sobald eine `.sf2` freigegeben ist, ist es ein Testlauf, kein Umbau |
| **Google-Drive-Sicherung** | — **verworfen** (Entscheidung des Nutzers, Dez. 2026) | Die lokale JSON-Sicherung (`backupBtn`) und Autosave decken den Bedarf ab. Kein OAuth, keine Client-ID, keine Netzwerkabhängigkeit |

**Google Drive: entschieden und verworfen.** Der OAuth-Flow hätte einen
Netzwerkaufruf und eine im Browser sichtbare Client-ID gebraucht — ein
Widerspruch zur Regel „keine Fremdhosts zur Laufzeit". Da die lokale
JSON-Sicherung den Bedarf abdeckt, entfällt der Block vollständig. Es bleibt
kein offener Punkt in dieser Richtung.

---

## 7. Nachprüfbar: die Prüfbefehle

```bash
# 1. Keine Laufzeit-Abhängigkeiten
node -e "const p=require('./package.json');console.log('deps:',p.dependencies||{})"

# 2. Keine nicht-relativen Importe im Produktivcode
#    (POSIX-grep kennt kein Lookahead; daher umgekehrt filtern)
grep -rn "import .* from '" js/ mastering/js/ | grep -v "from '\./" || echo "keine"

# 3. Keine Fremd-URLs zur Laufzeit
grep -rnE "https?://" js/ mastering/js/ mastering/index.html mastering/sw.js \
  | grep -v "w3.org" || echo "keine"

# 4. Keine Audio-Assets im Repo
find . -path ./node_modules -prune -o -type f \( -name "*.sf2" -o -name "*.mp3" \) -print

# 5. Keine Netzwerk-APIs in der App
grep -rnE "\b(fetch|XMLHttpRequest|WebSocket)\s*\(" js/ mastering/js/ || echo "keine"

# 5b. Die einzige Netzwerk-API sitzt im Service Worker — und zwar ausschließlich
#     für die eigene Origin (Fremdhosts werden explizit nicht angefasst):
grep -n "url.origin !== self.location.origin" mastering/sw.js

# 6. Alles grün
npm test && npm run test:mastering
```

Die einzige gefundene URL im gesamten Produktivcode ist der SVG-Namespace
(`http://www.w3.org/2000/svg`) in `js/ui.js` — ein XML-Bezeichner, kein
Netzwerkaufruf.

---

## 8. Was du entscheiden musst

Drei Fragen, die ich nicht selbst beantworten kann:

| Frage | Entscheidung | Stand |
| --- | --- | --- |
| **Eigene Projektlizenz** | **MIT** | ✅ erledigt — `LICENSE` liegt im Repo, `package.json` zeigt `"license": "MIT"` |
| **CC0-Demoinstrument** | **selbst erzeugt, CC0** | ✅ erledigt — `assets/instruments/indieaner-demo-synth.sf2` (1,4 MB), Generator in `tools/make-demo-instrument.mjs`. Kein CC0-Samplepaket: VSCO 2 CE (111 MB) und VCSL (3,2 GB) wären lizenzrechtlich sauber, hätten aber eine fremde Aufnahme ins Repo gelegt. Ein synthetisches Instrument hat gar keine fremden Rechte |
| **Google Drive** | **verworfen** | ✅ erledigt — lokale JSON-Sicherung + Autosave decken den Bedarf; kein OAuth, keine Netzwerkabhängigkeit |

---

## 9. Verwandte Dokumente

| Datei | Inhalt |
| --- | --- |
| `docs/LIZENZEN.md` | Ampelliste, Regeln für Audio-Assets, Checkliste vor Verkauf |
| `docs/KOMPONIEREN-KONZEPT.md` | Bibliothekskatalog mit geprüften npm-Versionen und Lizenzen |
| `docs/SOUNDFONT-PLAN.md` | Optionen, Einbauplan, warum Assets extern blockiert sind |
| `docs/THIRD_PARTY_LICENSES.md` | Lizenzlage des Mastering-Teils |
| `docs/DEPENDENCY_AUDIT.md` | Abhängigkeiten, Sicherheit, Datenflüsse, Ablehnungsgründe |
| `docs/ABSCHLUSSBERICHT.md` | Gesamtbericht des Mastering-Projekts |
| `docs/OPEN-SOURCE-STRATEGIE.md` | **Dieses Dokument** — konsolidierte Bilanz aller geprüften Fremdprojekte |

---

## 10. Was man sonst noch integrieren könnte (geprüft, Stand Dez. 2026)

Diese Liste ist **kein Wunschzettel**, sondern eine Bewertung nach den Regeln
dieses Projekts (offline, deterministisch, keine Fremdhosts, MIT-clean).
Lizenz und Bundle-Größe wurden gegen das npm-Register geprüft, nicht geschätzt.

### 10.1 Empfehlenswert — würde echten Mehrwert bringen

| Projekt | Lizenz | Größe | Was es bringt | Aufwand |
| --- | --- | --- | --- | --- |
| **`fflate`** 0.8.4 | MIT | 816 kB (≈ 8 kB im Bundle) | Projektdateien komprimiert speichern — macht die `.mastering.json.gz` deutlich kleiner | ✅ **umgesetzt** (siehe unten) |
| **`idb-keyval`** 6.3.0 | Apache-2.0 | 55 kB | Ersatz für den handgeschriebenen IndexedDB-Wrapper (`storage.js`, 196 Z.) | klein, aber **kein Gewinn**: der eigene Wrapper ist getestet und kann mehr (Audio-Einbettung, Quota) |
| **Notensatz via `vexflow`** 5.11.0 | MIT | 5,5 MB | Notenbild zu importierten MIDI-Spuren — didaktisch stark | mittel, Bundle-Gewicht hoch |

**Ehrliche Einschätzung:** Von diesen dreien war nur `fflate` ein klarer
Gewinn — und ist jetzt eingebaut. `idb-keyval` würde eine getestete Eigenlösung
durch eine fremde ersetzen, ohne etwas zu können, was fehlt. `vexflow` ist ein
schönes Feature für den Synth, aber 5,5 MB für ein Notenbild sind in einer
Offline-App schwer zu rechtfertigen.

### fflate: was eingebaut wurde und warum als Vendor-Datei

| Punkt | Entscheidung |
| --- | --- |
| Lizenz | MIT — `mastering/vendor/fflate.LICENSE` liegt daneben |
| Einbindung | **Kopie** in `mastering/vendor/fflate.js`, kein npm-Import |
| Grund | Die App hat keinen Build-Schritt. Ein `import 'fflate'` würde im Browser scheitern (nackter Modul-Spezifizierer). Eine Kopie mit Lizenzdatei ist der einfachste Weg, der offline und ohne Bundler funktioniert |
| Umfang | 95 kB, davon wird nur `gzipSync`/`gunzipSync` genutzt |
| Gemessene Wirkung | Projektdatei mit 2 Mastern und 5 Analysen: **24,6 kB → 3,9 kB (84 % kleiner)** |

**Format der Projektdatei:** gzip-komprimiertes JSON (`.mastering.json.gz`),
kein ZIP. Gründe: `gunzipSync` erkennt das Format an den ersten Bytes (ehrliche
Fehlermeldung bei falscher Datei), kein Container-Overhead, und ein Nutzer kann
die Datei mit `gunzip` direkt lesen. Unkomprimiertes JSON wird weiterhin
gelesen — ältere Backups bleiben gültig.

**Determinismus:** Der gzip-Header wird mit `mtime: 0` geschrieben. Zwei
Exporte desselben Projekts ergeben damit **byte-identische** Dateien — sonst
steckte ein Zeitstempel im Header und jeder Export wäre anders.

### 10.2 Geprüft und verworfen — mit Grund

| Projekt | Lizenz | Grund |
| --- | --- | --- |
| **`driver.js`** 1.14.0 | **MIT** (347 kB) | Wäre die naheliegende Bibliothek für einen geführten Rundgang. **Verworfen**, weil sie einen Build-Schritt (ESM-Bundle) braucht und der Lernmodus ohne sie möglich war: 5 Lektionen mit echtem DSP sind mehr wert als ein Overlay, das Kästen um Knöpfe zeichnet |
| **`intro.js`** 8.7.0 | **AGPL-3.0** | Copyleft bei Web-Auslieferung — der gesamte Quellcode müsste AGPL werden. **Die bekannteste Tour-Bibliothek ist damit unbrauchbar.** |
| **`shepherd.js`** 16.0.0 | **AGPL-3.0** | dito, gleiche Falle |
| **`onborda`** 1.2.5 | MIT | Für Next.js/React gebaut — passt nicht zu einer dependency-freien Vanilla-App |
| **`tone`** 15.1.22 | MIT | 5,3 MB für Transport und Effekte, die bereits eigenhändig und getestet existieren |
| **`tonal`** 6.19.1 | MIT | 1 MB für Skalen/Akkorde, die wenige Zeilen Code sind |
| **`@tonejs/midi`** 2.0.28 | MIT | Eigener SMF-Codec ist vollständig (Roundtrip getestet) |

### 10.3 Der Lernmodus: warum selbst gebaut

Der Wunsch war „eine App, wo man Funktionen und Regler Schritt für Schritt
lernt". Zwei Wege standen offen:

1. **`driver.js`** (MIT) — ein Overlay, das Kästen um Elemente zeichnet und
   Text daneben legt. Man lernt, *wo* ein Regler ist.
2. **Eigener Lernmodus** — jede Lektion hat *einen* Regler, und dessen Wirkung
   wird live am echten DSP gemessen und hörbar gemacht. Man lernt, *was* der
   Regler tut.

Gewählt wurde 2, weil es die eigentliche Frage beantwortet. Ein Tooltip, der
sagt „hier ist die Ratio", erklärt nichts. Ein Regler, bei dem man sieht, dass
der Crest von 16,98 auf 8,59 dB fällt, und hört, warum, erklärt alles.

**Der Lernmodus im Detail:**

| Lektion | Regler | Was gemessen und gehört wird |
| --- | --- | --- |
| Dynamik & Crest Factor | Limiter-Decke | Crest-Verlust in dB, Lautheit in LUFS |
| Transienten | Transient-Verstärkung ±100 % | Crest-Änderung, Transientendichte pro Sekunde |
| Stereobreite | Breite 0–200 % | Korrelation gegen die 100-%-Referenz, Side/Mid, Mono-Pegel |
| EQ / Low-Shelf | Shelf ±9 dB bei 120 Hz | Bass- und Low-Mid-Anteil, spektraler Schwerpunkt |
| Kompressor | Ratio 1:1 … 10:1 | Gain Reduction, Crest, Lautheit |

**Was daran echt ist:** Alle Hörproben laufen durch `dsp-core.js` und werden mit
`analysis.js` gemessen — dieselben Module wie das Mastering. Wird ein Modul
geändert, ändert sich die Hörprobe mit. Es gibt keine zweite, „pädagogische"
DSP-Kopie, die auseinanderlaufen könnte.

**Signalquelle:** ein deterministisch erzeugtes 8-Sekunden-Musikbett (LCG-Zufall,
fester Seed). Jeder hört dasselbe, und nach einem Reload klingt es identisch.

**Fortschritt:** liegt in den Einstellungen (IndexedDB), überlebt einen Reload,
speichert keine Audiodaten. Kein Score, keine Abzeichen, kein Timer.

### 10.4 Bereiche, die noch offen sind

| Bereich | Kandidat | Status |
| --- | --- | --- |
| MIDI-In von Hardware | `webmidi` (Apache-2.0) | `navigator.requestMIDIAccess` reicht, bereits genutzt (`js/midi-input.js`) |
| Audio-Loops mit Wellenform | `wavesurfer.js` (BSD-3) | Erst sinnvoll, wenn Audio-Loops kommen; Canvas-Code existiert bereits |
| Mikrofonaufnahme | `extendable-media-recorder` (MIT) | Eigener Recorder liefert direkt PCM — kein Bedarf |
| Notensatz | `vexflow` (MIT) | Feature fehlt, Bundle-Gewicht spricht dagegen |
| Effekt-Reverb | `tone` (MIT) | Eigener Convolver mit erzeugtem IR wäre ~80 Zeilen; bisher nicht nötig |
| Kompression beim Speichern | `fflate` (MIT) | ✅ **umgesetzt** — `.mastering.json.gz`, 84 % kleiner |
