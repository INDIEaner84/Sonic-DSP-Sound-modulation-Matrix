# Indieaner Demo Synth — Lizenznachweis

| Feld | Wert |
| --- | --- |
| Datei | `indieaner-demo-synth.sf2` |
| Größe | 1426.3 kB |
| Format | SoundFont 2.01 (16-Bit-PCM, mono, 32000 Hz) |
| Inhalt | 12 Zonen, MIDI 48–59 (C3–B3), additiv synthetisiert |
| **Lizenz** | **CC0 1.0 Universal (Public Domain Dedication)** |
| Urheber | keiner — maschinell erzeugt |
| Herkunft | `tools/make-demo-instrument.mjs` in diesem Repository |

## Warum CC0 rechtlich sauber ist

Die Datei enthält **keine fremden Aufnahmen und keine fremden Samples**.
Jeder Sample-Wert entsteht im Generator aus Sinus-Oszillatoren
(`renderTone`) und einer Hüllkurve (`applyEnvelope`). Es gibt keinen
Urheber außer dem Generator selbst, und der liegt offen im Repo.

Damit ist die Datei ohne Namensnennung, ohne Copyleft und ohne
Weiterlizenzierungsfrage nutzbar — auch kommerziell. Zum Vergleich: Ein
Ausschnitt aus VSCO 2 CE oder VCSL wäre ebenfalls CC0, aber es wäre eine
fremde Aufnahme im Repo, deren Bearbeitungsstand dokumentiert werden müsste.

## Reproduzierbar

```bash
node tools/make-demo-instrument.mjs
```

Der Generator ist deterministisch: derselbe Code erzeugt byte-identische
Ausgabe. Es gibt keinen Zufall und keine Zeitabhängigkeit.

## Was dieses Instrument nicht ist

Es ist **kein Konzertflügel und kein Nachbau eines realen Instruments**. Es
ist ein weicher Chorklang, ausreichend um den SF2-Weg der App zu zeigen und
abzunehmen. Wer echte Instrumente braucht, lädt eine eigene `.sf2`-Datei —
die App liest jede gültige SoundFont-Datei.
