import {
  world,
  system,
  GameMode,
  EquipmentSlot,
} from "@minecraft/server";

const LAUNCHER = "guided:missile_launcher";
const MISSILE = "guided:missile";
const AMMO = "minecraft:firework_rocket";
const SPEED = 2.0;
const TURN = 0.55;
const LOCK_RANGE = 48;
const LIFE_TICKS = 200;
const BLAST = 5;
const FUSE = 1.75;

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
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  return {
    x: a.x + (b.x - a.x) * k,
    y: a.y + (b.y - a.y) * k,
    z: a.z + (b.z - a.z) * k,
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

/** @param {import("@minecraft/server").Entity} e */
function isLockable(e, ownerId) {
  if (!alive(e)) return false;
  if (e.id === ownerId) return false;
  if (e.typeId === MISSILE) return false;
  if (e.typeId === "minecraft:item" || e.typeId === "minecraft:xp_orb") return false;
  if (e.typeId === "minecraft:arrow" || e.typeId === "minecraft:snowball") return false;
  if (e.getComponent("minecraft:projectile")) return false;
  return true;
}

/**
 * Prefer crosshair entity, else nearest valid target in forward cone.
 * @param {import("@minecraft/server").Player} player
 */
function pickTarget(player) {
  try {
    const hits = player.getEntitiesFromViewDirection({ maxDistance: LOCK_RANGE });
    for (const h of hits) {
      if (isLockable(h.entity, player.id)) return h.entity;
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
      excludeTypes: [MISSILE, "minecraft:item", "minecraft:xp_orb", "minecraft:arrow", "minecraft:snowball"],
    });
    for (const e of list) {
      if (!isLockable(e, player.id)) continue;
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
  const dim = missile.dimension;
  try {
    if (missile.isValid) missile.remove();
  } catch {}
  try {
    dim.createExplosion(location, BLAST, {
      breaksBlocks: true,
      causesFire: false,
      source,
    });
  } catch (e) {
    console.warn(`[guided] explode ${e}`);
  }
}

/** @param {string} id */
function detonateTracked(id, projectile, location, source) {
  if (exploded.has(id)) return;
  exploded.add(id);
  tracks.delete(id);
  system.run(() => {
    try {
      explodeMissile(projectile, location, source);
    } finally {
      exploded.delete(id);
    }
  });
}

/**
 * Lead + snap pursuit so the bomb closes instead of orbiting.
 * @param {import("@minecraft/server").Entity} missile
 * @param {import("@minecraft/server").Entity} target
 */
function steerAt(missile, target) {
  const body = add(target.location, { x: 0, y: 0.9, z: 0 });
  let tv = { x: 0, y: 0, z: 0 };
  try {
    tv = target.getVelocity();
  } catch {}

  const offset = sub(body, missile.location);
  const dist = len(offset);
  if (dist < FUSE) return { hit: true, dist };

  // lead time in ticks (velocity is blocks/tick)
  const eta = Math.min(dist / SPEED, 10);
  const aim = add(body, scale(tv, eta));
  const toAim = sub(aim, missile.location);
  const spd = dist < 6 ? SPEED * 1.35 : SPEED;
  const desired = scale(norm(toAim), spd);

  const cur = missile.getVelocity();
  const curN = norm(cur);
  const desN = norm(desired);
  const align = dot(curN, desN);

  // near target or badly misaligned: replace velocity (kills circular pursuit)
  let t = TURN;
  if (dist < 6 || align < 0.2) t = 1;
  else if (align < 0.6) t = Math.min(1, TURN + 0.25);

  const next = t >= 0.999 ? desired : scale(norm(lerp(cur, desired, t)), spd);
  const proj = missile.getComponent("minecraft:projectile");
  if (proj) {
    try {
      proj.gravity = 0;
    } catch {}
    proj.shoot(next, { uncertainty: 0 });
  } else {
    missile.clearVelocity();
    missile.applyImpulse(next);
  }
  return { hit: false, dist };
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
    add(add(base, { x: 0, y: 1.62, z: 0 }), scale(dir, 1.8)),
    add(add(base, { x: 0, y: 1.5, z: 0 }), scale(dir, 2.4)),
    add(base, { x: 0, y: 2.3, z: 0 }),
  ];

  /** @type {Error | undefined} */
  let lastErr;
  for (const loc of candidates) {
    try {
      return dim.spawnEntity(MISSILE, loc);
    } catch (e) {
      lastErr = /** @type {Error} */ (e);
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
      player.sendMessage(`§c无法生成TNT导弹: ${e}`);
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
    if (!proj) {
      player.sendMessage("§cTNT导弹缺少 projectile 组件");
      missile.remove();
      return;
    }
    try {
      proj.owner = player;
    } catch {}
    try {
      proj.gravity = 0;
    } catch {}
    proj.shoot(scale(dir, SPEED), { uncertainty: 0 });

    tracks.set(missile.id, {
      missile,
      target,
      owner: player,
      age: 0,
    });

    if (target) {
      player.sendMessage(`§aTNT导弹锁定: ${target.typeId.replace("minecraft:", "")}`);
    } else {
      player.sendMessage("§eTNT导弹直飞（未锁定目标）");
    }
  } catch (e) {
    console.warn(`[guided] shoot ${e}`);
    try {
      player.sendMessage(`§c导弹发射异常: ${e}`);
    } catch {}
  }
}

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
    ev.player.sendMessage("§a[制导导弹] TNT弹已加载：右键发射器开火");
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
      detonateTracked(id, m, m.location, alive(track.owner) ? track.owner : undefined);
      continue;
    }

    try {
      m.dimension.spawnParticle("minecraft:basic_smoke_particle", m.location);
    } catch {}

    // keep original lock; only retarget if lock died — search near missile, not from player view
    if (!alive(track.target)) {
      track.target = undefined;
      try {
        const near = m.dimension.getEntities({
          location: m.location,
          maxDistance: 16,
          excludeTypes: [MISSILE, "minecraft:item", "minecraft:xp_orb", "minecraft:arrow", "minecraft:snowball"],
        });
        let best;
        let bestD = 1e9;
        for (const e of near) {
          if (!isLockable(e, track.owner?.id ?? "")) continue;
          const d = len(sub(e.location, m.location));
          if (d < bestD) {
            bestD = d;
            best = e;
          }
        }
        track.target = best;
      } catch {}
    }

    const target = track.target;
    if (!alive(target)) continue;

    try {
      const result = steerAt(m, target);
      if (result.hit) {
        detonateTracked(id, m, m.location, alive(track.owner) ? track.owner : undefined);
      }
    } catch (e) {
      console.warn(`[guided] steer ${e}`);
    }
  }
}, 1);

world.afterEvents.projectileHitBlock.subscribe((ev) => {
  if (ev.projectile?.typeId !== MISSILE) return;
  detonateTracked(ev.projectile.id, ev.projectile, ev.location, ev.source);
});

world.afterEvents.projectileHitEntity.subscribe((ev) => {
  if (ev.projectile?.typeId !== MISSILE) return;
  detonateTracked(ev.projectile.id, ev.projectile, ev.location, ev.source);
});

console.warn("[guided] ready — TNT guided missile (no snowball)");
