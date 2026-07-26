#!/usr/bin/env python3
"""ponytail: sanity check for guided missile pack."""
from __future__ import annotations

import json
import re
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
deps = manifest.get("dependencies", [])
need(
    any(d.get("module_name") == "@minecraft/server" for d in deps),
    "must depend on @minecraft/server",
)
need(
    any(d.get("module_name") == "@minecraft/server-ui" for d in deps),
    "must depend on @minecraft/server-ui for tablet UI",
)

script = BP / "scripts" / "main.js"
need(script.is_file(), "scripts/main.js missing")
text = script.read_text(encoding="utf-8")
need("proportionalNav" in text, "PN guidance missing")
need("createExplosion" in text, "explosion missing")
need("ModalFormData" in text, "tablet UI missing")
need("LIFE_TICKS" in text, "self-destruct timer missing")
need("heat_seeker" in text and "NS = \"gms\"" in text, "heat seeker id")
need("radar_guided" in text, "radar id")
need("laser_guided" in text, "laser id")
need("gps_guided" in text, "gps id")

# basic JS syntax: balanced braces / no obvious typos
need(text.count("{") == text.count("}"), "unbalanced { } in main.js")
need(text.count("(") == text.count(")"), "unbalanced ( ) in main.js")
need("import {" in text, "ES module import required")

for name, ident in [
    ("heat_seeker.json", "gms:heat_seeker"),
    ("radar_guided.json", "gms:radar_guided"),
    ("laser_guided.json", "gms:laser_guided"),
    ("gps_guided.json", "gms:gps_guided"),
]:
    ent = load(BP / "entities" / name)
    desc = ent.get("minecraft:entity", {}).get("description", {})
    comps = ent.get("minecraft:entity", {}).get("components", {})
    got = desc.get("identifier")
    need(got == ident, f"{name} identifier {got!r} != {ident!r}")
    need(desc.get("is_summonable") is True, f"{name} must be summonable for spawnEntity")
    grav = comps.get("minecraft:projectile", {}).get("gravity")
    need(grav is not None and float(grav) == 0.0, f"{name} projectile gravity must be 0")

for item in [
    "heat_seeker_missile",
    "radar_guided_missile",
    "laser_guided_missile",
    "gps_guided_missile",
    "radar_designator",
    "laser_designator",
    "targeting_tablet",
    "seeker_head",
]:
    need((BP / "items" / f"{item}.json").is_file(), f"missing item {item}")

# interactive items use custom component gms:use (1.21.90+ / 1.26 style)
for item in (
    "heat_seeker_missile",
    "radar_guided_missile",
    "laser_guided_missile",
    "gps_guided_missile",
    "targeting_tablet",
    "laser_designator",
    "radar_designator",
):
    comps = load(BP / "items" / f"{item}.json").get("minecraft:item", {}).get("components", {})
    need("gms:use" in comps, f"{item} missing gms:use custom component")

laser = load(BP / "items" / "laser_designator.json").get("minecraft:item", {}).get("components", {})
need(laser.get("minecraft:use_animation") == "spyglass", "laser must use spyglass animation")
need("minecraft:use_modifiers" in laser, "laser needs use_modifiers for hold/zoom")
need("registerCustomComponent" in text, "must register gms:use in startup")
need("handleGmsUse" in text, "unified use handler missing")
need("setFov" in text, "spyglass FOV zoom missing")
need("LASER_RANGE_SCOPED" in text, "scoped laser range missing")
need("openTablet" in text and "runTimeout" in text, "tablet must defer UI open")

rp = load(RP / "manifest.json")
need(rp.get("header", {}).get("uuid") == "732f6dd7-1c95-43ca-a559-1baf28819067", "RP uuid mismatch vs BP dep")

# no forbidden patterns
need(not re.search(r"\bI'm sorry I cannot\b", text), "unexpected")

if errors:
    print("FAIL")
    for e in errors:
        print(" -", e)
    sys.exit(1)
print("OK: guided missile pack")
