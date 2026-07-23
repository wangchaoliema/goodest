#!/usr/bin/env python3
"""ponytail: static pack sanity check — fails if TNT ammo / explode wiring breaks."""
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
        errors.append(f"{path.relative_to(ROOT)}: invalid JSON ({e})")
        return {}


def need(cond: bool, msg: str) -> None:
    if not cond:
        errors.append(msg)


proj = load(BP / "entities" / "tnt_projectile.json")
ent = proj.get("minecraft:entity", {})
ident = ent.get("description", {}).get("identifier")
need(ident == "tntbow:tnt_projectile", "entity id must be tntbow:tnt_projectile")

projectile = ent.get("components", {}).get("minecraft:projectile", {})
need(abs(float(projectile.get("gravity", -1)) - 0.05) < 1e-6, "gravity must match arrow (0.05)")
need(abs(float(projectile.get("power", -1)) - 5.0) < 1e-6, "power must match player arrow (5.0)")

on_hit = projectile.get("on_hit", {})
need("definition_event" in on_hit, "on_hit must trigger definition_event for explode")
event_name = (
    on_hit.get("definition_event", {})
    .get("event_trigger", {})
    .get("event")
)
need(event_name == "tntbow:explode", "on_hit event must be tntbow:explode")

groups = ent.get("component_groups", {})
explode = groups.get("tntbow:exploding", {}).get("minecraft:explode", {})
need(explode.get("fuse_length") == 0, "explode fuse_length must be 0 (instant)")
need(explode.get("power") == 4, "explode power must match TNT (4)")

tnt_item = load(BP / "items" / "tnt.json").get("minecraft:item", {})
need(tnt_item.get("description", {}).get("identifier") == "minecraft:tnt", "must override minecraft:tnt")
tnt_proj = tnt_item.get("components", {}).get("minecraft:projectile", {})
need(
    tnt_proj.get("projectile_entity") == "tntbow:tnt_projectile",
    "TNT projectile_entity must point at tntbow:tnt_projectile",
)
need("minecraft:block_placer" in tnt_item.get("components", {}), "TNT must still place blocks")

for name in ("bow", "crossbow"):
    item = load(BP / "items" / f"{name}.json").get("minecraft:item", {})
    ammo = item.get("components", {}).get("minecraft:shooter", {}).get("ammunition", [])
    ids = [a.get("item") for a in ammo]
    need("minecraft:tnt" in ids, f"{name} must accept minecraft:tnt ammo")
    need(ids[0] == "minecraft:tnt", f"{name} should prefer TNT first")

client = load(RP / "entity" / "tnt_projectile.entity.json")
need(
    client.get("minecraft:client_entity", {}).get("description", {}).get("identifier")
    == "tntbow:tnt_projectile",
    "RP client entity id mismatch",
)
geo = load(RP / "models" / "entity" / "tnt_projectile.geo.json")
geos = geo.get("minecraft:geometry", [])
need(geos and geos[0]["description"]["identifier"] == "geometry.tntbow.tnt_projectile", "geo id mismatch")

if errors:
    print("FAIL")
    for e in errors:
        print(" -", e)
    sys.exit(1)

print("OK: TNT ammo → arrow trajectory → explode on hit")
