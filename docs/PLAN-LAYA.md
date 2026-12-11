# LAYA — Layer Decisions (Konzept und Stand)

Stand: Welle 11, Schema **v7**, Branch `arena/debd3e7b-sonic-dsp-sound-modulation-mat`.
Bezug: `docs/KOMPONIEREN-KONZEPT.md` (drei Ebenen), `js/laya.js`,
`tests/laya.test.mjs`, `tests/ui.test.mjs` (LAYAVerdrahtung).

## Auftrag in einem Satz

Die Oberfläche soll zur Laufzeit entscheiden, **welche Informationen im
fokussierten Intervall menschlicher Aufmerksamkeit dargestellt werden** — und
welche ausgeblendet werden dürfen, ohne dass etwas Wichtiges verloren geht.

## Warum ein eigenes Modul und keine CSS-Klasse

Die Frage „darf das weg?" ist eine Entscheidung, kein Stil. Damit sie prüfbar
ist, liegt sie in `js/laya.js` als **reine Funktion**:

```
Fakten (Transport, Instrument, Matrix, Bank …) + Aufmerksamkeits-Spur + Zeit
        ↓  decideLaya()
Entscheidung je Panel: visible | compact | hidden  + Begründung
```

Kein DOM, kein Audio, keine Uhr im Modul — die Zeit kommt als Parameter. Deshalb
ist die Oberfläche deterministisch: gleiche Fakten, gleiche Zeit ⇒ gleiches Bild
(`tests/laya.test.mjs`). `js/main.js` verdrahtet nur noch: Fakten sammeln,
entscheiden, `data-laya-state` setzen.

## Schichten (Hierarchie, nicht Layout)

| Schicht | Inhalt |
| --- | --- |
| `sound` | Oszillatoren, LFO, Performance, Filter, Hüllkurven, Matrix |
| `time` | Spuren, Effekte, Loop-Clip |
| `song` | Szenen, Kette, Projekt/Export |
| `perf` | Tastatur, Pads, Ausgabe |
| `setup` | SF2, MIDI, Status |

Ein Panel gehört genau einer Schicht. Die **Rangfolge** ergibt sich aus dem
Grundgewicht der Schicht (was der Zustand nahelegt) plus dem Durchschnitt der
Zuschläge ihrer Panels — nicht aus der Anzahl der Panels, sonst gewinnt immer
die Schicht mit den meisten Kästen.

## Die fünf Grundsätze

1. **Essentials bleiben.** Spuren, Tastatur und die Projektleiste (Speichern,
   Laden, Export) sind immer sichtbar. LAYA darf nie den Weg zu den Daten kappen.
2. **Benutztes bleibt.** Jedes berührte Panel bekommt Aufmerksamkeit mit einer
   Lebensdauer von 20 s (`FOCUS_TTL`), linear abfallend. Danach entscheidet
   wieder der Zustand.
3. **Inhalt schlägt Platz.** Gefüllte Matrix, Noten im Clip, geladene Bank,
   aktive Effekte, verbundenes MIDI: solche Panels werden nie ganz ausgeblendet.
4. **Ausblenden ist begründet und umkehrbar.** Jede Entscheidung trägt `reason`;
   Modus `ALL` hebt jede Ausblendung auf, ein Klick auf ein eingeklapptes Panel
   (oder in den leeren Raum) öffnet es wieder, und ein Toast erklärt, was weg ist.
5. **Deterministisch.** Gleiche Fakten und gleiche Zeit ergeben dieselbe
   Oberfläche — reproduzierbar, testbar, ohne Zufall.

## Zustände

| Zustand | Bedeutung | Umsetzung |
| --- | --- | --- |
| `visible` | offen | Panel-Körper sichtbar |
| `compact` | zugeklappt, aber auffindbar | nur Kopfzeile, Klick öffnet |
| `hidden` | weg | `display:none`, in der Diagnose gezählt |

Abschnitte **innerhalb** eines Panels (Szene, FX, Projekt, Clip) kennen kein
`compact` — dort hieße „zugeklappt" nur „Kopfzeile ohne Funktion". Sie werden
sichtbar oder gar nicht gezeigt.

## Bedienung

| Element | Wirkung |
| --- | --- |
| `AUTO` | Schicht folgt der Benutzung (Klick auf ein Panel schaltet seine Schicht) |
| `SOUND … SETUP` | Schicht fest im Fokus; nur sie füllt das Budget auf |
| `ALL` | alles sichtbar, keine Ausblendung |
| Dichte `1 · 2 · 3` | Budget offener Panels: 4 · 7 · 11 (Essentials extra) |
| `AUTO` (Checkbox) | automatisches Umschalten der Schicht an/aus |
| Klick auf die Zusammenfassung | Toast mit Begründung je ausgeblendetem Panel |
| Tasten `1` `2` `3` | Dichte |
| Taste `0` / `Shift+0` | `ALL` / `AUTO` |

Die Wahl (`mode`, `level`, `autoSwitch`) liegt im Projekt (Schema v7,
`project.laya`) und damit im JSON und im Autosave.

## Grenzen (bewusst)

- **Kein „unsichtbares" Auto-Öffnen bei Tastaturfokus:** Fokus auf einem
  `hidden`-Panel bleibt unerreichbar; das ist der Preis für `display:none` und
  wird durch die Essentials (Spuren, Tastatur, Projektleiste) abgefedert.
- **Keine Messung echter Blickbewegung.** „Aufmerksamkeit" ist ein Modell aus
  Benutzung (Zeiger/Fokus) plus Zustand, keine Sensorik.
- **Keine Persistenz der Aufmerksamkeits-Spur.** Nach dem Neuladen startet sie
  leer; die Schichtwahl bleibt erhalten.
- **Kein automatisches Ausblenden von Essentials** — auch nicht bei Dichte 1.

## Prüfstand

| Prüfung | Ergebnis |
| --- | --- |
| `npm test` | 160/160 (13 LAYA-Regeltests, 1 Schema-/Migrationstest) |
| `npm run test:ui` | 191/191 (2 jsdom-Tests: Verdrahtung, Berührung/AUTO) |
| `node --check js/*.js` | fehlerfrei |
| Browser-Abnahme | offen (Optik/Übergänge nur im echten Browser beurteilbar) |

## Offene Punkte

1. **Browser-Abnahme** der Übergänge und der zusammengezogenen Spalten.
2. **`aria`-Feinschliff:** eingeklappte Panels könnten `aria-expanded` tragen.
3. **Timing:** die Aufmerksamkeits-Spur wird bei Bedarf neu bewertet
   (Timer nach Ablauf, sonst bei jeder Entscheidung) — bei sehr vielen Panels
   wäre eine gebündelte Bewertung pro Frame denkbar.
4. **Vorschlag statt Automatik:** eine Option „nur vorschlagen, nie schalten"
   wäre die vorsichtigste Stufe für Kundenpräsentationen.
