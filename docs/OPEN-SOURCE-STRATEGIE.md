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

`jsdom` ist die einzige Abhängigkeit überhaupt — und sie ist **dev-only**: sie
wird ausschließlich für die UI-Tests in Node gebraucht und landet in keinem
Browser-Bundle. Nachprüfbar:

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
| **Abnahme mit einer echten Datei im Browser** | — | **offen** | — |

Der letzte Punkt ist der einzige echte Rest. Er ist nicht durch Code zu
schließen: Ohne eine echte `.sf2`-Datei kann ich nur die Anbindung prüfen,
nicht den Klang. Genau das verbietet die Projektregel „fehlende Nachweise nicht
durch Simulation ersetzen".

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
| **Google-Drive-Sicherung** | OAuth-Client-ID + Consent-Einrichtung im Google-Cloud-Projekt | Lokale JSON-Sicherung + Autosave deckt den Offline-Bedarf bereits vollständig ab |

Bei Google Drive ist zusätzlich zu bedenken: Der OAuth-Flow bräuchte einen
Netzwerkaufruf und eine im Browser sichtbare Client-ID. Das steht im
Widerspruch zur Regel „keine Fremdhosts zur Laufzeit" — es müsste also ohnehin
eine bewusste, dokumentierte Ausnahme sein, nicht ein Nebenprodukt.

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

1. **Eigene Projektlizenz** — proprietär (alle Rechte vorbehalten) oder
   MIT/Apache-2.0? Bis zur Entscheidung liegt keine `LICENSE` im Repo.
2. **Ein CC0-Demoinstrument** — soll ein einzelnes lizenzfreies Instrument
   (wenige MB, z. B. ein VSCO-2-Einzelinstrument) mit `LICENSES.md` ins Repo,
   damit der SF2-Teil ohne Nutzer-Datei abnehmbar ist? Das würde P10.5
   schließen.
3. **Google Drive** — brauchst du es überhaupt? Lokale JSON-Sicherung und
   Autosave funktionieren offline und ohne OAuth. Wenn ja, brauche ich eine
   Client-ID und die bewusste Ausnahme von der „keine Fremdhosts"-Regel.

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
