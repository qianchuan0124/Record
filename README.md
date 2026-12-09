<div align="center">
  <img src="./public/favicon.png" width="96" alt="记账清单">
  <h1>记账清单</h1>
  <p>把日常收支、预算、工资与存款，整理成一份清晰的本地账本。</p>
  <p><code>Electron</code> · <code>Vue 3</code> · <code>TypeScript</code> · <code>SQLite</code></p>
</div>

**记账清单** 是一个本地优先的跨平台记账应用：账单、预算、工资、年终奖、存款和年度分析都在一个桌面窗口里完成。数据默认保存在本机 SQLite；需要跨设备时，通过用户选择的 iCloud Drive / 文件目录同步 JSON / `.db` 快照，不依赖业务后端或 CloudKit 付费账号。

## ✨ 它能做什么

- **快速记账**：总览顶部常驻分类、类别、金额、时间、备注录入区，金额为空时直接拦截，不打开额外弹窗。
- **按天回看**：账目清单按日期分组、可折叠；左侧月份列表、顶部汇总和筛选条件保留在同一页。
- **账单行内编辑**：点击某条账单就地展开编辑区，可修改分类、类别、金额、时间、备注和「计入预算」，不挤压列表结构。
- **组合筛选与搜索**：分类、类别、时间和备注搜索组合使用；筛选条件与当月账单保持同屏。
- **待确认账单**：识别结果先进入右下角「待确认」面板，逐条核对后再写入正式账单。
- **薪酬与个税**：工资 / 年终奖表、累计预扣税率、五险一金、本月 / 上月算税归属；支持「计入 / 不计入总览」。
- **预算管理**：按账期维护分类预算，展示预算合计、账期已花和剩余额度；设置预算使用右侧抽屉。
- **存款与银行**：维护存款金额、时间、年限、利率、利息与到期日；支持自定义银行和排序。
- **分析**：概览饼图、年度堆叠柱状图、年度时间线三种视角，分别用于看结构、看趋势和看关键事件。
- **本地优先同步**：v2 JSON 快照按稳定 ID 合并，默认合并不再整库覆盖；支持自动备份、冲突字段逐项选择和旧 `.db` 快照恢复。
- **Excel 全量互通**：导出 8 个工作表；导入前预览各表条数，再选择合并或覆盖。
- **自定义分类**：分类和子分类可增删改、排序；删除默认归档，避免历史账单失去分类语义。

## 📸 功能展示

### 总览 · 快速记账与筛选

<img src="./docs/images/guide-overview.png" width="860" alt="总览、快速记账与分类筛选">

顶部汇总固定，快速记账、月份列表、账目清单和筛选条件同屏；分类筛选沿用当前 App 的实际下拉结构。

### 账单 · 行内编辑与待确认

<img src="./docs/images/guide-ledger.png" width="860" alt="账单行内编辑与待确认账单">

点击账单行就地编辑，分类、金额、时间、备注和计入预算一起展开；识别结果先进入右侧「待确认账单」面板。

### 薪酬 · 工资与预算

<img src="./docs/images/guide-payroll.png" width="860" alt="薪酬、工资编辑与预算">

工资和年终奖共用一张表，支持编辑工资、累计税率和实际到手；底部预算卡按账期展示分类预算。

### 存款 · 银行与利息

<img src="./docs/images/guide-deposit.png" width="860" alt="存款列表与新增存款">

存款表展示银行、金额、存入时间、年限、到期时间、利率和利息；新增存款自动算息，银行信息独立维护。

### 分析 · 概览与年度

<img src="./docs/images/guide-analysis.png" width="860" alt="分析概览与年度">

概览按分类看支出结构，年度用堆叠柱状图看年份对比；另有「时间线」按最后一笔、最大一笔和大额收支串起全年事件。

### 设置 · 数据与 iCloud 同步

<img src="./docs/images/guide-settings.png" width="860" alt="设置、数据处理与 iCloud 同步记录">

设置页集中管理数据处理、iCloud 同步和自定义分类；点击「同步」进入版本选择，按版本、设备、各表条数和差异选择恢复或备份。

完整 15 张实际界面截图见 [`prototype/index.html`](prototype/index.html)，截图维护说明见 [`prototype/README.md`](prototype/README.md)。

## 🧪 问题复盘与单元测试

本轮同步 / 导入问题按业务逻辑整理并沉淀到 Jest 测试（完整问题表见 [docs/data-sync-and-tests.html](docs/data-sync-and-tests.html)）：

```bash
npm test
```

当前 52 个 Jest 用例只覆盖桌面端，不包含移动端 / iOS 恢复任务；备份、分类元数据、银行 CRUD、`bankSyncID` 合并均已纳入集成测试。

| 业务问题 | 处理 | 测试覆盖 |
|---|---|---|
| 逐组重复审核选择“合并”实际被 IPC 降级为“保留” | IPC 透传 action map，不再把对象压成单个字符串 | `tests/desktop-sync.test.ts`：action map |
| 桌面重复判定口径不一致 | 账单按自然日；预算按名称+金额；年终奖按税率；工资忽略税额/税率 | 预算、工资、账单重复分组用例 |
| 合并重复后墓碑未传播 / 保留时误写墓碑 | 合并生成删除墓碑，保留不生成墓碑、两条继续共存 | merge / keep 墓碑传播 |
| Excel 合并导入重复工资 / 年终奖 | 仅“覆盖导入”保留文件内重复，合并导入按内容去重 | Excel 工资导入用例 |
| 覆盖导入清表后失败可能丢失数据 | 覆盖前自动备份 DB、分类文件、分类元数据和墓碑 | 备份集成用例 |
| 分类图标/颜色/排序/归档、银行颜色/排序导入丢失 | 分类元数据 IPC 回写；银行模型和 Excel 承接颜色、排序 | 分类元数据、银行 CRUD 用例 |
| 桌面存款仍按银行名称兜底关联 | 新快照增加 `bankSyncID`，存在时严格按银行 `syncUuid` 关联；旧快照兼容 | `bankSyncID` / 名称 fallback 用例 |

## 🛫 快速开始

### 环境

- macOS + Node.js 18 LTS（**arm64 原生版本**，不要使用 Rosetta 下的 x64 Node）
- 仓库根目录带 `.nvmrc`，执行 `nvm use` 自动切换到 18
- Windows 打包需要 Node.js 18+ 和对应架构的构建环境

```bash
nvm install 18
npm install
```

### 开发运行

```bash
npm run electron:serve
```

开发态数据目录为 `~/Library/Application Support/记账清单-dev`，不会和安装版共用账本。

### 构建安装包

macOS：

```bash
npm run dist:mac
```

产物在 `dist_electron/release/`：`Record-<版本>-arm64.dmg` 和 `Record-安装说明.txt`。

Windows：

```bash
npm run dist:win
```

产物命名为 `Record-<版本>-<架构>.exe`。安装包背景和 dmg 布局分别由 `packaging/dmg_background.py`、`packaging/dmg_layout.py` 生成。

### 自动发布（GitHub Actions）

仓库已配置 [`.github/workflows/release.yml`](.github/workflows/release.yml)，可在云端自动完成校验、双端打包并上传到 GitHub Releases，避免本地直传大体积安装包耗时过长：

- **推送版本标签（推荐）**：提交当前代码并确认 `package.json` 版本号后，执行下面命令（会自动清理本地/远端同名的旧标签并重新推送 `v<版本>`），Workflow 将自动执行单元测试与 TypeScript 类型检查，并在 `macos-latest` / `windows-latest` 上并行构建安装包，最后自动创建或更新对应的 GitHub Release：

```bash
npm run release:tag
```

如需指定其他标签名，可传参：`npm run release:tag -- v0.0.6`。

- **手动触发**：也可在 GitHub 仓库的 **Actions → Build and Release → Run workflow** 中按需选择构建平台（`all` / `mac` / `win`）以及是否同步发布 Release。

## 🗂 数据与同步

### 本地数据

- 安装版主库：`~/Library/Application Support/记账清单/records.db`
- 开发版主库：`~/Library/Application Support/记账清单-dev/records.db`
- 账单、工资、年终奖、预算、存款和自定义银行都保存在 SQLite
- 自定义分类：`category-custom.json`
- 同步配置：`cloud-sync.json`
- 待确认账单和同步状态由主进程单独维护

### 文件夹快照

应用不直接同步正在使用的 `records.db`，而是在用户选择的目录下创建 `记账清单/`，写入 SQLite 快照和 v2 JSON 交换文件：

```text
<用户选择的目录>/记账清单/
├── latest.json
├── record_<时间>_<设备>_manual.db
├── record_<时间>_<设备>_auto.db
├── record-state-<设备>.json
├── record-backup-<时间>-<设备>.json
└── *.categories.json
```

- v2 JSON 由主库导出，用于本机 / 移动端按稳定 ID 合并
- 同一字段两端都修改时进入冲突选择，合并前自动备份本机
- 旧 `.db` 快照保留整库恢复能力
- 不依赖 CloudKit、OneDrive SDK 或业务后端，文件同步由系统 / 网盘负责

协议细节见 [`docs/desktop-backup-sync-protocol.md`](docs/desktop-backup-sync-protocol.md)。

### Excel 导入导出

- 导出 8 个工作表：账单、预算、工资、年终奖、存款、银行、分类、设置
- 导入前预览各表条数，可选择合并或覆盖
- 覆盖导入只清空 Excel 中存在的表；合并导入可能产生重复账单 / 工资 / 奖金 / 存款

## 🧩 项目结构

```text
Record/
├── src/
│   ├── background.ts        # Electron 主进程、窗口、IPC、协议注册
│   ├── components/          # Vue 页面：总览、薪酬、存款、分析、设置
│   ├── db/                  # SQLite 建表、迁移、查询
│   ├── utils/               # 同步、备份、导出、分类、日期等
│   ├── configs/             # 颜色、L10n、分类与银行配置
│   ├── models/              # 数据类型与 IPC 响应模型
│   └── preload.js           # 渲染进程安全 IPC 桥
├── scripts/                 # 开发、打包、测试数据脚本
├── tests/                   # Jest 桌面端同步 / 导入集成测试
├── packaging/               # dmg 背景、布局与安装说明
├── prototype/              # 当前 App 实际界面画板
│   └── images/             # 15 张窗口截图与预览图
├── docs/
│   ├── desktop-backup-sync-protocol.md
│   ├── troubleshooting.md
│   └── images/              # README 引导图
├── tools/
│   └── make_desktop_guide_images.py
├── public/                  # 图标、静态资源
└── vue.config.js
```

## 🛠 开发

### 常用命令

```bash
npm run electron:serve   # Electron + Vue 开发模式
npm run lint             # ESLint
npx tsc --noEmit         # TypeScript 检查
npm run dist:mac         # macOS 安装包
npm run dist:win         # Windows 安装包
```

### 原型与引导图

- 实际界面画板：`prototype/index.html`
- 首屏预览：`prototype/images/preview.png`
- 完整长图：`prototype/images/preview-full.png`
- 画板说明：[`prototype/README.md`](prototype/README.md)

从 15 张实际窗口截图重新生成 README 引导图：

```bash
python3 -m pip install pillow
python3 tools/make_desktop_guide_images.py
```

输出到 `docs/images/guide-*.png`。截图更新时保持 App 窗口 1440 × 870，按窗口精确区域截取，避免混入 Finder、桌面或其他应用。

### 测试数据

开发环境可以通过脚本重建一组覆盖 2025.01 - 2026.12 的测试数据：

```bash
python3 scripts/seed-test-data.py
```

脚本只会操作 `记账清单-dev/records.db`，保留分类、银行、应用设置和同步配置。

## 🧭 关键约定与边界

- **本地优先**：应用不依赖业务后端，账本默认只保存在本机 SQLite。
- **不做账户 / 银行卡体系**：没有多用户、账户余额或银行卡管理；存款只维护银行信息和存款记录。
- **同步是文件快照**：不是 CloudKit 实时同步，也不是持续文件监听；同步目录由用户选择。
- **合并优先**：v2 同步默认合并不覆盖，冲突只处理同一字段两端都改过的项。
- **删除分类用归档**：不物理清除历史分类语义；「未分类」只做系统兜底。
- **覆盖导入有边界**：Excel 覆盖只清空文件中存在的表；合并导入可能产生重复数据。
- **原型是静态画板**：`prototype` 用于评审当前实现，交互以实际 App 为准。

## ❓ 常见问题

**为什么没有 CloudKit 实时同步？**

当前采用「用户选择目录 + JSON / `.db` 快照」方案，免费 Apple ID 可用，也可以选择 iCloud Drive、OneDrive 或本地目录；系统负责文件同步，应用不直接修改云端数据库。

**同步会覆盖整库吗？**

默认合并，不覆盖整库；只有同一字段两端都修改时才进入冲突选择。恢复旧 `.db` 快照是整库恢复，操作前建议先备份本机。

**导入 Excel 会重复吗？**

合并导入会追加账单、工资、年终奖和存款，可能产生重复记录；覆盖导入只清空 Excel 中存在的表，更适合做完整替换。

**开发版和安装版数据会混用吗？**

不会。开发态使用 `记账清单-dev` 目录，安装版使用 `记账清单` 目录。

更多安装、构建、原生模块和签名问题见 [`docs/troubleshooting.md`](docs/troubleshooting.md)。

## 📝 更新记录

### 2026.12.07 - v0.0.5

**同步与数据**

1. 对齐移动端 v2 字段：补全 `taxManual`，支持工资手动税额在输入未变时保留
2. `includePayroll` 改为真正可选，旧快照缺失时保留本机设置
3. 分类合并按手机优先，空银行名不覆盖本机名称，存款空白银行名保留本机值
4. 修复 v2 清空数据时概览设置未清理、同步后概览开关未刷新的问题
5. 同步版本列表将同一次备份的 `.db` 快照和 v2 JSON 合并为一条，减少重复版本行
6. 同步前 / 后自动清理 `category`、`subCategory`、`remark` 中含 U+FFFD 的乱码记录，标记删除并生成墓碑，避免桌面保留乱码副本
7. 工资记录只按 `syncID` 识别；不再按日期或金额做内容去重，同一天、同金额的两笔不同工资可以共存
8. 账单、工资、年终奖、预算、存款、银行严格按 `syncID`；分类继续按父分类 + 名称唯一。
9. 启动或同步后检查同内容但不同 ID 的业务数据组，支持逐组保留/合并；合并保留最新整条并写墓碑，银行重映射存款引用
10. 金额、个税、利息等零值保留为真实值；税率、年限、预算账期等默认 0 字段按未填处理

**界面与交互**

11. 薪酬页顶部改为税前、个税、税后三项汇总，并增加年份选择，默认当前年份
12. 时间筛选增加选中态，小高度窗口下时间弹层限制高度并内部滚动
13. 分类 / 类别按钮扩大点击区域，修复级联选择器误关闭
14. 账单展开 / 收起改用高度与透明度过渡，展开后只滚动账单列表
15. 修正薪酬页表格列宽和布局重置，避免切换页签后列宽跳动
16. 锁定页面外层滚动，缓解最小窗口下筛选弹层的布局抖动

### 2026.11.14 - v0.0.4

**启动与稳定性**

1. 重复打开应用只保留一个窗口，并自动切回已打开的窗口
2. 去掉默认的系统菜单栏，界面更干净
3. 连续点击创建不会重复记账，提交失败后可以正常重试
4. 分析页切换、窗口缩放、年度视图切换不再出现空白或报错

**界面与交互**

5. 顶栏、侧边栏和各页面重新排布，间距与对齐更统一
6. 窗口尺寸变化时布局自适应，滚动条样式统一
7. 新建账单输入区更宽敞，创建按钮更醒目
8. 账单列表的列对齐和字号层次更清晰
9. 筛选条件、月份切换和收支总计展示更清楚
10. 分析页详情改为右侧滑出面板，点击记录查看，点空白处收起
11. 设置页的导入导出与分类管理操作更顺手
12. 鼠标点击输入框只保留柔和的紫色外框反馈，键盘操作仍有清晰的焦点提示

**错误处理与提示**

13. 页面出错时不再整页被错误页覆盖，改为右下角统一提示，可一键重新加载
14. 同类错误不会连续弹出，完整错误信息保留在控制台
15. 新建、更新、删除账单成功后统一弹出绿色成功提示

**其它**

16. 更新品牌配色与图标细节

### 2025.8.2 - v0.0.3

1. 修复添加分类之后统计数据不正确的问题
2. 修复时间线显示不出来的问题
3. 年度分析添加一个总览，查看当年的所有分类花费的数目

## ✅ 当前状态（2026-12-07）

- Electron + Vue 3 应用已落地，包含总览、薪酬、存款、分析、设置五个一级页面。
- 实际界面画板已覆盖 15 张窗口截图，包含账单行内编辑、待确认、工资编辑、预算抽屉、存款 / 银行弹窗和 iCloud 同步记录。
- 测试数据已重建，截图与测试环境一致。
- 与移动端通过 v2 JSON 快照互通，同步协议见 [`docs/desktop-backup-sync-protocol.md`](docs/desktop-backup-sync-protocol.md)。
