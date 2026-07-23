import {
  world,
  system,
  ItemStack,
  GameMode,
  EquipmentSlot,
} from "@minecraft/server";

const TNT = "minecraft:tnt";
const PROJ = "tntbow:tnt_projectile";

/** @param {import("@minecraft/server").Player} player */
function isCreative(player) {
  try {
    return player.getGameMode() === GameMode.Creative;
  } catch {
    return false;
  }
}

/** @param {import("@minecraft/server").Player} player */
function hasTnt(player) {
  try {
    const equip = player.getComponent("minecraft:equippable");
    const off = equip?.getEquipment(EquipmentSlot.Offhand);
    if (off?.typeId === TNT) return true;
  } catch {}
  try {
    const inv = player.getComponent("minecraft:inventory")?.container;
    if (!inv) return false;
    for (let i = 0; i < inv.size; i++) {
      if (inv.getItem(i)?.typeId === TNT) return true;
    }
  } catch {}
  return false;
}

/** @param {import("@minecraft/server").Player} player */
function consumeTnt(player) {
  if (isCreative(player)) return true;
  try {
    const equip = player.getComponent("minecraft:equippable");
    const off = equip?.getEquipment(EquipmentSlot.Offhand);
    if (off?.typeId === TNT) {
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
      if (it?.typeId !== TNT) continue;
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

/** @param {import("@minecraft/server").Player} player */
function refundArrow(player) {
  if (isCreative(player)) return;
  try {
    player.getComponent("minecraft:inventory")?.container?.addItem(
      new ItemStack("minecraft:arrow", 1)
    );
  } catch {}
}

world.afterEvents.entitySpawn.subscribe((ev) => {
  const arrow = ev.entity;
  if (arrow.typeId !== "minecraft:arrow") return;

  system.run(() => {
    try {
      if (!arrow.isValid) return;
      const arrowProj = arrow.getComponent("minecraft:projectile");
      const owner = arrowProj?.owner;
      if (!owner || owner.typeId !== "minecraft:player") return;
      if (!hasTnt(owner)) return;
      if (!consumeTnt(owner)) return;

      const { location, dimension } = arrow;
      const velocity = arrow.getVelocity();
      refundArrow(owner);
      arrow.remove();

      const bomb = dimension.spawnEntity(PROJ, location);
      const bombProj = bomb.getComponent("minecraft:projectile");
      if (!bombProj) return;
      bombProj.owner = owner;
      bombProj.shoot(velocity);
    } catch (e) {
      console.warn(`[tntbow] ${e}`);
    }
  });
});

/** Script-side explosion backup if entity explode component fails. */
function explodeProjectile(projectile, location, source) {
  try {
    if (projectile.isValid) projectile.remove();
  } catch {}
  try {
    projectile.dimension.createExplosion(location, 4, {
      breaksBlocks: true,
      causesFire: false,
      source,
    });
  } catch (e) {
    console.warn(`[tntbow] explode ${e}`);
  }
}

const exploded = new Set();

world.afterEvents.projectileHitBlock.subscribe((ev) => {
  if (ev.projectile?.typeId !== PROJ) return;
  const id = ev.projectile.id;
  if (exploded.has(id)) return;
  exploded.add(id);
  system.run(() => {
    explodeProjectile(ev.projectile, ev.location, ev.source);
    exploded.delete(id);
  });
});

world.afterEvents.projectileHitEntity.subscribe((ev) => {
  if (ev.projectile?.typeId !== PROJ) return;
  const id = ev.projectile.id;
  if (exploded.has(id)) return;
  exploded.add(id);
  system.run(() => {
    explodeProjectile(ev.projectile, ev.location, ev.source);
    exploded.delete(id);
  });
});

console.warn("[tntbow] ready — shoot a bow/crossbow while carrying TNT");
