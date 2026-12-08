# 桌面端备份同步协议 v2.11

> 对应实现：`src/utils/CloudSync.ts`、`src/utils/SyncV2.ts`、`src/utils/SyncV2Merge.ts`、`src/utils/StableUUID.ts`、`src/utils/MobileAuxSync.ts`、`src/utils/PendingBills.ts`、`src/db/Database.ts`
> 对应移动端协议：v1.8 快照 + v2.1 合并
> 适用端：Record macOS 桌面版
> 最后更新：2026-12-08

## 1. 传输方式与边界

桌面端不依赖业务后端，也不调用远端记账服务。

1. 用户在设置中选择一个同步目录，例如 iCloud Drive 下的目录。
2. 桌面端在该目录下创建固定子目录 `记账清单/`，所有桌面快照写入这里。
3. 文件由 iCloud Drive 在登录同一 Apple ID 的设备间同步；选择非 iCloud 目录时仅本机可用。
4. 不直接同步正在使用的 `records.db`，避免多设备并发写、iCloud 延迟上传和占位文件损坏数据库。
5. 桌面端以 SQLite `records.db` 为主库；旧 `.db` 快照继续支持整库恢复，新版本额外写 v2 JSON 作为跨端合并交换层。
6. v2 JSON 不作为桌面主存储；它由主库导出，用于移动端 v2 合并和其他桌面端读取。

目录结构：

```text
<用户选择的同步根目录>/
└── 记账清单/
    ├── latest.json                         # 旧 .db 快照清单
    ├── record_20261122_101500_a1b2_manual.db
    ├── record_20261122_101500_a1b2_manual.categories.json
    ├── record_20261122_120000_a1b2_auto.db
    ├── .record-state-<deviceID>.json        # v2 固定状态，每设备一份
    └── record-backup-yyyyMMdd-HHmmss-<deviceID>.json  # v2 版本快照，最多 5 份
```

## 2. 桌面快照文件

### 2.1 命名

```text
record_yyyyMMdd_HHmmss_<deviceTag>_<mode>[_n].db
```

- `deviceTag`：本机匿名设备标识（首次运行随机生成，保存在 `device-id`）的 SHA-1 前 4 位。
- `mode`：`manual`（手动）或 `auto`（自动）。
- `_n`：同一秒内重名时的递增后缀，从 2 开始。
- 时间使用本机本地时间；文件内容为 SQLite 一致性快照。
- 兼容旧命名 `record_yyyyMMdd_HHmmss_<deviceTag>.db`，旧文件按 `manual` 处理。

### 2.2 分类侧车文件

如果本机存在自定义分类文件 `category-custom.json`，快照旁边写入：

```text
<snapshot>.categories.json   # 将快照末尾的 .db 替换为 .categories.json
```

标准格式为桌面端分类树 JSON，同时写入移动端 `.db` 导入使用的 `default` 别名：

```json
{
  "default": [
    {
      "label": "餐饮",
      "value": "餐饮",
      "children": [
        { "label": "三餐", "value": "三餐" }
      ]
    }
  ],
  "category": {
    "custom": [
      {
        "label": "餐饮",
        "value": "餐饮",
        "children": [
          { "label": "三餐", "value": "三餐" }
        ]
      }
    ]
  }
}
```

读取端兼容旧版直接数组格式，以及只有 `default` 的旧侧车；新写入统一使用上面的双键格式，桌面端读 `category.custom`，移动端 `.db` 导入读 `default`。

恢复快照时，如果侧车存在，会一并覆盖本机自定义分类；不存在则保留本机分类配置。

### 2.3 数据内容

`.db` 是整库快照，包含：

| 表/文件 | 内容 |
|---|---|
| `record` | 收支流水，含删除标记、是否计入预算、同步序号和 v2 元数据 |
| `salary_record` | 工资记录，含手动个税标记 |
| `annual_bonus` | 年终奖 |
| `budget_item` | 预算项 |
| `deposit_bank` | 自定义银行目录（内置银行不落库） |
| `deposit_record` | 存款记录，含本金、利率、利息、排序 |
| `app_setting` | 本机业务设置：`budget` 账期与收入口径、`payroll` 工资算税月份 |
| `*.categories.json` | 自定义分类侧车 |

数据库表额外带有 v2 元数据列：`syncUuid`、`updatedAt`、`deletedAt`、`originPlatform`；`deposit_bank` 还带 `colorHex`、`sortOrder`。

内置银行名称和 logo 随安装包提供，不写入数据库、不参与同步。

## 3. latest.json

每个同步子目录维护一份 `latest.json`，记录本目录最新桌面快照：

```json
{
  "snapshot": "record_20261122_101500_a1b2_manual.db",
  "created_at": "2026-11-22 10:15:00",
  "created_ts": 1795313700,
  "device": "Mac16,10",
  "app_version": "0.0.4",
  "sha256": "<db-file-sha256>",
  "size": 45056,
  "counts": {
    "record": 290,
    "salary": 17,
    "bonus": 2,
    "budget": 9,
    "deposit": 16,
    "category": 2
  },
  "custom_category": true
}
```

- `counts` 统计 `isDeleted = 0` 的业务行；`category` 为自定义分类节点数。
- `sha256` 用于恢复前校验，避免读取 iCloud 尚未下载完成或正在写入的文件。
- `latest.json` 是“最新桌面快照”的提示，不作为唯一版本来源；版本列表仍以目录中的文件为准。

## 4. 变更判定与自动备份

`contentState()` 对以下业务内容计算 SHA-256 指纹（截取前 16 位）：

- `record`
- `salary_record`
- `annual_bonus`
- `budget_item`
- `deposit_bank`
- `deposit_record`
- `app_setting`（含预算账期、工资算税月份配置；工资日期按发薪日，1 月发薪归属上一年 12 月）
- `category-custom.json`（若存在）

同步簿记（`cloud-sync.json` 的 `lastState`、`lastSnapshot`、时间戳等）不参与指纹。

手动备份：

1. 计算当前内容指纹。
2. 与 `cloud-sync.json` 的 `lastState` 比较；内容未变且快照仍存在时跳过。
3. 使用 SQLite backup 生成临时 `.part` 文件。
4. 统计业务行数，重命名为正式快照。
5. 复制分类侧车。
6. 计算 SHA-256，写入 `latest.json`。
7. 按保留策略裁剪旧快照。

自动备份（设置中开启后）：

- 业务数据变化后延迟 60 秒写快照，避免连续操作频繁写盘。
- 应用启动后约 5 秒触发首次检查；之后按 15 秒周期检查。
- 先判断内容指纹是否变化，再创建 `auto` 快照。
- 自动同步开启时：本地有未备份改动则自动上传；主进程每 15 秒触发一次 v2 检查，v2 对端出现更新的 `.record-state-*` 时自动合并最新一个，冲突进入选择页。自动同步关闭时不发送检查事件、也不扫描远端；需要手动恢复时，从「选择要同步到的版本」选择 V2 行。

## 5. 快照保留与清理

每个设备标识分别计数：

- 手动快照：保留最近 2 份。
- 自动快照：保留最近 3 份。
- 只清理已下载到本机的旧快照；iCloud 占位文件不主动删除。
- 恢复前本地数据库备份保留最近 5 份：
  `~/Library/Application Support/记账清单/backups/records_before_restore_*.db`

## 6. 恢复语义

桌面 `.db` 快照恢复是**整库覆盖**，不是合并：

1. 校验快照文件名、文件存在性和 `sha256`。
2. 将当前本机数据库备份到本地 `backups/`。
3. 将快照复制为临时文件，替换 `records.db`，清理 WAL/SHM/journal。
4. 重新打开数据库并执行表结构升级。
5. 若存在分类侧车，覆盖本机 `category-custom.json`。
6. 更新同步簿记，广播数据恢复事件，界面刷新。

恢复移动端 JSON 时同样先备份本机数据库，再按第 8 节执行整库覆盖。

## 7. 移动端 JSON 兼容（对应移动端协议 v1.8 / v2.1）

### 7.1 扫描位置

桌面端会扫描：

- 当前同步根目录；
- 同步根目录的上级目录；
- `记账清单/` 同步子目录；
- 用户桌面目录。

识别规则：

- 文件名匹配 `record-backup-*.json`；
- 子目录名匹配 `Record备份-*`，默认取该目录内文件名最新的 JSON；
- 如果同步根目录本身就是 `Record备份-*` 目录，则目录内每份 JSON 都作为一个独立版本列出。

版本列表显示 JSON 中的 `createdAt`、设备名，以及流水/工资/年终奖/预算/存款/自定义分类数量。

### 7.2 设备字段

优先使用 `hardware.name` 作为设备显示名，其次 `hardware.identifier`，最后回退到 `device`。`hardware` 缺失时旧快照仍可读取。

### 7.3 恢复映射

v1 移动端 JSON 按 v1.8 的整库覆盖语义处理；v2 移动端 JSON 按第 7.8 节和 v2 字段合并语义处理：

| 移动端字段 | 桌面端落点 |
|---|---|
| `records[]` | `record` |
| `categories[]` | 重建 `category-custom.json` 分类树，写入 `category.custom` 对象格式 |
| `customBanks[]` | `deposit_bank`，恢复非内置银行；`colorHex/order` 现在写入对应列 |
| `deposits[]` | `deposit_record`，按 `bankName` 关联内置/自定义银行 |
| `salaries[]` | `salary_record`，净收入按 `max(0, 基本工资 + 加班费 + 一次性奖金 - 五险一金 - 税)` 计算；`taxManual` 可选，缺省 `false` |
| `bonuses[]` | `annual_bonus` |
| `budgets[]` | `budget_item` |
| `budgetSettings` | `app_setting` 中 `key = 'budget'` |
| `payrollSettings` | `app_setting` 中 `key = 'payroll'`（算税月份），以及 `overview` 中的 `includePayroll`（是否计入总览） |

- `budgetSettings` 缺失时保留本机当前账期配置，不重置为默认值。
- `payrollSettings.salaryTaxMonthMode` 缺失时保留本机当前算税月份配置。
- `payrollSettings.includePayroll` 缺失时保留本机当前总览开关；存在时参与 v2 合并，桌面端接收后写入 `overview` 设置。
- `salaryTaxMonthMode` 和 `includePayroll` 读取时可单独出现；但桌面端作为导出端，只要输出 `payrollSettings`，就必须包含 `salaryTaxMonthMode`（没有 `payroll` 行时写默认 `current`），以兼容旧版 iOS 的必填 DTO；不能只输出 `includePayroll`。
- `deposit_bank` 不整体删除；先按 `customBanks[]` 恢复非内置银行，再重建存款记录；存款中缺失的移动端银行名称会补建为自定义银行。
- 移动端 `customBanks[].colorHex/order` 映射到 `deposit_bank.colorHex` / `sortOrder`。
- 移动端 v1.1 恢复现在会保留 `records`、`salaries`、`bonuses`、`budgets`、`customBanks`、`deposits` 的 `syncID`/`syncUuid`；缺失时按字段内容生成稳定 ID，重复内容才用备份内序号消歧，同一备份重复恢复身份不变。
- 移动端日期为 ISO 8601；桌面端统一取本地当天 00:00 存储，避免时区导致跨日。
- 移动端 `typeRaw` 的 `expense` / `income` 映射为桌面端 `支出` / `收入`。
- 未知字段忽略；缺少 `hardware` 或 `budgetSettings` 不阻断恢复。
- `sceneProfiles` / `sceneSamples` 桌面端不作为业务表；它们通过固定文件同步到本机镜像，v1 整库导入时不做业务应用。

### 7.4 恢复安全

移动端 JSON 恢复前自动生成本机数据库备份；恢复过程使用数据库事务，失败会回滚业务表。分类文件在事务提交后重建。

### 7.5 待确认账单实时文件

移动端旧 pending 流程会在同步目录写入固定文件名 `record-pending-bills.json`，桌面端按移动端协议 v1.5–v1.8 的兼容章节处理：

- 扫描同步目录、同步根目录、上级目录和桌面；读取最新的待确认文件。
- 按 `id + updatedAt` 合并条目，按 `deletedAt` 合并 tombstone，只保留最近 90 天删除记录。
- 同一指纹（分钟时间 + 金额 + 收支方向 + 分类 + 子分类）只保留更新时间较新的一条，按账单日期倒序展示。
- 有待确认条目时，主窗口右下角显示常驻浮动按钮；点击打开可拖动的悬浮面板。
- 修改备注、金额、日期、收支方向、分类/子分类时立即写回 `record-pending-bills.json`，由 iCloud 实时同步。
- 删除写入 tombstone；点击「添加」或「全部添加」才写入正式 `record` 表，并从待确认文件移除。
- 桌面端只把 `record-merchant-categories.json` 合并到本机镜像，不参与桌面 OCR（桌面无此业务）。
- 桌面端会把待确认项与正式 `record` 按“本地自然日 + 金额（两位小数）+ 收支方向 + 大类 + 子类”比对；命中时显示「主账单已有」标识，点击会切换到总览并定位到对应账单，待确认面板保持打开，定位后对应行短暂高亮，便于对比。

### 7.6 移动端 v1.5–v1.8 其他固定文件

移动端 v1.5–v1.8 还定义了以下固定名字文件，均不参与版本快照、不参与桌面端业务库恢复：

- `record-merchant-categories.json`：商户分类学习映射，桌面端同步到本机镜像，不做业务 UI。
- `record-scene-profiles.json`：用户场景识别策略，桌面端同步到本机镜像，不做策略编辑 UI。
- `record-scene-profile-samples.json`：场景识别样本，桌面端同步到本机镜像，不做样本管理 UI。
- `record-scene-records.json`：场景识别记录元数据（只含记录/账单/文本，不含图片或录屏媒体），桌面端读取其中未处理记录的 `bills`，作为待确认账单显示。

移动端 v1.8 的新场景识别主流程将识别记录元数据写入 `record-scene-records.json`，图片/录屏媒体仅保存在 iOS 本机。桌面端现在会读取未处理场景记录中的 `bills`，因此新场景流程产生的待处理账单也能进入桌面待确认面板。

移动端 v1.8 的五个固定文件均不参与桌面端 v2 版本列表。桌面端把 `record-pending-bills.json` 和 `record-scene-records.json` 作为待确认兼容数据读取；商户映射、场景策略、场景样本同步到本机镜像。它们都不进入 `record-backup-*`，也不会被桌面版本恢复覆盖。

### 7.7 场景识别记录兼容

桌面端读取 `record-scene-records.json` 时：

- 只展示未被 `processed[]` 标记、且 `processedAt` 为空的记录中的 `bills`；
- 有记录级 tombstone 且同步时间不晚于 `deletedAt` 的记录不展示；
- 每条 bill 继承所属 scene record 的 `id`，桌面内部用 `source=scene`、`sceneRecordId` 区分来源；
- 修改 bill：写回 scene record 的 `bills`，并更新 bill/record 的 `updatedAt`，保留 `lineTexts/profile/mediaFilename` 等其他字段；
- 删除 bill：从 record 的 `bills` 移除；最后一条移除后把 record 从 `records[]` 移出，并写 `processed[]` 标记；
- 确认 bill：先写入桌面正式 `record`，再从 scene record 移除；最后一条移除后同样移出 record 并写 `processed[]` 标记；
- 读取时兼容旧文件的 record 级 `processedAt`；写入时会把旧 processedAt 记录迁移为 `processed[]` 标记并从 `records[]` 移除；
- 图片/录屏媒体不同步，桌面端没有媒体预览；
- scene record 的 tombstone 和 `processed[]` 标记都只保留最近 90 天，与移动端一致。

### 7.8 移动端 v2.1 合并快照

移动端 v2.1 新增/明确的字段和文件，桌面端兼容情况：

- `.record-state-<deviceID>.json` / `record-backup-yyyyMMdd-HHmmss-<deviceID>.json`：桌面端扫描并纳入 v2 版本列表，`.record-state-*` 作为自动合并源。
- `schemaVersion: 2`、`platform`、`originPlatform`：桌面端读取并按 `ios`/`desktop` 展示来源。
- 实体级 `deletedAt` 和顶层 `tombstones`：桌面端对账单、分类、银行、存款、工资、年终奖、预算都会先按 `deletedAt` 过滤，不会把远端已删除实体重新插入。
- `syncID` 大写 UUID：桌面端统一大写后按 `syncID` 对齐。
- `salaries[].taxManual`：可选手动个税标记；缺失时保留本机值，新增记录缺省 `false`。手动个税为 `true` 时优先保留，避免跨端重算丢失。
- 分类 `parentName` / `isArchived`：桌面接收移动端快照时采用移动端值；`icon` / `colorHex` / `order` 仍按字段级 Base 三方合并。
- 空银行名：不新增空名银行，也不允许空名覆盖本机已有银行名称。
- 移动端 v2.1 的 `sceneProfiles` / `sceneSamples` 顶层字段：桌面端不作为 v2 主数据合并，继续通过 `record-scene-profiles.json`、`record-scene-profile-samples.json` 固定文件镜像；桌面端没有场景业务 UI。
- v1 移动端 JSON 仍按整库导入处理，不会被当作 v2 字段级合并快照。

移动端和桌面端都使用 `sync-base-v2` 的本地 Base 隔离；两端 Base 路径和存储介质不同，但合并语义一致。

## 8. 冲突与限制

- 旧 `.db` 快照仍以整库恢复为准；v1 移动端 JSON 仍按整库导入；v2 JSON 支持字段级合并和冲突选择。
- 同一秒内多设备写旧 `.db` 快照会通过 `_n` 后缀避免文件名冲突；v2 JSON 通过 `.record-state-*` / `record-backup-*` 做字段级合并。v2 备份名带设备 ID，同设备同秒再追加 `-n`，避免两台设备互相覆盖。
- 桌面端 `latest.json` 继续服务旧 `.db`；v2 JSON 独立扫描，不依赖 `latest.json`。
- `latest.json` 不包含 `schemaVersion`；表结构由打开数据库时的升级逻辑补齐。
- 当前 v2 快照仍是全量 JSON 交换；数据量很大时需要后台线程/流式处理。
- 远端实体数组里 `deletedAt` 非空的项不参与新增/更新，删除只按 `tombstones` 处理；桌面端对 record/category/bank/deposit/salary/bonus/budget 统一执行，兼容移动端 v2 快照。
- 快照是明文文件，包含账单、工资、个税、存款等敏感数据；安全性依赖用户选择的目录和系统文件保护。
- `record-pending-bills.json` / `record-scene-records.json` 解析失败时，读取侧返回空列表；写回操作会拒绝覆盖并报错，需先修复损坏的 JSON。
- `device` 只写硬件型号标识（如 `Mac16,10`）；`deviceTag` 来自随机匿名设备标识文件 `device-id`。主机名、序列号、硬件 UUID、Apple ID、用户名均不写入快照。

## 9. 代码位置

- 桌面快照/恢复/自动同步：`src/utils/CloudSync.ts`
- v2 快照导出/固定状态：`src/utils/SyncV2.ts`
- v2 三方合并/冲突/Base：`src/utils/SyncV2Merge.ts`
- 稳定 UUID：`src/utils/StableUUID.ts`
- 固定文件本机镜像：`src/utils/MobileAuxSync.ts`
- 待确认/场景记录：`src/utils/PendingBills.ts`
- 数据库表结构、迁移、移动端导入：`src/db/Database.ts`
- 预算配置读写：`src/db/Database.ts` 中 `fetchBudgetSettings` / `saveBudgetSettings`
- 同步版本列表 UI：`src/components/settings/CloudSync.vue`
- v2 提示/冲突页：`src/components/settings/SyncV2Prompt.vue`
- 移动端协议参考：`Record-iOS/docs/mobile-backup-sync-protocol.md`

## 10. 桌面端 v2.9 同步实现

桌面端以本地 `records.db` 为主库，v2 JSON 仅作为跨端交换层：

- 每次 `.db` 备份后额外生成：
  - `.record-state-<deviceID>.json`
  - `record-backup-yyyyMMdd-HHmmss-<deviceID>.json`
- 快照写入 `schemaVersion: 2`、`deviceID`、`platform: desktop`、实体稳定 `syncID`、`updatedAt`、`deletedAt`、`originPlatform` 和 `tombstones`。
- v2 备份命名为 `record-backup-yyyyMMdd-HHmmss-<deviceID>.json`：设备 ID 隔离不同设备的同秒备份；同设备同秒再追加 `-1`、`-2`，避免覆盖。
- 稳定 ID 与移动端 `StableUUID`/`SyncStableID` 使用相同规则生成；统一使用大写 UUID 字符串（与 Swift `UUID.uuidString` 一致）；旧数据库首次升级时批量回填并迁移大小写。
- 五类固定名字 JSON 独立于 v2 快照，仍按各自条目规则合并；不参与“最新覆盖”主数据。
- v2 合并：
  - 以远端 `deviceID` 保存本机 Base，路径为 `sync-base-v2-<deviceID>.json`；
  - 账单、分类、银行、存款、工资、年终奖、预算、预算/工资设置按字段三方合并；
  - 冲突保留本机，用户可在冲突页逐项选择本机/对方；
  - 墓碑 5 年；场景固定文件的 tombstone/processed 继续 90 天。
  - 本机从未存在过的远端删除会写入 `sync-tombstones-v2.json`，导出时继续携带，避免跨设备转发时丢失删除状态。
- 自动同步开关同时控制自动检测和自动合并，不再单独提供“自动合并”开关。自动同步关闭时主进程不发送 v2 检查事件，也不扫描远端；手动恢复从「选择要同步到的版本」选择 V2 行。开启后每 15 秒检查一次，只比较最新的一个远端 `.record-state-*`：无冲突自动应用，遇到冲突进入选择页。用户仍可选择：
  - 云端最新覆盖本机（先备份本机数据库，只覆盖 v2 主数据）；
  - 进入合并页面逐项选择来源；
  - 稍后处理。
- 旧 `.db` 快照继续可读取/恢复；旧移动端 v1 JSON 继续整库导入，不能做精确字段级合并。
- 「选择要同步到的版本」展示其他设备的 v2 `.record-state-*` / `record-backup-*`，以及本机历史 `record-backup-*`；本机 `.record-state-*` 不展示。
  - `.record-state-*` 行会预计算冲突，显示「可合并」标签；有冲突时额外显示「有冲突」标签。
  - `record-backup-*` 不预计算冲突，选中恢复时才做只读预览。
  - V2 行按钮统一为「恢复到本机」。
  - 无冲突直接合并；有冲突先弹「发现同步冲突」，可选择「直接用对方覆盖」「逐项合并」或「先不处理」。
  - 进入逐项合并前只做只读预览，不写数据库、不推进 Base；用户确认后，无冲突数据与冲突选择在同一事务内写入，失败整体回滚。
- 商户分类、场景策略、场景样本只同步到本机镜像，不提供桌面业务 UI；媒体仍只留在移动端。
- 旧数据首次迁移使用与移动端一致的确定性 UUID；重复内容冲突时桌面端会为重复行分配唯一 ID，并建立 `syncUuid` 唯一索引。
- 远端 v2 快照若包含重复 `syncID`，桌面端拒绝合并/覆盖，避免静默丢数据。
- “云端最新覆盖本机”只覆盖 v2 主数据；待确认账单、场景记录、商户规则、场景策略、样本固定文件不参与整库覆盖。
- v2 合并写入前校验分类文件、Base 和唯一 ID；分类文件统一写入 `{ category: { custom: [...] } }` 对象格式，并兼容旧数组格式；写入失败会恢复原分类树和元数据。

## 11. v2 JSON 字段与合并语义

顶层字段：

```json
{
  "schemaVersion": 2,
  "deviceID": "device-uuid-or-anonymous-id",
  "platform": "desktop",
  "createdAt": "2026-12-04T12:00:00Z",
  "device": "Mac16,10",
  "hardware": { "identifier": "Mac16,10", "name": "Mac16,10" },
  "records": [],
  "categories": [],
  "customBanks": [],
  "deposits": [],
  "salaries": [],
  "bonuses": [],
  "budgets": [],
  "budgetSettings": {},
  "payrollSettings": {
    "salaryTaxMonthMode": "current",
    "includePayroll": true
  },
  "tombstones": []
}
```

实体统一字段：

| 字段 | 说明 |
|---|---|
| `syncID` | 跨设备稳定 UUID；桌面旧数据由稳定内容 ID 生成，重复内容会额外去重 |
| `updatedAt` | 最后修改时间 |
| `deletedAt` | 删除时间；正常为 `null` |
| `originPlatform` | `desktop` / `ios`，只在创建时标记 |

墓碑：

```json
{ "type": "record", "syncID": "UUID", "deletedAt": "2026-12-04T09:00:00Z" }
```

- `type` 支持 `record`、`category`、`bank`、`deposit`、`salary`、`bonus`、`budget`。
- 墓碑保留 5 年；分类删除不会单独生成一条假记录，但会应用/持久化/转发远端分类墓碑：本地分类比墓碑旧时删除，比墓碑新时进入删除冲突。
- 本机不存在且没有本地墓碑的远端 tombstone 持久化到 `~/Library/Application Support/记账清单-dev/sync-tombstones-v2.json`。
- 导出时把数据库删除行产生的墓碑与 sidecar 墓碑按 `type + syncID` 去重，保留最新 `deletedAt`；因此本机从未有过的记录也能继续转发删除状态。
- 远端出现更新的正常实体时，对应旧 sidecar 墓碑会被移除；覆盖同步会先清空本机墓碑再应用远端数据。
- 本机已有软删除行时，收到更新的远端正常实体会复活该行而不是重复插入，避免唯一 `syncUuid` 索引冲突。
- 远端实体数组里 `deletedAt` 非空的项不参与新增/更新，删除只按 `tombstones` 处理；兼容移动端 v2 快照。
- 某个远端删除冲突选择保留本机后，Base 中对应墓碑会抑制同一远端的重复删除提示；与移动端行为一致。
- 预算设置缺省值与移动端一致：`cycleEnabled=false`、`startDay=26`、`endDay=25`、`incomeMode=current`。
- 合并时按 `syncID` 对齐；同 ID 按 `updatedAt` 与 Base 做字段级三方合并。
- 冲突页只处理冲突字段；默认本机，用户可逐项选择对方。
- 覆盖操作只替换 v2 主数据，固定文件仍按各自条目规则处理。

状态与快照：

- `.record-state-<deviceID>.json`：每台设备固定状态，自动合并优先读取；版本列表打开时预计算冲突标签。
- 桌面端扫描 `记账清单/` 和同步根目录；稳定 `syncID` 统一大写，兼容 Swift UUID 字符串。
- `record-backup-yyyyMMdd-HHmmss-<deviceID>.json`：版本快照，最多 5 份；设备 ID 防止同秒跨设备重名，同设备同秒追加 `-n`。历史备份不预计算冲突，选中恢复时再预览。
- 两者均不包含已处理场景记录的媒体；媒体只留在移动端。


## 12. 变更记录

- **v2.1（2026-12-04）**
  - 增加 `sync-tombstones-v2.json`，持久化本机从未存在的远端墓碑，保证跨多台设备转发不丢删除状态。
  - v2 备份文件名增加设备 ID，并在同设备同秒追加 `-n`，修复两台设备同秒备份互相覆盖。
  - 自动合并改为遍历全部其他设备 `.record-state-*`，冲突时暂停剩余设备。
- **v2.2（2026-12-04）**
  - 删除独立“自动合并”开关，勾选“自动同步”即默认自动合并。
  - 自动合并只对比最新一个远端 `.record-state-*`，不再遍历全部 peer。
- **v2.3（2026-12-04）**
  - 自动检测绑定自动同步：自动同步关闭时不主动扫描远端。
  - 版本选择页增加远端 V2 状态行，选择后进入合并页而不是旧版整库覆盖。
- **v2.4（2026-12-04）**
  - 移除「检查其他设备」按钮，统一从版本选择页的 V2 行手动恢复。
  - V2 行增加「有冲突」标签；按钮统一为「恢复到本机」。
  - 点击 V2 恢复默认直接合并，只有检测到冲突时才进入选择页。
- **v2.5（2026-12-04）**
  - V2 恢复改为两阶段：进入冲突页前只做只读预览，不写数据库、不推进 Base。
  - 用户在冲突页确认后才写入无冲突数据和选择结果；取消不留下半合并状态。
  - 合并预览与真实合并串行执行，避免并发时写操作被预览标志影响。
- **v2.6（2026-12-04）**
  - V2 列表标签改为「可合并」；`.record-state-*` 预计算冲突，「有冲突」标签只在确有冲突时显示。
  - `record-backup-*` 不主动计算冲突，选中恢复时才做只读预览。
  - V2 有冲突时先弹出「发现同步冲突」，支持直接覆盖、逐项合并或先不处理。
  - 冲突选择确认前不写数据库、不推进 Base；取消不留半合并状态。
- **v2.7（2026-12-04）**
  - 自动同步改为主进程每 15 秒触发 v2 检查；关闭自动同步后不再发送检查事件。
  - 停止自动整库恢复旧 `.db` 快照，避免覆盖字段级合并结果。
  - 冲突选择与无冲突写入合并到同一数据库事务。
  - 版本列表展示本机历史 V2 备份；V2 行补齐薪酬、预算、存款等数量统计。
  - 修复新建数据库未初始化 v2 同步 schema、存款银行名丢失、分类全删后旧树残留、预览写分类元数据等问题。
- **v2.8（2026-12-04）**
  - 分类文件统一为 `{ category: { custom: [...] } }` 对象格式；读取兼容旧数组格式，修复 V2 合并后分类解析报错和分类可能被读空的问题。
  - 兼容移动端 v2 快照中 `deletedAt` 非空的实体：桌面端跳过新增/更新，按墓碑处理，避免删除项被重新插入。
  - Base 墓碑抑制同一远端的重复删除冲突，行为与移动端对齐。
  - 预算设置缺省值对齐移动端，减少首次合并的无意义设置冲突。
  - 新库创建后补跑 v2 schema 迁移；数据库迁移、补列和唯一索引失败不再静默吞掉。
  - 空 `syncUuid` 自动补稳定 ID；启动迁移会修复大小写和重复同步 ID。
  - 存款记录按 `bankKey` 解析内置/自定义银行名，修复 V2 导出和迁移时银行名丢失。
  - 冲突合并保持单事务；无变化的预算/工资设置不再重复写入。
- **v2.9（2026-12-04）**
  - 对齐移动端 v2.1：确认 `.record-state-*`、`schemaVersion: 2`、`originPlatform`、实体级 `deletedAt`、顶层 `tombstones` 和 `syncID` 大小写均已兼容。
  - 明确移动端顶层 `sceneProfiles` / `sceneSamples` 不进入桌面 v2 主数据，继续通过固定文件镜像。
  - `.db` 分类侧车同时写 `category.custom` 和移动端导入读取的 `default` 别名，兼容两端分类恢复。
  - 保持 v1 移动端 JSON 的整库导入路径不变。
- **v2.10（2026-12-08）**
  - 每次同步前 / 后扫描 `record` 的 `category`、`subCategory`、`remark`，发现 U+FFFD 替换字符时把记录标记为删除。
  - 不物理删除，保留 `syncUuid`；下一次 v2 导出会携带对应 `record` 墓碑，避免其他端继续回传乱码副本。
  - 清理覆盖手动 / 自动快照、v2 合并、冲突处理、旧 `.db` 恢复和移动端 JSON 导入。
  - v2.10 只改变桌面端本地合并 / 清理行为，不新增字段、不改变 `schemaVersion: 2` 的 payload 结构；移动端和旧桌面端不需要协议迁移。
- **v2.11（2026-12-08）**
  - 账单、工资、年终奖、预算、存款、银行只按 `syncUuid` / `syncID` 识别；分类继续按父分类 + 名称唯一。
  - 同一天、同金额但 `syncID` 不同的工资视为两笔合法记录，不再自动合并或标记删除。
  - 启动或同步后检查同内容但不同 ID 的业务数据组，支持逐组保留/合并；合并保留最新整条并写墓碑，银行删除时重映射存款引用。
  - 重复审核只按「日期 + 基本工资 + 加班费 + 一次性奖金 + 五险一金」匹配；税额/税率只参与展示和字段合并。
  - 历史重复工资不再静默清理，同步后由弹窗让用户选择；税率修正仍沿用持久 `syncUuid`，不会产生新身份。
  - 不新增字段，不改变 `schemaVersion: 2` 的 payload 结构。
