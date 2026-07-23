#!/usr/bin/env python3
"""ponytail: pack sanity check for script-based TNT ammo."""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BP = ROOT / "BP"
RP = ROOT / "RP"
errors: list[str] = []


def load(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception as e:  # noqa: BLE001
        errors.append(f"{path.relative_to(ROOT)}: {e}")
        return {}


def need(cond: bool, msg: str) -> None:
    if not cond:
        errors.append(msg)


manifest = load(BP / "manifest.json")
mods = [m.get("type") for m in manifest.get("modules", [])]
need("script" in mods, "BP must include script module")
need("data" in mods, "BP must include data module")
need(
    any(d.get("module_name") == "@minecraft/server" for d in manifest.get("dependencies", [])),
    "must depend on @minecraft/server",
)

script = BP / "scripts" / "main.js"
need(script.is_file(), "scripts/main.js missing")
text = script.read_text(encoding="utf-8")
need("tntbow:tnt_projectile" in text, "script must spawn tntbow:tnt_projectile")
need("createExplosion" in text, "script must explode on hit")
need("minecraft:tnt" in text, "script must check TNT ammo")
need("entitySpawn" in text, "script must hook arrow spawn")

# no fragile vanilla overrides
for name in ("bow.json", "crossbow.json", "tnt.json"):
    need(not (BP / "items" / name).exists(), f"should not override items/{name}")

proj = load(BP / "entities" / "tnt_projectile.json")
ent = proj.get("minecraft:entity", {})
need(ent.get("description", {}).get("identifier") == "tntbow:tnt_projectile", "entity id")
grav = ent.get("components", {}).get("minecraft:projectile", {}).get("gravity")
need(abs(float(grav) - 0.05) < 1e-6, "arrow gravity 0.05")

client = load(RP / "entity" / "tnt_projectile.entity.json")
need(
    client.get("minecraft:client_entity", {}).get("description", {}).get("identifier")
    == "tntbow:tnt_projectile",
    "RP client entity id",
)

if errors:
    print("FAIL")
    for e in errors:
        print(" -", e)
    sys.exit(1)
print("OK: script TNT ammo pack")
