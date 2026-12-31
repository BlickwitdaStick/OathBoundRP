# Holdstone model

![Holdstone preview](preview.png)

The in-game holdstone: a hewn monolith on a two-step Nordic plinth, with
glowing icy-blue runes on its front and back. About 2.9 m tall, 2.1 m across
the plinth, with collision.

`dist/` holds the finished files, laid out the way they go into Skyrim's
`Data/` folder:

| File | What it is |
|------|------------|
| `Oathbound_Holdstone.esp` | ESL-flagged plugin: one activator per stone listed in `skymp/gamemode/data/holdstones.json` ("Whiterun Runestone" `801`, "High Hrothgar Runestone" `80B`…), plus the ones for places made in F8: "Hold/Thanedom Runestone" (`800`), "Faction Runestone" (`8E0`), "Clan Runestone" (`8E1`) |
| `meshes/oathbound/holdstone.nif` | the stone of holds, towns and thanedoms |
| `meshes/oathbound/factionstone.nif` | the stone of factions and temples |
| `meshes/oathbound/clanstone.nif` | the smaller stone of clans |
| `textures/oathbound/holdstone/*.dds` | rune colour, glow and normal maps |

The stone and plinth use vanilla Windhelm stone textures, so players need
nothing extra for those.

## Placing stones (in game)

Staff place stones in game from the F8 panel: pick the stone and place it, and it
stands in front of you. Pressing **E** on it opens that organization's menu, where
players can join it at its lowest rank. Stones placed in the Creation Kit are
switched off by the server at boot, so don't place them there.

In game the stones are called Runestones ("Whiterun Runestone"); the editor ids
stay `OBHoldstone...`.

**Adding a stone**:

```
node tools/holdstone/add-stone.js "Morvunskar" --kind thanedom --hold windhelm
node tools/holdstone/add-stone.js "Thieves Guild" --kind faction --hold riften --ranks "Footpad,Prowler,Bandit,*Guild Master"
node tools/holdstone/add-stone.js "Raven Rock" --kind hold --rename "jarl=Councilor,steward=Castellan"
```

It appends the entry to `holdstones.json` with the next free `formId`,
rebuilds the plugin and copies it into `skymp/client-mods/` and the game
`Data/` folder. Restart the server: it creates the organization with its
ladder, and staff place its stone in game. `--dry` prints the entry only.

The same can be done by hand in `holdstones.json`:

- `ranks`: the stone's own ladder, lowest first; `*` marks a leader rank
  (`["Footpad", "Prowler", "*Guild Master"]`). An entry can also be
  `{"name": "Shadow", "key": "shadow_hand", "position": 25, "leader": false}`.
- `rankNames`: keeps the ladder of its kind and renames ranks by key
  (`{"jarl": "Councilor"}`). Keys keep their rules: only the Council names a
  `jarl`, a `steward` rules while that seat is empty.

Ladders are applied when the organization is created; after that, edit ranks
in game with `/holdstone addrank|delrank`. Never change or reuse a `formId`:
placed stones point at it.

## Rebuilding

```
node tools/holdstone/build.js             # build into dist/
node tools/holdstone/build.js --only=clan # just one model: hold, faction or clan
node tools/holdstone/build.js --install   # build, then copy into skymp/client-mods/
```

Needs Blender 5.x with the PyNifly add-on, and the Skyrim SE `Data/` folder
(read only: two vanilla NIFs and the stone textures are read from its BSAs).
Override paths with `BLENDER` and `SKYRIM_DATA`. After `--install`, restart
the server so the launcher publishes it.

| Script | Step |
|--------|------|
| `bsa.js` | lists and extracts files from SSE BSAs |
| `make_dds.js` | writes the rune textures |
| `build_holdstone.py` | Blender: builds the geometry, collision and materials, exports the NIF, renders `preview.png` |
| `set_glow.js` | sets the rune's glow colour (PyNifly exports it black) |
| `build-plugin.js` | writes the plugin |
| `check_nif.py` | prints shaders, textures and collision of a NIF, to check the result |

The shape is in `build_holdstone.py`: plinth sizes, the monolith's taper
(`Z0`, `Z1`, `HX0`…), and the rune strokes (`STROKES`, as x/z pairs on the
front face).
