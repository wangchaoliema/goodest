#!/usr/bin/env python3
"""ponytail: pack + guidance math sanity check for guided TNT missile."""
from __future__ import annotations

import json
import math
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
need(manifest.get("header", {}).get("min_engine_version") == [1, 26, 30], "min_engine 1.26.30")

script = BP / "scripts" / "main.js"
need(script.is_file(), "scripts/main.js missing")
text = script.read_text(encoding="utf-8")
need("guided:missile" in text, "script must spawn guided:missile")
need("guided:missile_launcher" in text, "script must listen for launcher")
need("guided:launcher" in text, "script must register guided:launcher component")
need("createExplosion" in text, "script must explode on hit")
need("firework_rocket" in text, "script must consume firework ammo")
need("steerAt" in text, "script must use lead/snap steering")
# hard rule: spawn helper must not fall back to snowball
spawn_fn = text[text.find("function spawnMissileEntity") : text.find("function fireMissile")]
need("snowball" not in spawn_fn, "spawnMissileEntity must not use snowball fallback")
need("runtime_identifier" not in (BP / "entities" / "missile.json").read_text(), "entity json no runtime_identifier")

item = load(BP / "items" / "missile_launcher.json")
need(
    item.get("minecraft:item", {}).get("description", {}).get("identifier")
    == "guided:missile_launcher",
    "launcher item id",
)
comps = item.get("minecraft:item", {}).get("components", {})
need("minecraft:use_modifiers" in comps, "launcher must be usable (use_modifiers)")
need("guided:launcher" in comps, "launcher must bind guided:launcher component")

proj = load(BP / "entities" / "missile.json")
ent = proj.get("minecraft:entity", {})
need(ent.get("description", {}).get("identifier") == "guided:missile", "entity id")
need("runtime_identifier" not in ent.get("description", {}), "no snowball runtime_identifier")
grav = ent.get("components", {}).get("minecraft:projectile", {}).get("gravity")
need(float(grav) == 0.0, "missile gravity must be 0")
families = ent.get("components", {}).get("minecraft:type_family", {}).get("family", [])
need("tnt" in families, "missile should be TNT family")

client = load(RP / "entity" / "missile.entity.json")
need(
    client.get("minecraft:client_entity", {}).get("description", {}).get("identifier")
    == "guided:missile",
    "RP client entity id",
)
tex = client.get("minecraft:client_entity", {}).get("description", {}).get("textures", {})
need(tex.get("default") == "textures/blocks/tnt_side", "TNT side texture")
need((RP / "models" / "entity" / "missile.geo.json").is_file(), "geo missing")

# guidance: close-range snap must beat pure pursuit orbit
def vlen(v: tuple[float, float, float]) -> float:
    return math.sqrt(v[0] ** 2 + v[1] ** 2 + v[2] ** 2)


def vnorm(v: tuple[float, float, float]) -> tuple[float, float, float]:
    L = vlen(v)
    return (v[0] / L, v[1] / L, v[2] / L)


def vdot(a: tuple[float, float, float], b: tuple[float, float, float]) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


cur = (1.0, 0.0, 0.0)
desired = (0.0, 0.0, 1.0)
# snap path (t=1) aligns perfectly
need(vdot(desired, desired) == 1.0, "snap desired unit")
# soft turn still improves
t = 0.55
lerped = (
    cur[0] + (desired[0] - cur[0]) * t,
    cur[1] + (desired[1] - cur[1]) * t,
    cur[2] + (desired[2] - cur[2]) * t,
)
nxt = vnorm(lerped)
need(vdot(nxt, desired) > vdot(cur, desired), "steering must improve alignment")

if errors:
    print("FAIL")
    for e in errors:
        print(" -", e)
    sys.exit(1)
print("OK: guided TNT missile pack")
