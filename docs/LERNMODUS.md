# Lernmodus: Regler Schritt für Schritt verstehen

Stand: 11. Dezember 2026 · Tab **„Lernen"** in der App (`http://localhost:3000/mastering/`)

---

## Was es ist

Fünf Lektionen. Jede Lektion erklärt **einen** Regler — und zwar so, dass man
die Wirkung gleichzeitig **sieht** (Messwerte) und **hört** (Hörprobe).

Kein Overlay, das Kästen um Knöpfe zeichnet. Stattdessen ein Regler, den man
bewegt, und Zahlen, die sich sofort ändern.

```
Lektion → Warum das zählt → Regler bewegen → Messwerte erscheinen → Erklärung mit Zahlen → Anhören
```

---

## Die fünf Lektionen

### 1. Dynamik: Was Crest Factor wirklich sagt
**Regler:** Limiter-Decke (−18 … −1 dBFS)

Der Crest Factor ist der Abstand zwischen lautestem Moment und Durchschnitt.
Man sieht, wie die Decke den Crest senkt — und was das kostet.

| Decke | Crest nachher | Crest-Verlust | Lautheit |
| --- | --- | --- | --- |
| −1 dBFS | 16,98 dB | 0,00 dB | −18,0 LUFS |
| −12 dBFS | 10,22 dB | 6,76 dB | −22,3 LUFS |
| −16 dBFS | 8,59 dB | 8,39 dB | −22,3 LUFS |

**Was man lernt:** Lautheit ist nicht Dynamik. Ein tiefer gesetzter Limiter
macht das Material *leiser* und *flacher*, nicht lauter — das Lautermachen ist
eine eigene Stellschraube.

### 2. Transienten: Punch zurückholen
**Regler:** Transient-Verstärkung (−100 … +100 %)

Positive Werte betonen den Anschlag (Crest steigt), negative schwächen ihn ab.
Gemessen: +100 % → Crest +0,25 dB, −100 % → Crest −0,21 dB. Die Lautheit
bleibt praktisch unverändert — das ist der Punkt.

### 3. Stereobreite: Was Mid/Side praktisch bedeutet
**Regler:** Breite (0 … 200 %)

Die Übung zeigt den klassischen Konflikt: Breite klingt auf Kopfhörern
beeindruckend, fällt aber in der Monosumme weg.

| Breite | Korrelation | Side/Mid | Breite relativ |
| --- | --- | --- | --- |
| 0 % | 1,000 | — | 0,00× |
| 100 % | 0,902 | −12,7 dB | 1,00× |
| 200 % | 0,787 | −9,2 dB | 2,12× |

**Was man lernt:** Die Korrelation ist gegen die 100-%--Referenz gemessen, nicht
im luftleeren Raum. „0,79" sagt allein nichts — „0,79 statt 0,90" sagt alles.

### 4. EQ: Warum ein Shelf kein Bassregler ist
**Regler:** Low-Shelf-Anhebung (−9 … +9 dB bei 120 Hz)

| Shelf | Bass-Anteil | Low-Mid-Anteil | Spektraler Schwerpunkt |
| --- | --- | --- | --- |
| −9 dB | 13,7 % | 84,7 % | 6721 Hz |
| 0 dB | 33,2 % | 65,6 % | 6068 Hz |
| +9 dB | 61,7 % | 37,5 % | 5171 Hz |

**Was man lernt:** Der Shelf hebt nicht nur den Bass — er verschiebt das
gesamte Verhältnis. Der Low-Mid-Anteil fällt scheinbar, weil der Bass
dazugewinnt. Genau das ist „mehr Wärme" statt „mehr Bass".

### 5. Kompressor: Was Attack und Ratio hörbar machen
**Regler:** Ratio (1:1 … 10:1), feste Attack-Zeit 20 ms

**Der interessanteste Effekt des Lernmodus:** Bei langsamer Attack-Zeit
**steigt** der Crest, obwohl komprimiert wird.

| Ratio | Gain Reduction | Crest nachher |
| --- | --- | --- |
| 1:1 | 0,0 dB | 16,98 dB |
| 10:1 | 6,2 dB | 17,18 dB |

**Warum?** Die kurzen Anschläge sind schneller vorbei, als der Kompressor mit
20 ms Attack reagieren kann — sie kommen ungehindert durch. Der länger
klingende Körper wird dagegen abgesenkt. Ergebnis: Der Abstand zwischen
Anschlag und Körper wird größer. Der Mix klingt nach *mehr* Punch, obwohl er
komprimiert ist.

Das ist die Art Erkenntnis, die in keinem Tooltip steht. Und es ist die Art
Fehler, die ein naiver Test („Kompression senkt den Crest") als Bug gemeldet
hätte.

---

## Wie es gebaut ist

| Baustein | Datei | Aufgabe |
| --- | --- | --- |
| Lektionen + DSP-Anbindung | `mastering/js/tutorial.js` (≈ 570 Z.) | 5 Lektionen, je `run(value)` und `explain(value, result)` |
| Controller | `createTutorial(root, {store, onPlay, toast})` | Rendering, Fortschritt, Slider-Ereignisse — ohne globalen Zustand |
| Musikbett | `buildPracticeBed({seconds, seed})` | deterministisch, 8 s, LCG-Zufall |
| Verdrahtung | `mastering/js/app.js` → `renderTutorial()` | Tab „Lernen", Tastatur `6` |
| Gestaltung | `mastering/css/style.css` (Abschnitt „LERNMODUS") | 2-Spalten-Labor, Fortschrittspunkte |
| Tests | `mastering/tests/tutorial.test.mjs` | 13 Tests |

### Zwei harte Regeln im Code

**1. Echter DSP, keine Attrappe.** Jede Lektion ruft `dsp-core.js` und
`analysis.js` auf — dieselben Module wie das Mastering. Es gibt keine zweite,
vereinfachte DSP-Kopie für Lehrzwecke, die von der echten abweichen könnte.

**2. Jede Lektion arbeitet auf einer Kopie.** `copyOf()` erzeugt für jeden
Reglerzug ein frisches Signal. Sonst würde die zweite Bewegung die erste
verfälschen, und die Messwerte wären nicht reproduzierbar.

---

## Fehler, die beim Bauen gefunden und behoben wurden

Der Lernmodus war der Anlass, das DSP genauer zu prüfen als je zuvor — weil
hier jede Wirkung sichtbar wird.

### Fehler 1: Der Limiter konnte tiefe Decken nicht halten

**Symptom:** Decke −12 dB und −18 dB lieferten identische Ergebnisse.

**Ursache:** Die Decke war auf `[-12, 0]` geklemmt. Ein Wert darunter wurde
still zum No-op — ohne Hinweis in der UI.

**Lösung:** Klemme auf `[-60, 0]` erweitert, Limiter neu gefasst. Der
Spitzen-Sample-Peak trifft jede Decke jetzt auf ±0,01 dB.

**Nebenbefund:** Auf dem Weg dorthin hatte ich eine „Static-Gain"-Korrektur
eingebaut, die das Signal vorab absenkte, damit die Decke erreichbar wird. Das
senkte den Crest nicht mehr (15,04 dB bei jeder Decke) — der Limiter war damit
faktisch ein Lautstärkeregler. Erst nach dem Entfernen dieser Krücke und einer
sauberen Neufassung (Gain-Kurve als reines Verhältnis Decke/Spitze) trat die
eigentliche Wirkung hervor: Crest 16,98 → 8,59 dB.

### Fehler 2: Positive Transienten-Werte taten das Gegenteil

**Symptom:** Regler auf +100 % senkte den Crest.

**Ursache:** Vorzeichenfehler. Audio-Transienten-Designer (SPL, Waves, iZotope)
verstärken mit positiven Werten den Anschlag; der Code tat das Gegenteil.

**Lösung:** Vorzeichen gedreht, mit Test abgesichert (`amount +1` muss den Crest
erhöhen, `amount −1` senken).

**Wie es auffiel:** Nicht durch Code-Lesen, sondern durch die Messung im
Lernmodus. Der Test „Lektionen: jeder Reglerwert liefert plausible Messwerte"
hätte es allein nicht gefunden — erst die Richtungsprüfung im Test
`Lektion Transienten: positiver Wert verstärkt den Anschlag` hält es fest.

### Fehler 3: Das Übungsbett war mono und hatte Phantom-Obertöne

**Zwei getrennte Probleme:**

- **Mono:** `R = L × 0,85` ergibt Korrelation exakt 1,000. Damit war die
  Breiten-Lektion sinnlos — ein Mid/Side-Regler kann an einem Signal, das links
  und rechts dasselbe enthält, nichts verbreitern. Jetzt: Pad leicht
  verzögert/verstimmt auf der Gegenseite, Klicks dekorreliert → Korrelation
  0,902.
- **Phantom-Obertöne:** Der Bass-Sinus startete bei jedem Beat mit Phase 0. Der
  Sprung im Signal erzeugte einen Spektralanteil bei 96 Hz (7 Halbtöne über dem
  Grundton) mit demselben Pegel wie der Grundton selbst. Jetzt: kontinuierliche
  Phase mit Hüllkurve.

### Fehler 4: Einheiten und Platzhalter in den Messwerten

`transientDensityPerSec × 100` ergab „1750 %" statt „17,5 /s". Und die
Kompressor-Lektion zeigte bei Ratio 1:1 „GR −Infinity dB"
(`Math.max()` auf einem leeren Array). Beides korrigiert, beides fällt jetzt
unter den Test „keine NaN/Infinity/undefined in Messwerten".

---

## Bedienung

| Aktion | Wirkung |
| --- | --- |
| Regler bewegen | Messwerte und Erklärung aktualisieren sich sofort |
| „Anhören" | Hörprobe mit dem aktuellen Reglerwert in den Player |
| „Vergleich: unbearbeitet" | Dasselbe Material ohne Bearbeitung |
| „Zurücksetzen" | Regler auf den Ausgangswert |
| Fortschrittspunkte | Direkt zu einer Lektion springen |
| „Als verstanden markieren" | Setzt den Punkt, speichert in IndexedDB |
| Taste `6` | Lernmodus öffnen |

---

## Grenzen

- **Fünf Lektionen, nicht dreißig.** Bewusst: Jede Lektion braucht echten DSP
  und eine belastbare Erklärung. Weitere Themen (True Peak, Dither, LRA,
  Mid/Side-Detail, Referenz-Matching) wären möglich, aber jede braucht dieselbe
  Sorgfalt.
- **Ein Regler pro Lektion.** Kombinationen (z. B. EQ + Kompressor
  zusammenwirken) sind nicht abgedeckt. Das ist Absicht: erst einzeln verstehen.
- **Kein Hörtest-Training.** Es gibt keine Aufgabe im Sinne von „welche Datei
  ist lauter?". Das wäre ein eigener Modus mit anderer Didaktik.
- **Fortschritt ist „angesehen", nicht „verstanden".** Der Haken sagt nur, dass
  man die Lektion durchgearbeitet hat. Er prüft kein Wissen — und behauptet es
  auch nicht.
