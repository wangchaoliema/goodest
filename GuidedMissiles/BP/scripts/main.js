/**
 * Guided Missile System (gms) — Bedrock Script API
 * Requires Beta APIs. @minecraft/server 2.8+ / server-ui 2.0+
 */
import {
  world,
  system,
  ItemStack,
  GameMode,
  EquipmentSlot,
} from "@minecraft/server";
import { ModalFormData } from "@minecraft/server-ui";

const NS = "gms";
const LIFE_TICKS = 30 * 20;
const LOCK_TICKS = 40; // 2s radar lock
const HEAT_RANGE = 48;
const RADAR_RANGE = 128;
const LASER_RANGE = 96;
const N_PN = 4; // proportional navigation constant

const IDS = {
  heat: `${NS}:heat_seeker`,
  radar: `${NS}:radar_guided`,
  laser: `${NS}:laser_guided`,
  gps: `${NS}:gps_guided`,
  bomblet: `${NS}:cluster_bomblet`,
  itemHeat: `${NS}:heat_seeker_missile`,
  itemRadar: `${NS}:radar_guided_missile`,
  itemLaser: `${NS}:laser_guided_missile`,
  itemGps: `${NS}:gps_guided_missile`,
  radarDes: `${NS}:radar_designator`,
  laserDes: `${NS}:laser_designator`,
  tablet: `${NS}:targeting_tablet`,
};

const WARHEADS = ["he", "penetrator", "cluster"];
const MISSILE_TYPES = [
  { id: IDS.heat, label: "红外制导", speed: 1.2, turn: 0.35 },
  { id: IDS.radar, label: "雷达制导", speed: 1.5, turn: 0.22 },
  { id: IDS.laser, label: "激光制导", speed: 1.3, turn: 0.4 },
  { id: IDS.gps, label: "GPS制导", speed: 1.0, turn: 0.15 },
];

/** @typedef {{ x: number, y: number, z: number }} Vec3 */

/** @type {Map<string, MissileState>} */
const missiles = new Map();
/** @type {Map<string, { targetId: string, progress: number, marker?: string }>} */
const radarLocks = new Map();
/** @type {Map<string, boolean>} */
const laserActive = new Map();
/** players currently holding RMB on laser/radar designator */
/** @type {Set<string>} */
const designatorHolding = new Set();
/** @type {Map<string, string>} */
const preferredWarhead = new Map();
/** @type {Map<string, { x: number, y: number, z: number }>} */
const gpsCoords = new Map();

/**
 * @typedef {object} MissileState
 * @property {string} id
 * @property {string} typeId
 * @property {string} ownerId
 * @property {Vec3} vel
 * @property {number} age
 * @property {string} warhead
 * @property {number} speed
 * @property {number} turn
 * @property {string=} targetId
 * @property {Vec3=} targetPos
 * @property {Vec3=} gpsTarget
 * @property {number=} gpsPhase
 * @property {number=} penetrateLeft
 * @property {boolean=} clustered
 */

function v(x = 0, y = 0, z = 0) {
  return { x, y, z };
}
function add(a, b) {
  return v(a.x + b.x, a.y + b.y, a.z + b.z);
}
function sub(a, b) {
  return v(a.x - b.x, a.y - b.y, a.z - b.z);
}
function scale(a, s) {
  return v(a.x * s, a.y * s, a.z * s);
}
function dot(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}
function mag(a) {
  return Math.sqrt(dot(a, a));
}
function norm(a) {
  const m = mag(a);
  return m < 1e-8 ? v(0, 0, 0) : scale(a, 1 / m);
}
function lerp(a, b, t) {
  return add(a, scale(sub(b, a), t));
}
function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

/** Proportional Navigation: steer velocity toward LOS with gain N. */
function proportionalNav(pos, vel, tgtPos, tgtVel, speed, turnAuth, N = N_PN) {
  const r = sub(tgtPos, pos);
  const dist = mag(r);
  if (dist < 0.05) return scale(norm(vel), speed);

  const vT = tgtVel ?? v();
  const vM = mag(vel) < 1e-4 ? scale(norm(r), speed) : vel;
  const vR = sub(vT, vM);
  const los = norm(r);
  // LOS rate proxy: component of relative vel perpendicular to LOS
  const closing = -dot(vR, los);
  const vPerp = sub(vR, scale(los, -closing));
  // a_cmd ≈ N * Vc * λ̇ ; discrete blend toward commanded direction
  const cmd = norm(add(los, scale(vPerp, (N * 0.02) / Math.max(dist, 1))));
  const blend = clamp(turnAuth * (N / 3), 0.05, 0.95);
  return scale(norm(lerp(norm(vM), cmd, blend)), speed);
}

function isCreative(player) {
  try {
    return player.getGameMode() === GameMode.Creative;
  } catch {
    return false;
  }
}

function handItem(player) {
  try {
    return player
      .getComponent("minecraft:equippable")
      ?.getEquipment(EquipmentSlot.Mainhand);
  } catch {
    return undefined;
  }
}

function consumeOne(player, typeId) {
  if (isCreative(player)) return true;
  try {
    const inv = player.getComponent("minecraft:inventory")?.container;
    if (!inv) return false;
    for (let i = 0; i < inv.size; i++) {
      const it = inv.getItem(i);
      if (it?.typeId !== typeId) continue;
      if (it.amount <= 1) inv.setItem(i);
      else {
        it.amount -= 1;
        inv.setItem(i, it);
      }
      return true;
    }
  } catch {}
  return false;
}

function playerById(id) {
  try {
    return world.getEntity(id);
  } catch {
    return undefined;
  }
}

function isHotEntity(e) {
  if (!e?.isValid) return false;
  if (e.typeId?.startsWith(`${NS}:`)) return false;
  try {
    if (e.getComponent("minecraft:onfire")) return true;
  } catch {}
  const hot = [
    "minecraft:blaze",
    "minecraft:magma_cube",
    "minecraft:ghast",
    "minecraft:wither",
    "minecraft:ender_dragon",
    "minecraft:tnt",
    "minecraft:creeper",
    "minecraft:lava_slime",
  ];
  if (hot.includes(e.typeId)) return true;
  try {
    const block = e.dimension.getBlock(e.location);
    const below = e.dimension.getBlock({
      x: Math.floor(e.location.x),
      y: Math.floor(e.location.y) - 1,
      z: Math.floor(e.location.z),
    });
    const ids = [block?.typeId, below?.typeId];
    if (ids.some((id) => id && (id.includes("lava") || id.includes("fire") || id.includes("magma")))) {
      return true;
    }
  } catch {}
  return false;
}

function nearestHeatTarget(missile, range) {
  const loc = missile.location;
  let best;
  let bestD = range;
  for (const e of missile.dimension.getEntities({
    location: loc,
    maxDistance: range,
  })) {
    if (e.id === missile.id) continue;
    if (!isHotEntity(e)) continue;
    const d = mag(sub(e.location, loc));
    if (d < bestD) {
      bestD = d;
      best = e;
    }
  }
  return best;
}

function viewRayPoint(player, maxDist) {
  try {
    const hits = player.getEntitiesFromViewDirection({ maxDistance: maxDist });
    if (hits?.length) {
      const h = hits[0];
      return {
        pos: h.entity.location,
        entity: h.entity,
        dist: h.distance,
      };
    }
  } catch {}
  try {
    const blockHit = player.getBlockFromViewDirection({ maxDistance: maxDist });
    if (blockHit?.block) {
      const b = blockHit.block;
      return {
        pos: {
          x: b.location.x + 0.5,
          y: b.location.y + 0.5,
          z: b.location.z + 0.5,
        },
        dist: blockHit.distance,
      };
    }
  } catch {}
  const dir = player.getViewDirection();
  return { pos: add(player.getHeadLocation(), scale(dir, maxDist)), dist: maxDist };
}

function spawnMissile(typeId, owner, origin, vel, extra = {}) {
  const def = MISSILE_TYPES.find((m) => m.id === typeId) ?? MISSILE_TYPES[0];
  const warhead = extra.warhead ?? preferredWarhead.get(owner.id) ?? "he";
  let ent;
  try {
    ent = owner.dimension.spawnEntity(typeId, origin);
  } catch (e) {
    console.warn(`[gms] spawn ${typeId}: ${e}`);
    return;
  }
  const state = {
    id: ent.id,
    typeId,
    ownerId: owner.id,
    vel: scale(norm(vel), def.speed),
    age: 0,
    warhead,
    speed: def.speed,
    turn: def.turn,
    penetrateLeft: warhead === "penetrator" ? 5 : 0,
    ...extra,
  };
  missiles.set(ent.id, state);
  try {
    ent.setDynamicProperty("gms:owner", owner.id);
    ent.setDynamicProperty("gms:warhead", warhead);
  } catch {}
  return ent;
}

function launchFromPlayer(player, typeId, extra = {}) {
  const head = player.getHeadLocation();
  const dir = player.getViewDirection();
  const origin = add(head, scale(dir, 1.2));
  return spawnMissile(typeId, player, origin, dir, extra);
}

function detonate(ent, state, at) {
  const dim = ent.dimension;
  const loc = at ?? ent.location;
  const owner = playerById(state.ownerId);
  missiles.delete(state.id);
  try {
    if (ent.isValid) ent.remove();
  } catch {}

  if (state.warhead === "cluster" && !state.clustered) {
    disperseCluster(dim, loc, owner, state);
    return;
  }

  const radius = state.typeId === IDS.bomblet ? 2.2 : 4;
  try {
    dim.createExplosion(loc, radius, {
      breaksBlocks: true,
      causesFire: state.warhead === "he",
      source: owner,
    });
  } catch (e) {
    console.warn(`[gms] explode: ${e}`);
  }
}

function disperseCluster(dim, loc, owner, parent) {
  // 8 bomblets over ~15×15
  const offsets = [
    [0, 0],
    [5, 0],
    [-5, 0],
    [0, 5],
    [0, -5],
    [5, 5],
    [-5, 5],
    [5, -5],
  ];
  for (const [ox, oz] of offsets) {
    const pos = v(loc.x + ox * 0.3, loc.y, loc.z + oz * 0.3);
    let b;
    try {
      b = dim.spawnEntity(IDS.bomblet, pos);
    } catch {
      continue;
    }
    const target = v(loc.x + ox, loc.y - 1, loc.z + oz);
    missiles.set(b.id, {
      id: b.id,
      typeId: IDS.bomblet,
      ownerId: parent.ownerId,
      vel: scale(norm(sub(target, pos)), 0.6),
      age: 0,
      warhead: "he",
      speed: 0.6,
      turn: 0.5,
      gpsTarget: target,
      clustered: true,
      penetrateLeft: 0,
    });
  }
  try {
    dim.createExplosion(loc, 1.5, {
      breaksBlocks: false,
      causesFire: false,
      source: owner,
    });
  } catch {}
}

function solidBlock(dim, pos) {
  try {
    const b = dim.getBlock({
      x: Math.floor(pos.x),
      y: Math.floor(pos.y),
      z: Math.floor(pos.z),
    });
    if (!b || b.isAir || b.typeId === "minecraft:water" || b.typeId === "minecraft:lava") {
      return undefined;
    }
    // pass non-solid-ish
    if (b.typeId.includes("fire") || b.typeId.includes("torch") || b.typeId.includes("air")) {
      return undefined;
    }
    return b;
  } catch {
    return undefined;
  }
}

function entityHitNear(missile, excludeId) {
  try {
    for (const e of missile.dimension.getEntities({
      location: missile.location,
      maxDistance: 0.7,
    })) {
      if (e.id === missile.id || e.id === excludeId) continue;
      if (e.typeId?.startsWith(`${NS}:`)) continue;
      return e;
    }
  } catch {}
  return undefined;
}

function gpsSteer(state, pos) {
  const tgt = state.gpsTarget;
  if (!tgt) return scale(norm(state.vel), state.speed);
  const to = sub(tgt, pos);
  const horiz = Math.hypot(to.x, to.z);
  const phase = state.gpsPhase ?? 0;
  // phase 0 climb/cruise, 1 terminal dive
  if (phase === 0) {
    const cruiseY = Math.max(pos.y, tgt.y + 28);
    const aim = v(tgt.x, cruiseY, tgt.z);
    if (horiz < 18) state.gpsPhase = 1;
    return proportionalNav(pos, state.vel, aim, v(), state.speed, state.turn, 3);
  }
  // terminal dive — steep PN into impact point
  const dive = v(tgt.x, tgt.y, tgt.z);
  return proportionalNav(pos, state.vel, dive, v(), state.speed * 1.15, 0.55, 5);
}

function tickMissile(ent, state) {
  state.age += 1;
  if (state.age > LIFE_TICKS) {
    detonate(ent, state);
    return;
  }

  const pos = ent.location;
  let targetPos;
  let targetVel = v();
  let targetEnt;

  if (state.typeId === IDS.heat) {
    targetEnt = nearestHeatTarget(ent, HEAT_RANGE);
    if (targetEnt) {
      targetPos = targetEnt.location;
      try {
        targetVel = targetEnt.getVelocity();
      } catch {}
    }
  } else if (state.typeId === IDS.radar) {
    if (state.targetId) {
      targetEnt = playerById(state.targetId);
      if (targetEnt?.isValid) {
        targetPos = targetEnt.location;
        state.targetPos = { ...targetPos };
        try {
          targetVel = targetEnt.getVelocity();
        } catch {}
      } else if (state.targetPos) {
        targetPos = state.targetPos; // BVR last-known
      }
    } else if (state.targetPos) {
      targetPos = state.targetPos;
    }
  } else if (state.typeId === IDS.laser) {
    const owner = playerById(state.ownerId);
    if (owner?.isValid && laserActive.get(owner.id)) {
      const ray = viewRayPoint(owner, LASER_RANGE);
      targetPos = ray.pos;
      // beam FX for operator
      try {
        owner.spawnParticle("minecraft:end_rod", ray.pos);
      } catch {}
    } else {
      // coast on last velocity if laser dropped
      targetPos = undefined;
    }
  } else if (state.typeId === IDS.gps || state.typeId === IDS.bomblet) {
    state.vel = state.typeId === IDS.gps ? gpsSteer(state, pos) : proportionalNav(
      pos,
      state.vel,
      state.gpsTarget ?? add(pos, state.vel),
      v(),
      state.speed,
      state.turn,
      3
    );
  }

  if (targetPos && state.typeId !== IDS.gps && state.typeId !== IDS.bomblet) {
    state.vel = proportionalNav(pos, state.vel, targetPos, targetVel, state.speed, state.turn);
  } else if (!targetPos && state.typeId !== IDS.gps && state.typeId !== IDS.bomblet) {
    // keep speed, slight gravity sag for laser coast / heat search
    state.vel = add(scale(norm(state.vel), state.speed), v(0, -0.01, 0));
    state.vel = scale(norm(state.vel), state.speed);
  }

  const next = add(pos, state.vel);
  const block = solidBlock(ent.dimension, next);
  if (block) {
    if (state.warhead === "penetrator" && (state.penetrateLeft ?? 0) > 0) {
      state.penetrateLeft -= 1;
      try {
        block.setType("minecraft:air");
      } catch {}
      // punch through
    } else {
      detonate(ent, state, next);
      return;
    }
  }

  const hitE = entityHitNear(
    { dimension: ent.dimension, location: next, id: ent.id },
    state.ownerId
  );
  // grace period so shooter isn't instantly hit
  if (hitE && state.age > 8) {
    detonate(ent, state, next);
    return;
  }

  try {
    ent.teleport(next, { facingLocation: add(next, state.vel) });
  } catch {
    detonate(ent, state, pos);
    return;
  }

  // trail
  try {
    ent.dimension.spawnParticle("minecraft:basic_smoke_particle", pos);
  } catch {}
}

system.runInterval(() => {
  for (const [id, state] of [...missiles.entries()]) {
    let ent;
    try {
      ent = world.getEntity(id);
    } catch {
      missiles.delete(id);
      continue;
    }
    if (!ent?.isValid) {
      missiles.delete(id);
      continue;
    }
    try {
      tickMissile(ent, state);
    } catch (e) {
      console.warn(`[gms] tick ${e}`);
      missiles.delete(id);
    }
  }

  // radar lock progress + marker (operator-only particle)
  for (const player of world.getPlayers()) {
    const lock = radarLocks.get(player.id);
    if (!lock) continue;
    const tgt = playerById(lock.targetId);
    if (!tgt?.isValid) {
      radarLocks.delete(player.id);
      continue;
    }
    try {
      let hy = tgt.location.y + 2.2;
      try {
        hy = tgt.getHeadLocation().y + 0.45;
      } catch {}
      const mark = { x: tgt.location.x, y: hy, z: tgt.location.z };
      // only the locking player sees these particles
      player.spawnParticle("minecraft:redstone_ore_dust_particle", mark);
      player.spawnParticle("minecraft:basic_crit_particle", mark);
    } catch {}
  }
}, 1);

// --- item use: launch / tools ---
world.afterEvents.itemUse.subscribe((ev) => {
  const player = ev.source;
  const id = ev.itemStack?.typeId;
  if (!id?.startsWith(`${NS}:`)) return;

  system.run(() => {
    try {
      if (id === IDS.tablet) {
        openTablet(player);
        return;
      }
      if (id === IDS.radarDes) {
        designatorHolding.add(player.id);
        tryRadarLock(player);
        return;
      }
      if (id === IDS.laserDes) {
        // hold RMB is primary (itemStartUse); tap also arms beam briefly
        designatorHolding.add(player.id);
        laserActive.set(player.id, true);
        try {
          player.onScreenDisplay.setActionBar("§a激光指示器 — 按住右键持续照射");
        } catch {}
        paintLaserBeam(player);
        return;
      }
      if (id === IDS.itemHeat) {
        if (!isCreative(player) && !consumeOne(player, id)) return;
        launchFromPlayer(player, IDS.heat);
        player.sendMessage("§6红外导弹已发射 — 搜寻高温目标");
        return;
      }
      if (id === IDS.itemRadar) {
        const lock = radarLocks.get(player.id);
        if (!lock || lock.progress < LOCK_TICKS) {
          player.sendMessage("§c需要雷达锁定（指示器对准目标保持 2 秒）");
          return;
        }
        if (!isCreative(player) && !consumeOne(player, id)) return;
        const tgt = playerById(lock.targetId);
        launchFromPlayer(player, IDS.radar, {
          targetId: lock.targetId,
          targetPos: tgt ? { ...tgt.location } : undefined,
        });
        player.sendMessage("§b雷达导弹已发射 — 超视距追踪");
        return;
      }
      if (id === IDS.itemLaser) {
        if (!isCreative(player) && !consumeOne(player, id)) return;
        launchFromPlayer(player, IDS.laser);
        player.sendMessage("§a激光导弹已发射 — 用激光指示器持续照射引导");
        return;
      }
      if (id === IDS.itemGps) {
        player.sendMessage("§e请使用目标定位平板输入坐标并发射 GPS 导弹");
      }
    } catch (e) {
      console.warn(`[gms] use ${e}`);
    }
  });
});

world.afterEvents.itemStartUse.subscribe((ev) => {
  const id = ev.itemStack?.typeId;
  const player = ev.source;
  if (id === IDS.laserDes) {
    designatorHolding.add(player.id);
    laserActive.set(player.id, true);
    try {
      player.onScreenDisplay.setActionBar("§a激光指示器 — 照射中");
    } catch {}
  }
  if (id === IDS.radarDes) {
    designatorHolding.add(player.id);
    tryRadarLock(player, true);
  }
});

world.afterEvents.itemStopUse.subscribe((ev) => {
  const player = ev.source;
  const id = ev.itemStack?.typeId;
  designatorHolding.delete(player.id);
  if (id === IDS.laserDes || id === undefined) {
    laserActive.delete(player.id);
  }
});

/** paint end-rod beam along view ray (operator-only particles) */
function paintLaserBeam(player) {
  const ray = viewRayPoint(player, LASER_RANGE);
  try {
    const dir = player.getViewDirection();
    const head = player.getHeadLocation();
    const max = Math.max(2, Math.min(ray.dist ?? LASER_RANGE, LASER_RANGE));
    for (let i = 1; i < max; i += 1.5) {
      player.spawnParticle("minecraft:end_rod", add(head, scale(dir, i)));
    }
    player.spawnParticle("minecraft:basic_crit_particle", ray.pos);
    player.onScreenDisplay.setActionBar(
      `§a激光照射 §f${max.toFixed(0)}m §7→ 引导激光导弹`
    );
  } catch {}
}

function tryRadarLock(player, holding = false) {
  const ray = viewRayPoint(player, RADAR_RANGE);
  if (!ray.entity || ray.entity.id === player.id) {
    if (!holding) {
      try {
        player.onScreenDisplay.setActionBar("§7雷达：无目标");
      } catch {}
    }
    return;
  }
  const ent = ray.entity;
  let lock = radarLocks.get(player.id);
  if (!lock || lock.targetId !== ent.id) {
    lock = { targetId: ent.id, progress: 0 };
    radarLocks.set(player.id, lock);
  }
  lock.progress += holding ? 1 : 5;
  if (lock.progress >= LOCK_TICKS) {
    lock.progress = LOCK_TICKS;
    try {
      player.onScreenDisplay.setActionBar(
        `§c锁定 §f${ent.typeId.replace("minecraft:", "")} §7[就绪]`
      );
    } catch {}
  } else {
    const pct = Math.floor((lock.progress / LOCK_TICKS) * 100);
    try {
      player.onScreenDisplay.setActionBar(`§e锁定中… ${pct}%`);
    } catch {}
  }
}

// hold-to-use designators each tick
system.runInterval(() => {
  for (const player of world.getPlayers()) {
    const item = handItem(player);
    const holding = designatorHolding.has(player.id);

    if (item?.typeId === IDS.laserDes) {
      // RMB hold (startUse) or sneak fallback
      if (holding || laserActive.get(player.id) || player.isSneaking) {
        laserActive.set(player.id, true);
        paintLaserBeam(player);
      }
    } else if (laserActive.has(player.id) && !holding) {
      laserActive.delete(player.id);
    }

    if (item?.typeId === IDS.radarDes && (holding || player.isSneaking)) {
      tryRadarLock(player, true);
    }
  }
}, 1);

async function openTablet(player) {
  const prev = gpsCoords.get(player.id) ?? {
    x: Math.floor(player.location.x),
    y: Math.floor(player.location.y),
    z: Math.floor(player.location.z),
  };
  const wh = preferredWarhead.get(player.id) ?? "he";
  const form = new ModalFormData()
    .title("目标定位平板")
    .textField("X 坐标", "X", String(prev.x))
    .textField("Y 坐标", "Y", String(prev.y))
    .textField("Z 坐标", "Z", String(prev.z))
    .dropdown(
      "导弹类型",
      MISSILE_TYPES.map((m) => m.label),
      3
    )
    .dropdown("战斗部", ["高爆 (HE)", "钻地", "集束"], Math.max(0, WARHEADS.indexOf(wh)));

  let res;
  try {
    res = await form.show(player);
  } catch (e) {
    console.warn(`[gms] ui ${e}`);
    return;
  }
  if (res.canceled || !res.formValues) return;

  const x = Number(res.formValues[0]);
  const y = Number(res.formValues[1]);
  const z = Number(res.formValues[2]);
  const typeIdx = Number(res.formValues[3]) || 0;
  const whIdx = Number(res.formValues[4]) || 0;
  if (![x, y, z].every((n) => Number.isFinite(n))) {
    player.sendMessage("§c坐标无效");
    return;
  }
  gpsCoords.set(player.id, { x, y, z });
  const warhead = WARHEADS[whIdx] ?? "he";
  preferredWarhead.set(player.id, warhead);

  const kind = MISSILE_TYPES[typeIdx] ?? MISSILE_TYPES[3];
  const itemMap = {
    [IDS.heat]: IDS.itemHeat,
    [IDS.radar]: IDS.itemRadar,
    [IDS.laser]: IDS.itemLaser,
    [IDS.gps]: IDS.itemGps,
  };
  const need = itemMap[kind.id];
  if (!isCreative(player) && !consumeOne(player, need)) {
    player.sendMessage(`§c缺少导弹物品：${kind.label}`);
    return;
  }

  const extra = { warhead };
  if (kind.id === IDS.gps) {
    extra.gpsTarget = { x, y, z };
    extra.gpsPhase = 0;
  } else if (kind.id === IDS.radar) {
    const lock = radarLocks.get(player.id);
    if (lock?.progress >= LOCK_TICKS) {
      extra.targetId = lock.targetId;
      const t = playerById(lock.targetId);
      extra.targetPos = t ? { ...t.location } : { x, y, z };
    } else {
      extra.targetPos = { x, y, z };
    }
  } else if (kind.id === IDS.heat || kind.id === IDS.laser) {
    // still launch; heat acquires, laser needs designator
  }

  launchFromPlayer(player, kind.id, extra);
  player.sendMessage(
    `§a已发射 ${kind.label} → §f${x.toFixed(0)} ${y.toFixed(0)} ${z.toFixed(0)} §7[${warhead}]`
  );
}

// give kit command-ish: /scriptevent gms:kit
system.afterEvents.scriptEventReceive.subscribe((ev) => {
  if (ev.id !== "gms:kit") return;
  const p = ev.sourceEntity;
  if (!p || p.typeId !== "minecraft:player") return;
  const items = [
    IDS.itemHeat,
    IDS.itemRadar,
    IDS.itemLaser,
    IDS.itemGps,
    IDS.radarDes,
    IDS.laserDes,
    IDS.tablet,
    `${NS}:seeker_head`,
  ];
  const inv = p.getComponent("minecraft:inventory")?.container;
  if (!inv) return;
  for (const id of items) {
    try {
      inv.addItem(new ItemStack(id, 4));
    } catch (e) {
      console.warn(`[gms] kit ${id}: ${e}`);
    }
  }
  p.sendMessage("§a制导导弹套件已发放");
});

console.warn("[gms] Guided Missile System ready — Beta APIs required");
