# 记账清单原型 v2

当前原型不再重新设计界面，而是直接抓取 Electron + Vue 3 实际 App 的窗口截图，按「总览 / 薪酬 / 存款 / 分析 / 设置」整理成一页画板。原型用于对齐当前实现、评审页面结构和记录实际交互状态，不替代 App 本身。

## 怎么看

```bash
open prototype/index.html
```

- 单页画板按 5 个一级页面列出 15 张实际窗口截图，每张截图下方是对应的实际交互说明。
- `images/preview.png` 是首屏预览，`images/preview-full.png` 是完整长图。
- 截图统一为当前 App 窗口 **1440 × 870**；App 最小窗口 960 × 600 时侧栏会自动收成图标。

## 截图索引

| 文件 | 页面 / 状态 |
| --- | --- |
| `images/app-01-dashboard.png` | 总览：快速记账区、年份/月份、账目清单 |
| `images/app-08-filter.png` | 总览：分类筛选下拉 |
| `images/app-09-record-edit.png` | 总览：点击账单行后的行内编辑 |
| `images/app-10-pending.png` | 待确认账单右侧面板 |
| `images/app-02-payroll.png` | 薪酬：工资 / 年终奖表格与本月预算 |
| `images/app-11-payroll-edit.png` | 编辑工资弹窗 |
| `images/app-12-budget.png` | 设置预算抽屉 |
| `images/app-13-deposit.png` | 存款列表 |
| `images/app-14-deposit-add.png` | 增加存款信息弹窗 |
| `images/app-15-bank-add.png` | 增加银行信息弹窗 |
| `images/app-04-analysis-overview.png` | 分析：概览 |
| `images/app-05-analysis-year.png` | 分析：年度 |
| `images/app-06-analysis-timeline.png` | 分析：时间线 |
| `images/app-07-settings.png` | 设置：数据处理、iCloud 同步、自定义分类 |
| `images/app-17-sync-records.png` | iCloud 同步：版本选择 / 同步记录 |

## 结构

```text
prototype/
├── index.html          # 单页画板（浏览器打开这个）
├── actual-board.css    # 画板样式
├── images/
│   ├── app-*.png       # 15 张当前 App 实际窗口截图
│   ├── preview.png     # 画板首屏预览
│   └── preview-full.png # 完整长图
└── README.md
```

`index.html` 只引用同目录的 `actual-board.css` 和 `images/` 下的截图，没有构建步骤，也不需要启动开发服务。

## 信息架构（当前实现）

```text
侧栏 5 个一级页面
├── 总览
│   ├── 快速记账（分类 / 类别 / 金额 / 时间 / 备注）
│   ├── 年份 + 月份列表
│   ├── 账目清单（按日期分组、可折叠）
│   ├── 分类 / 类别 / 时间筛选
│   ├── 账单行内编辑
│   └── 待确认账单（右侧面板）
├── 薪酬
│   ├── 工资 / 年终奖表
│   ├── 编辑工资
│   └── 设置预算
├── 存款
│   ├── 存款列表
│   ├── 增加存款信息
│   └── 增加银行信息
├── 分析
│   ├── 概览
│   ├── 年度
│   └── 时间线
└── 设置
    ├── 数据处理（Excel 导入 / 导出）
    ├── iCloud 同步 → 版本选择 / 同步记录
    └── 自定义分类
```

## 关键交互约定

1. **快速记账常驻总览顶部**：创建不是独立弹窗；金额、分类、类别、时间、备注都在顶部内联完成，金额为空时右侧 Toast 拦截。
2. **账单就地编辑**：点击账目行展开行内编辑，不打开额外详情弹窗；可修改分类、类别、金额、时间、备注和「计入预算」。
3. **待确认账单是右侧面板**：由右下角「待确认」悬浮按钮进入，逐条核对后一次性添加，不直接写入正式账单。
4. **薪酬表格 + 底部预算**：工资和年终奖共用一张表；「计入总览」只影响工资/年终奖进入总览与分析，不改变预算页的可用预算。
5. **预算按账期管理**：支持「上月 28 号 — 本月 27 号」等账期边界；设置预算使用右侧抽屉。
6. **存款自动算息**：新增存款选择银行、金额、时间、年限、利率后自动算出利息和到期时间；银行管理独立弹窗。
7. **iCloud 同步先看版本**：设置页点击「同步」先打开版本选择；列表同时展示本机、云端、移动端和 v2 快照，记录数为空或差异时给出括号对比。
8. **分类删除用归档**：自定义分类支持树形维护；删除不物理清除历史分类语义。

## 当前边界

- 没有线上账户 / 银行卡体系；存款只维护银行信息和存款记录。
- 当前设置页是单页卡片布局，没有独立的设置二级路由；iCloud 同步、分类等以弹窗或页内卡片承载。
- 截图只覆盖当前实际存在的页面和状态，不虚构未实现的弹窗、空态、深色模式或窄窗口状态。
- iCloud 同步截图中的版本行来自当前测试环境，版本数量会随实际快照变化。
- 原型是静态截图画板，交互以当前 App 为准；画板不实现点击跳转。

## 测试数据

截图使用开发环境测试数据，覆盖 **2025.01 - 2026.12**：

- 3,972 条账单
- 24 个月薪资
- 7 个预算分类
- 3 笔存款
- 当前月收入 19,112.00、支出 5,363.08、结余 13,748.92

测试数据由仓库根目录的 `scripts/seed-test-data.py` 重建，只操作 `记账清单-dev` 开发库，保留分类、银行、应用设置和同步配置。

## 截图维护

截图来自当前运行中的开发版 App：

```bash
npm run electron:serve -- --remote-debugging-port=9222
```

更新截图时：

1. 将 App 窗口固定为 1440 × 870，保持侧栏、标题栏和内容完整。
2. 按截图索引逐个进入页面/状态；带遮罩的弹窗保留背景，便于看出实际上下文。
3. 按 App 窗口精确区域截图，避免截入 Finder、桌面或其他应用窗口。
4. 除「待确认账单」外，截图时隐藏右下角待确认悬浮角标，避免它在窗口边缘被裁切。
5. 替换 `images/app-*.png` 后，重新生成画板预览：

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless=new --disable-gpu --hide-scrollbars \
  --window-size=1440,1250 \
  --screenshot=prototype/images/preview.png \
  "file://$PWD/prototype/index.html"

"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless=new --disable-gpu --hide-scrollbars \
  --window-size=1440,12900 \
  --screenshot=prototype/images/preview-full.png \
  "file://$PWD/prototype/index.html"
```

## 当前状态（2026-12-07）

- 实际界面画板已完成，共 15 张窗口截图，覆盖 5 个一级页面及当前主要弹层。
- iCloud 同步记录界面已加入画板，包含版本、设备、记录数、工资、年终奖、预算、存款、分类、大小及同步操作。
- 测试数据已重建；截图来自当前开发版窗口，未使用重新设计的示意界面。
- 原型目录已清理，只保留画板、截图、预览和本 README。
