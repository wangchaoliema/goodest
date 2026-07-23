# TNT弓弩弹药 — Minecraft Bedrock 26.33 (1.26.30+)

把 **TNT** 当弓/弩弹药用：沿普通箭轨迹飞行，碰到方块或实体立刻爆炸（威力与原版 TNT 相同，power=4）。

## 安装

1. 把 `BP` 文件夹复制到行为包目录，或直接导入 `.mcaddon` / `.zip`
2. 把 `RP` 文件夹复制到资源包目录
3. 创建/编辑世界时同时启用 **行为包** 和 **资源包**
4. 确保游戏版本 ≥ **26.30**（含 26.33）。自定义投射物已转正，一般无需再开实验玩法

目录对应关系：

| 本仓库 | 游戏目录（Windows 示例） |
|--------|--------------------------|
| `BP/`  | `development_behavior_packs/TNTBow_BP/` 或世界行为包 |
| `RP/`  | `development_resource_packs/TNTBow_RP/` 或世界资源包 |

## 用法

1. 准备一把 **弓** 或 **弩**，背包里放 **TNT**
2. 拉弓/上弦后松开 → 消耗 1 个 TNT，射出 TNT 方块外形的投射物
3. 轨迹与玩家箭一致（重力 `0.05`，满蓄力 `power=5`）
4. **碰到方块或生物** → 立即爆炸

优先规则：

- 副手或背包里有 TNT 时，优先消耗 TNT（写在弹药列表最前）
- 没有 TNT 时仍可射普通箭；弩仍可射烟花火箭

TNT 仍可正常放置；只有被弓/弩当作弹药消耗时才会变成飞行炸弹。

## 文件结构

```
TNTBow/
  BP/   行为包（实体、物品覆盖）
  RP/   资源包（模型与渲染）
  README.md
  check_pack.py
```

## 实现要点

- `tntbow:tnt_projectile`：`minecraft:projectile` 模拟箭轨迹；`on_hit` → `definition_event` → `minecraft:explode`（`fuse_length: 0`）
- 覆盖 `minecraft:tnt`：增加 `minecraft:projectile`，保留 `block_placer`
- 覆盖 `minecraft:bow` / `minecraft:crossbow`：弹药列表加入 `minecraft:tnt`

## 校验

```bash
python3 check_pack.py
```
