# Instrument-Assets

Hier liegen die sample-basierten Instrumente. **Es gibt genau eines**, und es ist
maschinell erzeugt — es enthält keine fremde Aufnahme.

## Inhalt

```
assets/instruments/
  indieaner-demo-synth.sf2   1,4 MB · SF2 2.01 · 12 Zonen · 32 kHz · 16-Bit mono
  LICENSES.md                Lizenznachweis (CC0, Herkunft, Reproduktion)
  README.md                  dieses Dokument
```

**Generator:** `node tools/make-demo-instrument.mjs`
**Lizenz:** CC0 1.0 Universal (Public Domain Dedication) — ohne Namensnennung,
ohne Copyleft, kommerziell frei.

## Warum ein selbst erzeugtes Instrument und kein CC0-Samplepaket

CC0-Pakete gibt es (VSCO 2 CE, VCSL). Sie sind lizenzrechtlich unbedenklich —
aber:

| Kriterium | VSCO 2 CE / VCSL | Selbst erzeugt |
| --- | --- | --- |
| Größe | 111 MB – 3,2 GB | 1,4 MB |
| Herkunft | fremde Aufnahme | Sinus-Oszillatoren im Generator |
| Bearbeitungsstand | müsste dokumentiert werden | es gibt nur einen Schritt |
| Klang | echtes Instrument | weicher Chorklang |

Für den Zweck — den SF2-Weg der App ohne Nutzer-Datei abnehmbar zu machen —
reicht ein erzeugtes Instrument. Ein 1,4-MB-Asset mit lückenloser Herkunft ist
mehr wert als ein 111-MB-Ausschnitt mit offenen Fragen.

## Was es ist (und was nicht)

**Ist:** ein weicher, chorartiger Wellenform-Klang. Zwölf Zonen über MIDI 48–59
(C3–B3), darüber und darunter wird gepitcht. Grundton + sieben Obertöne, zwei
leicht verstimmte Zusatzstimmen, Hüllkurve mit 1,2 s Ausschwingen und 0,45 s
Loop mit Crossfade.

**Ist nicht:** ein Konzertflügel, kein Nachbau eines realen Instruments, kein
Ersatz für eine echte SoundFont-Sammlung.

## Wie der Nutzer es nutzt

1. App öffnen, **AUDIO STARTEN** (Samples brauchen einen laufenden AudioContext)
2. Panel **SF2** → Datei wählen → `assets/instruments/indieaner-demo-synth.sf2`
3. Spur spielt das Instrument

Alternativ jede andere gültige `.sf2`-Datei — der Parser liest das Format, nicht
diese eine Datei.

## Was der Parser kann — und was nicht

Gelesen werden: RIFF-Struktur, INFO (Name, Autor, Copyright, Software),
`sdta.smpl` (16-Bit-PCM), und die gesamte `pdta`-Hierarchie
(phdr/pbag/pmod/pgen/inst/ibag/imod/igen/shdr) inklusive Key- und
Velocity-Ranges, Loop-Punkten, Grundton, Grob-/Feinstimmung, Attack/Release,
Pan und Dämpfung.

**Nicht ausgewertet** (im Code dokumentiert): `sm24` (24-Bit) wird erkannt und
gemeldet, aber nicht gelesen; Modulatoren (pmod/imod), Filter-Hüllkurven und
Effekt-Sends aus der Datei bleiben unberücksichtigt — diese Aufgaben
übernimmt die Engine (Drive, Sends, Pan, Filter je Spur).

## Prüfung

```bash
node tools/make-demo-instrument.mjs   # erzeugt die Datei neu (deterministisch)
npm test                              # inkl. 10 Tests für dieses Instrument
```

Die Tests prüfen: Parser liest fehlerfrei, 12 Zonen, jede mit Grundton und Loop,
Zonen decken MIDI 0–127 lückenlos ab, Tonhöhe stimmt innerhalb 25 Cent,
Loop-Punkt knackt nicht, ausgesteuert ohne Clipping, SampleBank baut abspielbare
Buffer.
