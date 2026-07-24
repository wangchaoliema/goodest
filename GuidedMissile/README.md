# 制导导弹 v1.0 — Minecraft Bedrock 26.33

手持 **导弹发射器** 右键发射 **TNT 制导弹**：优先锁定准星目标，追踪命中后爆炸（不再使用雪球）。

## 用法

1. 同时启用本附加包的 **行为包** 和 **资源包**
2. 打开世界时启用 **Beta APIs**
3. 工作台合成发射器：

```
I R I
  B
  I
```

`I` = 铁锭，`R` = 红石，`B` = 烈焰棒

4. 背包或副手准备 **烟花火箭**（弹药；创造模式不需要），主手拿发射器 **按住/点右键** 开火
5. 进世界若看到脚本已加载提示，说明脚本在跑；否则检查 Beta APIs
6. 瞄准生物开火即可锁定；导引用提前量 + 近距直扑，避免绕圈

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
