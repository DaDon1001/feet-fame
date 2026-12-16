<div align="center">

# 🦶 Feet Fame

**Ein Mod für Pokémon Schwarz 2: 17 Edelsteine werden zu Charms, wilde Pokémon tragen sie bei sich, und ein Randomizer mischt die Welt neu.**

[Charms](#die-charms) · [Randomizer](#randomizer--optionen) · [Benutzen](#so-benutzt-du-den-mod) · [Technik](#technik) · [Code](https://github.com/DaDon1001/PokemonBW2)

</div>

---

## Die Charms

Jeder Charm ist ein Edelstein (Item 548–564). Er wird einmal verbraucht und wirkt auf den nächsten wilden Encounter. Mehrere Charms lassen sich kombinieren.

| Anzahl | Charm | Effekt |
|:---:|---|---|
| 8 | 🟡 **Shiny** | Das nächste wilde Pokémon ist shiny |
| 4 | 🔵 **100 % IV** | Perfekte Werte: 31 in jedem Status-Wert |
| 3 | 🟣 **Legendary** | Der Encounter wird zu einem legendären Pokémon |
| 2 | 🔴 **Static** | Ein Pokémon mit 600+ Basiswerten, wie ein Static-Encounter |

> **Wo findet man sie?** Wilde Pokémon tragen mit einer Chance von 1 zu N (Standard 20) einen zufälligen Charm. Außerdem können sichtbare Bälle und versteckte Items zu Charms werden.

## Randomizer & Optionen

Alle Funktionen sind optionale Schalter des Patch-Skripts.

| Option | Wirkung |
|---|---|
| `--random-wild` | Jede vorkommende wilde Art wird einer anderen zugeordnet |
| `--random-starters` | Zufällige Starter |
| `--allow-legendary` | Legendäre dürfen im Randomizer vorkommen |
| `--ground-charms P` | Sichtbare Bälle werden mit P % zu Charms |
| `--hidden-charms P` | Versteckte Items werden mit P % zu Charms |
| `--find-rate N` | Wilde Pokémon tragen mit 1 zu N einen Charm |
| `--quiet-dialog` | Ersetzt gesprochenen Text durch einen Punkt |
| `--seed N` | Reproduzierbare Ergebnisse |

## So benutzt du den Mod

Du brauchst deine eigene, legal erworbene ROM. Sie wird nie hochgeladen und bleibt lokal.

1. **Repository holen.** Klone [DaDon1001/PokemonBW2](https://github.com/DaDon1001/PokemonBW2).
2. **ROM prüfen.** `python3 tools/inspect_nds.py meine_rom.nds` liest Header und Hashes. Unterstützt ist Pokémon Schwarz 2 (Gamecode IREO, v0).
3. **Patchen.** `tools/patch_charms.py` schreibt eine neue ROM, deine Originaldatei bleibt unverändert.
4. **Spielen.** Starte die gepatchte ROM in melonDS.

```bash
git clone https://github.com/DaDon1001/PokemonBW2
cd PokemonBW2
python3 tools/inspect_nds.py meine_rom.nds
```

> Der Mod wurde in melonDS getestet. Der Starter-Randomizer ist noch nicht im Spiel getestet.

## Technik

- **Hooks im Code:** Overlay 36 erzeugt wilde Pokémon. Drei Einhängestellen setzen Art, Shiny-Würfelzahl und IVs.
- **Zusatzfunktionen:** 386 Bytes Hilfscode liegen in einer ungenutzten Funktion im entpackten ARM9.
- **Daten statt Code:** Boden- und versteckte Items sowie Wild-Tabellen sind reine Datenänderungen in den NARC-Archiven.
- **Emulator-Tests:** Die Hilfsfunktionen werden mit Unicorn getestet.

Alle Details: [CHARMS.md](CHARMS.md)

---

<sub>Feet Fame ist ein Fan-Projekt und steht in keiner Verbindung zu Nintendo, Game Freak oder The Pokémon Company.</sub>
