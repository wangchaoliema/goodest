import {
  world,
  system,
  GameMode,
  EquipmentSlot,
} from "@minecraft/server";

const LAUNCHER = "guided:missile_launcher";
const MISSILE = "guided:missile";
const AMMO = "minecraft:firework_rocket";
const SPEED = 1.35;
const TURN = 0.28;
const LOCK_RANGE = 48;
const LIFE_TICKS = 200;
const BLAST = 5;

/** @typedef {{ missile: import("@minecraft/server").Entity, target?: import("@minecraft/server").Entity, owner?: import("@minecraft/server").Entity, age: number }} Track */

/** @type {Map<string, Track>} */
const tracks = new Map();
const exploded = new Set();

/** @param {import("@minecraft/server").Vector3} a @param {import("@minecraft/server").Vector3} b */
function sub(a, b) {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

/** @param {import("@minecraft/server").Vector3} a @param {import("@minecraft/server").Vector3} b */
function add(a, b) {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

/** @param {import("@minecraft/server").Vector3} v @param {number} s */
function scale(v, s) {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

/** @param {import("@minecraft/server").Vector3} v */
function len(v) {
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

/** @param {import("@minecraft/server").Vector3} v */
function norm(v) {
  const L = len(v);
  if (L < 1e-6) return { x: 0, y: 0, z: 0 };
  return scale(v, 1 / L);
}

/** @param {import("@minecraft/server").Vector3} a @param {import("@minecraft/server").Vector3} b */
function dot(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

/** @param {import("@minecraft/server").Vector3} a @param {import("@minecraft/server").Vector3} b @param {number} t */
function lerp(a, b, t) {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

/** @param {import("@minecraft/server").Entity | undefined} e */
function alive(e) {
  try {
    return !!e && e.isValid;
  } catch {
    return false;
  }
}

/** @param {import("@minecraft/server").Player} player */
function isCreative(player) {
  try {
    const mode = player.getGameMode();
    return mode === GameMode.Creative || mode === "Creative" || mode === "creative";
  } catch {
    return false;
  }
}

/** @param {import("@minecraft/server").Player} player */
function hasAmmo(player) {
  if (isCreative(player)) return true;
  try {
    const equip = player.getComponent("minecraft:equippable");
    const off = equip?.getEquipment(EquipmentSlot.Offhand);
    if (off?.typeId === AMMO) return true;
  } catch {}
  try {
    const inv = player.getComponent("minecraft:inventory")?.container;
    if (!inv) return false;
    for (let i = 0; i < inv.size; i++) {
      if (inv.getItem(i)?.typeId === AMMO) return true;
    }
  } catch {}
  return false;
}

/** @param {import("@minecraft/server").Player} player */
function consumeAmmo(player) {
  if (isCreative(player)) return true;
  try {
    const equip = player.getComponent("minecraft:equippable");
    const off = equip?.getEquipment(EquipmentSlot.Offhand);
    if (off?.typeId === AMMO) {
      if (off.amount <= 1) equip.setEquipment(EquipmentSlot.Offhand);
      else {
        off.amount -= 1;
        equip.setEquipment(EquipmentSlot.Offhand, off);
      }
      return true;
    }
  } catch {}
  try {
    const inv = player.getComponent("minecraft:inventory")?.container;
    if (!inv) return false;
    for (let i = 0; i < inv.size; i++) {
      const it = inv.getItem(i);
      if (it?.typeId !== AMMO) continue;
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

/**
 * Prefer crosshair entity, else nearest valid target in forward cone.
 * @param {import("@minecraft/server").Player} player
 */
function pickTarget(player) {
  try {
    const hits = player.getEntitiesFromViewDirection({ maxDistance: LOCK_RANGE });
    for (const h of hits) {
      const e = h.entity;
      if (!alive(e)) continue;
      if (e.id === player.id) continue;
      if (e.typeId === MISSILE) continue;
      if (e.getComponent("minecraft:projectile")) continue;
      return e;
    }
  } catch {}

  const look = player.getViewDirection();
  const eye = add(player.location, { x: 0, y: 1.5, z: 0 });
  let best = undefined;
  let bestScore = -1;
  try {
    const list = player.dimension.getEntities({
      location: eye,
      maxDistance: LOCK_RANGE,
      excludeTypes: [MISSILE, "minecraft:item", "minecraft:xp_orb", "minecraft:arrow"],
    });
    for (const e of list) {
      if (!alive(e) || e.id === player.id) continue;
      if (e.getComponent("minecraft:projectile")) continue;
      const to = norm(sub(e.location, eye));
      const align = dot(look, to);
      if (align < 0.35) continue;
      const dist = len(sub(e.location, eye));
      const score = align * 2 - dist / LOCK_RANGE;
      if (score > bestScore) {
        bestScore = score;
        best = e;
      }
    }
  } catch {}
  return best;
}

/**
 * @param {import("@minecraft/server").Entity} missile
 * @param {import("@minecraft/server").Vector3} location
 * @param {import("@minecraft/server").Entity | undefined} source
 */
function explodeMissile(missile, location, source) {
  try {
    if (missile.isValid) missile.remove();
  } catch {}
  try {
    missile.dimension.createExplosion(location, BLAST, {
      breaksBlocks: true,
      causesFire: false,
      source,
    });
  } catch (e) {
    console.warn(`[guided] explode ${e}`);
  }
}

/** @type {Map<string, number>} */
const lastFireAt = new Map();

/** @param {import("@minecraft/server").Player} player */
function tryFireMissile(player) {
  const now = Date.now();
  const prev = lastFireAt.get(player.id) ?? 0;
  if (now - prev < 400) return;
  lastFireAt.set(player.id, now);

  system.run(() => {
    try {
      fireMissile(player);
    } catch (e) {
      console.warn(`[guided] fire wrap ${e}`);
      try {
        player.sendMessage(`§c发射失败: ${e}`);
      } catch {}
    }
  });
}

/**
 * @param {import("@minecraft/server").Player} player
 * @param {import("@minecraft/server").Vector3} dir
 */
function spawnMissileEntity(player, dir) {
  const dim = player.dimension;
  const base = player.location;
  const candidates = [
    add(add(base, { x: 0, y: 1.62, z: 0 }), scale(dir, 1.6)),
    add(add(base, { x: 0, y: 1.4, z: 0 }), scale(dir, 2.2)),
    add(base, { x: 0, y: 2.2, z: 0 }),
    add(base, scale(dir, 2.5)),
  ];

  /** @type {Error | undefined} */
  let lastErr;
  for (const typeId of [MISSILE, "minecraft:snowball"]) {
    for (const loc of candidates) {
      try {
        const e = dim.spawnEntity(typeId, loc);
        return e;
      } catch (e) {
        lastErr = /** @type {Error} */ (e);
      }
    }
  }
  throw lastErr ?? new Error("spawn failed");
}

/** @param {import("@minecraft/server").Player} player */
function fireMissile(player) {
  if (!hasAmmo(player)) {
    try {
      player.sendMessage("§c需要烟花火箭作弹药（创造模式不需要）");
    } catch {}
    return;
  }

  const dir = norm(player.getViewDirection());
  const target = pickTarget(player);

  let missile;
  try {
    missile = spawnMissileEntity(player, dir);
  } catch (e) {
    console.warn(`[guided] fire ${e}`);
    try {
      player.sendMessage(`§c无法生成导弹: ${e}`);
    } catch {}
    return;
  }

  if (!consumeAmmo(player)) {
    try {
      missile.remove();
    } catch {}
    try {
      player.sendMessage("§c弹药消耗失败");
    } catch {}
    return;
  }

  try {
    const proj = missile.getComponent("minecraft:projectile");
    if (proj) {
      try {
        proj.owner = player;
      } catch {}
      try {
        proj.gravity = 0;
      } catch {}
      try {
        proj.shoot(scale(dir, SPEED), { uncertainty: 0 });
      } catch {
        proj.shoot(scale(dir, SPEED));
      }
    } else {
      try {
        missile.clearVelocity();
        missile.applyImpulse(scale(dir, SPEED));
      } catch {}
    }

    tracks.set(missile.id, {
      missile,
      target: target,
      owner: player,
      age: 0,
    });

    if (target) {
      player.sendMessage(`§a导弹锁定: ${target.typeId.replace("minecraft:", "")}`);
    } else {
      player.sendMessage("§e导弹直飞（未锁定目标，对准生物再试）");
    }
  } catch (e) {
    console.warn(`[guided] shoot ${e}`);
    try {
      player.sendMessage(`§c导弹发射异常: ${e}`);
    } catch {}
  }
}

// Custom Components V2: right-click usable item
system.beforeEvents.startup.subscribe((init) => {
  try {
    init.itemComponentRegistry.registerCustomComponent("guided:launcher", {
      onUse(ev) {
        const player = ev.source;
        if (player?.typeId === "minecraft:player") tryFireMissile(player);
      },
      onCompleteUse(ev) {
        const player = ev.source;
        if (player?.typeId === "minecraft:player") tryFireMissile(player);
      },
    });
  } catch (e) {
    console.warn(`[guided] register component ${e}`);
  }
});

// Fallbacks if custom component path is unavailable
world.afterEvents.itemUse.subscribe((ev) => {
  if (ev.itemStack?.typeId !== LAUNCHER) return;
  if (ev.source?.typeId !== "minecraft:player") return;
  tryFireMissile(ev.source);
});

try {
  world.afterEvents.itemCompleteUse.subscribe((ev) => {
    if (ev.itemStack?.typeId !== LAUNCHER) return;
    if (ev.source?.typeId !== "minecraft:player") return;
    tryFireMissile(ev.source);
  });
} catch {}

world.afterEvents.playerSpawn.subscribe((ev) => {
  if (!ev.initialSpawn) return;
  try {
    ev.player.sendMessage("§a[制导导弹] 脚本已加载：主手拿发射器，准备烟花火箭，按右键开火");
  } catch {}
});

system.runInterval(() => {
  for (const [id, track] of [...tracks.entries()]) {
    const m = track.missile;
    if (!alive(m)) {
      tracks.delete(id);
      continue;
    }

    track.age += 1;
    if (track.age > LIFE_TICKS) {
      tracks.delete(id);
      explodeMissile(m, m.location, alive(track.owner) ? track.owner : undefined);
      continue;
    }

    try {
      m.dimension.spawnParticle("minecraft:basic_smoke_particle", m.location);
    } catch {}

    if (!alive(track.target)) {
      track.target = undefined;
      if (alive(track.owner) && track.owner.typeId === "minecraft:player") {
        track.target = pickTarget(/** @type {import("@minecraft/server").Player} */ (track.owner));
      }
    }

    const target = track.target;
    if (!alive(target)) continue;

    try {
      const aimPoint = add(target.location, { x: 0, y: 0.9, z: 0 });
      const desired = scale(norm(sub(aimPoint, m.location)), SPEED);
      const cur = m.getVelocity();
      const next = scale(norm(lerp(cur, desired, TURN)), SPEED);
      const proj = m.getComponent("minecraft:projectile");
      if (proj) proj.shoot(next);
    } catch (e) {
      console.warn(`[guided] steer ${e}`);
    }

    try {
      const d = len(sub(target.location, m.location));
      if (d < 1.4) {
        tracks.delete(id);
        if (exploded.has(id)) continue;
        exploded.add(id);
        explodeMissile(m, m.location, alive(track.owner) ? track.owner : undefined);
        exploded.delete(id);
      }
    } catch {}
  }
}, 1);

world.afterEvents.projectileHitBlock.subscribe((ev) => {
  const id = ev.projectile?.id;
  if (!id || (!tracks.has(id) && ev.projectile?.typeId !== MISSILE)) return;
  if (exploded.has(id)) return;
  exploded.add(id);
  tracks.delete(id);
  system.run(() => {
    explodeMissile(ev.projectile, ev.location, ev.source);
    exploded.delete(id);
  });
});

world.afterEvents.projectileHitEntity.subscribe((ev) => {
  const id = ev.projectile?.id;
  if (!id || (!tracks.has(id) && ev.projectile?.typeId !== MISSILE)) return;
  if (exploded.has(id)) return;
  exploded.add(id);
  tracks.delete(id);
  system.run(() => {
    explodeMissile(ev.projectile, ev.location, ev.source);
    exploded.delete(id);
  });
});

console.warn("[guided] ready — craft launcher, hold firework rockets, right-click to fire");
