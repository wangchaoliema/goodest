# TNT弓弩弹药 v1.1 — Minecraft Bedrock 26.33

背包或副手里有 **TNT** 时，用原版 **弓/弩** 射箭会自动变成 TNT 弹：沿箭轨迹飞行，碰到方块或生物立刻爆炸。

## 用法

1. 同时启用本附加包的 **行为包** 和 **资源包**
2. 打开世界时启用 **Beta APIs**（实验 → 即将推出的创作者功能 / Beta APIs），脚本才能运行
3. 背包放 TNT，拉弓射箭即可（会消耗 1 个 TNT，箭会返还）

## 安装

导入 `TNTBow.mcaddon`，或把 `BP`/`RP` 分别放进行为包与资源包目录。

## 改动说明（相对 v1.0）

- 不再覆盖原版弓/弩/TNT（覆盖容易导致整包失效）
- 改用 `@minecraft/server` 脚本：检测到玩家箭生成且身上有 TNT → 替换为 `tntbow:tnt_projectile`
- 命中爆炸用 `createExplosion`（威力 4）
