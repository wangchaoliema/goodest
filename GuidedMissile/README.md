# 制导导弹 v1.0 — Minecraft Bedrock 26.33

手持 **导弹发射器** 右键发射制导导弹：优先锁定准星目标，否则锁定前方锥形范围内最近实体，追踪命中后爆炸。

## 用法

1. 同时启用本附加包的 **行为包** 和 **资源包**
2. 打开世界时启用 **Beta APIs**（实验 → 即将推出的创作者功能 / Beta APIs）
3. 工作台合成发射器：

```
I R I
  B
  I
```

`I` = 铁锭，`R` = 红石，`B` = 烈焰棒

4. 背包或副手准备 **烟花火箭**（弹药），手持发射器右键开火
5. 瞄准生物开火即可锁定追踪；未锁到目标时沿视线直飞

拿不到发射器时可用指令：

```
/give @s guided:missile_launcher
```

## 安装

导入 `GuidedMissile.mcaddon`，或把 `BP`/`RP` 分别放进行为包与资源包目录。

## 机制

- `@minecraft/server` 脚本：`itemUse` 发射 `guided:missile`
- 每 tick 用 `projectile.shoot` 转向目标（零重力）
- 命中方块/实体或接近目标时 `createExplosion`（威力 5）
- 最长飞行约 10 秒后自毁爆炸
