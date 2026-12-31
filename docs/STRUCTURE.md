# 代码结构说明

源码在 `src/bilibili-history/modules/`，`src/bilibili-history/bilibili-history.user.js` 是由它拼出来的产物（5.15.9 起）。结构用两个轴描述：**功能层**（按数据流，M 编号）和**样式族**（按相似视觉语言，A–I）。

编号只用于检索，不代表执行顺序；执行顺序只看文件位置。

---

## 源码文件（modules/）与功能层的对应

27 个模块按文件名顺序拼回**同一个 IIFE**，作用域和 5.15.8 的单文件完全一致，只是把 15688 行切成了便于定位的若干段。

| 文件 | 行数 | 功能层 | 主要内容 |
|---|---:|---|---|
| `00-head.js` | 217 | — | UserScript 头、版本历史注释、IIFE 开口与 `'use strict'` |
| `01-base-gm-config.js` | 347 | M01–M03 | 存储键名、`GM_*` 桥接、`CONFIG`、`COLOR_THEMES` 与主题读取、`CSV_COLUMNS` |
| `02-tools-logger.js` | 320 | M04–M05b | `TimeTool`、`ByteTool`、`ERR`、`ErrorLog`、`SyncChangeTrace`、`DevMode`、`debounce` 等通用工具 |
| `03-record-key.js` | 151 | M06 | `RecordKey`：键解析、续播秒数判定、`buildUrl` |
| `04-page-data.js` | 365 | M07–M08 | `PageData`、`LegacyMigration` |
| `05-record-normalizer.js` | 741 | M09–M11 | `RecordNormalizer`、容器标题对齐、`mergeContainers`、`findLocalContainerToMerge` |
| `06-history-view-index.js` | 666 | M12–M13 | `HistoryViewIndex`、`refreshOpenHistoryLists` |
| `07-record-store.js` | 942 | M14 | `RecordStore`：热层记录读写与去重 |
| `08-cold-archive-store.js` | 921 | M14 | `StorageOperations`、`ColdArchiveStore` |
| `09-storage-router.js` | 743 | M14 | `StorageRouter`：热层与冷库的路由 |
| `10-cold-archive-api.js` | 137 | M14 | `ColdArchiveApi`、`BackupDirStore`、清理按钮文案 |
| `11-storage-api.js` | 1978 | M15 | `StorageApi`：导入导出、迁移、清理 |
| `12-search.js` | 127 | M16–M17 | `decorateEntry`、`SearchQuery` |
| `13-history-list-renderer.js` | 1130 | M18 | `HistoryListRenderer`：条目/分组/快照渲染与右键菜单 |
| `14-card-dom.js` | 121 | M19 | `CardDom`：卡片 DOM 识别 |
| `15-official-history-sync.js` | 618 | M20 | `OfficialHistorySync` |
| `16-recorder-router.js` | 110 | M21 | `Router`、`PageRecorderController` |
| `17-playback-recorder.js` | 1411 | M21 | `startPlaybackRecorder`：播放位置采集主体 |
| `18-live-and-card-badge.js` | 336 | M21–M22 | `startLiveRecorder`、`startCardBadgeRenderer` |
| `19-ui-helpers.js` | 490 | M23–M25 | 拖动、尺寸记忆、停靠吸附、面板高度 |
| `20-inject-style.js` | 1005 | M26 | `injectStyle`：全部内嵌 CSS |
| `21-playback-ui.js` | 496 | M27–M29 | 悬浮窗构建、历史解析、`PlaybackUI` |
| `22-history-page-ui.js` | 126 | M30 | `HistoryPageUI` |
| `23-settings-operations.js` | 401 | M31–M33 | 自动同步、`loadSettings`、`registerMenus`、`SettingsOperations` |
| `24-settings-window.js` | 2011 | M34 | 三步确认、`createSettingsWindow`、`refreshSettingsWindow` |
| `25-cover-service.js` | 200 | M34b | `CoverService`：按 BV / ep / 直播间取封面、批量补齐与失败短路 |
| `26-main.js` | 157 | M35–M37 | 本地记录修复、`mainInit`、IIFE 收尾与调用 |

**构建规则**

- 改代码只改 `modules/`，改完必须 `node tools/build-userjs.mjs` 重新生成产物。
- 提交前跑 `node tools/build-userjs.mjs --check`，产物与模块不一致会直接失败。
- 结构校验：5.15.8 的产物与拆分后的产物逐字节相同（943722 字符），拆分本身不含任何语义变化。
- **不要单独对模块跑 `node --check`**：`00-head.js` 只有 IIFE 开口、`26-main.js` 只有收尾，单独看语法不完整是预期的。
- **不要调整模块顺序**：拼接顺序等于原文件顺序，`const` 存在 TDZ，换顺序会炸。

---

## 轴一：功能层（M01–M37）

| 编号 | 层 | 职责 | 关键对象 / 函数 |
|---|---|---|---|
| M01–M03 | 常量层 | 内部键名与协议、运行参数、CSV 字段 | `RECORD_CHANGE_EVENT`、`CONFIG`、`CSV_COLUMNS` |
| M04–M05 | 工具层 | 时间换算与格式化、油猴存储用量 | `TimeTool`、`ByteTool` |
| M05b | 诊断层 | 错误码表与运行日志 | `ERR`、`ErrorLog`、`reportError` |
| M06, M08–M09 | 身份层 | 记录键解析、旧格式兼容、数据规范化 | `RecordKey`、`LegacyMigration`、`RecordNormalizer` |
| M07 | 采集层 | 从当前播放页解析番剧身份 | `PageData` 的番剧部分 |
| M10–M11, M14 | 存储层 | 容器合并、容器查找、原始记录读写与一致性 | `mergeContainers`、`RecordStore`、`StorageOperations`、`ColdArchiveStore`、`StorageRouter`、`ColdArchiveApi` |
| M12–M13 | 索引层 | 视图索引与最近快照、已打开列表刷新 | `HistoryViewIndex`、`refreshOpenHistoryLists` |
| M15, M32–M36 | 运维层 | 清理 / 导入导出 / 迁移、设置读取、启动修复 | `StorageApi`、`loadSettings`、`registerMenus`、`normalizeAllLocalRecords` |
| M16, M18 | 渲染层 | 条目展示状态、列表 HTML | `decorateEntry`、`HistoryListRenderer` |
| M17 | 查询层 | 搜索语法与条件匹配 | `SearchQuery` |
| M19–M22, M31 | 采集层 | 卡片 DOM 识别、官方历史同步、播放/直播采集、卡片标记 | `CardDom`、`OfficialHistorySync`、`startPlaybackRecorder`、`startLiveRecorder`、`startCardBadgeRenderer` |
| M23–M25 | 交互层 | 拖动、尺寸记忆、停靠吸附 | `makeDraggable`、`setupPersistentResize`、`makeDockableFloat` |
| M26 | 样式层 | 全部内嵌 CSS，14 个片段 | `injectStyle` |
| M27–M30, M34 | 界面层 | 播放悬浮窗（构建 / 解析 / UI）、历史记录页、设置窗口 | `PlaybackUI`、`HistoryPageUI`、`createSettingsWindow`、`refreshSettingsWindow` |
| M37 | 入口层 | 启动入口 | `mainInit` |

检索方式：在编辑器里搜 `【模块 M` 依次跳转；文件头也有一张同源索引。

---

## 轴二：样式族（A–I）

| 族 | 内容 | 代码位置 |
|---|---|---|
| A 玻璃面板 | 面板壳、遮罩、毛玻璃、入场动画（历史面板 / 播放浮窗 / 设置窗 / 菜单 / 对话框同一种语言） | `playbackFloat`、`playbackMenu`、`settingsBase`、`settingsLayoutOverrides`、`historyPanelAndSearch`、`historyPagePanel` |
| B 数值滑轨 | `liquid-slider / track / fill / thumb / markers / node` | `settingsBase`、`settingsLayoutOverrides` |
| C 开关 | `toggle-input` + `toggle-track` | `settingsBase` |
| D 列表 | 条目、分组卡、分集子列表、快照、类型标签 | `historyRecordsAndGroups`、`historyPanelAndSearch`、`historyPageControls` |
| E 卡片角标 | 来源标签 + 底部进度条 | `cardBadges` |
| F 菜单与对话框 | 右键记录菜单、「调整观看次数」对话框 | `recordMenusAndDialogs`、`playbackMenu` |
| G 主题变量 | token 定义 + 组件映射 + 预设 / 深浅色 / 取色预览 | `themeVariablesAndOverrides`、`darkThemeOverrides`、`themeEditorAndPreview` |
| H 状态修饰 | `is-active`、`is-danger`、`bvh-resizing`、`bvh-dragging` | `panelDragAndResize` 及各片段内联状态规则 |
| I 字号 | `--bvh-ui-font-size`、`--bvh-setting-font-size` | `settingsLayoutOverrides`、各片段 |
| J 忙碌遮罩 | `.bvh-settings-busy`、`.bvh-settings-spinner` | `settingsBase`（`createSettingsWindow` 末尾）+ `SettingsOperations.sync` 控制显隐 |

---

## 片段 → 创建者对照

改样式前先确认"这段 HTML 是谁产出的"，否则容易改了规则却找不到元素。

| 片段 | 族 | 规则数 | 由谁创建 |
|---|---|---:|---|
| `cardBadges` | E | 3 | M22 `startCardBadgeRenderer` |
| `playbackFloat` | A | 2 | M29 `PlaybackUI.render`（`#bvh-status-float`） |
| `playbackMenu` | A/F | 6 | M29 `PlaybackUI.render`（菜单面板） |
| `settingsBase` | A | 21 | M34 `createSettingsWindow` |
| `settingsLayoutOverrides` | A/B | 21 | M34 `refreshSettingsWindow`（放大版排版） |
| `historyPanelAndSearch` | A/D | 10 | M29 `PlaybackUI.render`（历史面板与搜索） |
| `recordMenusAndDialogs` | F | 11 | M18 `HistoryListRenderer._bindRecordContextMenu` |
| `historyRecordsAndGroups` | D | 38 | M18 `_renderRecordGroup` / `_renderRecordItem` / `_renderSnapItem` |
| `historyPagePanel` | A | 1 | M30 `HistoryPageUI.init` |
| `panelDragAndResize` | H | 5 | M24 `setupPersistentResize` + M23 `makeDraggable` |
| `historyPageControls` | D | 2 | M30 `HistoryPageUI.init` |
| `themeVariablesAndOverrides` | G | 57 | 全局（M26 自身 + 各界面共用） |
| `darkThemeOverrides` | G | 35 | 全局（黑金预设） |
| `themeEditorAndPreview` | G | 24 | M34 `refreshSettingsWindow` 的配色区 |

---

## 备份确认协议（5.10.21 起）

导出的唯一目的是"删之前先有一份外部副本"，所以**保存是否真的完成**决定了能不能删。协议拆三段，不许合并：

| 阶段 | 函数 | 是否写存储 | 说明 |
|---|---|---|---|
| 构建 | `prepareFullBackup(scope)` | 否 | 只生成 payload / 文件名 / 体积，放在 `StorageApi._pendingBackup` |
| 保存 | `saveBackupVerified(prep, handle, opts)` | 否 | 按能力逐档降级，见下表 |
| 登记 | `confirmBackup(prep, method)` | 是 | 只有成功或用户明确确认后，才写 `EXPORTED_RECORDS_KEY` 与 `BACKUP_CONFIRM_KEY` |

保存档位（`saveBackupVerified` 从强到弱）：

| 档 | 判定依据 | 结果 | 备注 |
|---|---|---|---|
| `default_dir` | `getFileHandle` → `createWritable` → `write` → `close()` 完整返回 | `ok`，自动登记 | 需先在设置页记住目录（`BackupDirStore`）；一次授权后不再弹任何对话框；失败记 E2010 并继续降级 |
| `picker` | `createWritable` + `close()` 完整返回 | `ok`，自动登记 | 需要点击手势；调用方应先 `requestBackupHandle`；沙箱里必须用真实窗口调用（`_nativeSaveFilePicker` / `_openSavePicker`），否则报 Illegal invocation |
| `gm_download` | `GM_download` 的 `onload` 回调 | `ok`，自动登记 | 需要 `@grant GM_download`；首次使用浏览器会问"允许下载" |
| `download` | 只有 `a.click()`，拿不到任何结果 | `pending` + E2004 | 必须由用户点"我已确认文件已保存" |

**默认保存目录（5.10.30 起）**：`requestBackupTarget(filename)` 是导出入口统一的第一步——有已记住的目录就授权后直接写入，没有才在点击手势内弹系统保存对话框。目录句柄存在独立小库 `bvh-backup-dir-v1`（store `handles`，key `default`），**绝不与冷库共库**，避免升版本把现有冷库判成失联。句柄本身不可序列化，清除即 `BackupDirStore.clear()`；权限被收回（`queryPermission` 非 granted）时自动退回系统对话框，界面在目录名后标"权限失效"。

`opts.pickerTried=true` 表示调用方已弹过保存对话框，避免重复弹第二个。
`GM_download` 走 `data:` URL（不用 `blob:`，内置下载器解析 blob 不稳定）；90 秒内既无 `onload` 也无 `onerror` 则以 E2007 收口，避免设置页永久卡在忙碌状态。

三条不变量：

1. **`prepare` 绝不写 `EXPORTED_RECORDS_KEY`**。下载、取消、失败都不会让记录变成"可清理"。
2. **登记前逐键比对当前值**。`prepare` 到 `confirm` 之间被改过的记录从标记中剔除，避免新值被误标为已备份。
3. **`cleanExpireRecords` 只认已确认备份**。范围导出后，范围外的过期记录会保留，并在确认文案里给出数量。

待确认状态下只有三个按钮，含义必须固定，不要合并：

| 按钮 | 实际动作 | 何时使用 |
|---|---|---|
| 用系统对话框另存（成功后自动登记） | 重新 `showSaveFilePicker` → 写入 → `close()` → 自动 `confirmBackup` | 第一次导出被浏览器拦下、或降级成了普通下载 |
| 我已在下载列表确认过文件 | 只调 `confirmBackup(prep, 'download')`，不写盘 | 普通下载已落盘，由用户背书 |
| 取消这次备份 | 清 `_pendingBackup`，不登记 | 放弃这份内容 |

环境里没有可用保存对话框时，“另存”按钮置 `disabled` 并写清原因——否则它会再降级一次下载，凭空多出一份文件。

`migrateToContainerStructure` 不再隐式导出，改为前置条件 `hasConfirmedBackup()`；未确认直接中止（E2004）。

范围参数只作用于最终合并集，payload 的 `format`/`version` 不变，`importRecords` 无需改动：

```
scope = { kind: 'all' | 'video' | 'bangumi' | 'live' | 'collection' | 'gm', since, until }
```

`kind='gm'` 从 5.14.2 起改走 `StorageRouter.readHotRecordsForBackup()`：只 `GM_listValues()` + 归一化取值，**不与冷库合并**，导出的就是热层原样。改之前它是在合并结果上按“`GM_getValue(key)` 是否存在”筛键，内容仍是冷库与热层合并后的值。其余 `kind` 与 `null`（全量）仍走 `readAllRecordsForBackup()` 的合并全集。冷库里的记录不会因这份备份被放行为可清理。

CSV 有两条出口，共用 `_exportCSV(entries, label, fileSuffix)`：

| 入口 | 数据来源 | 用途 |
|---|---|---|
| `exportCSVRecords()`（导出热层 CSV） | `GM_listValues()` + `GM_getValue`，主存模式下即当前库 | 快速核对热层 |
| `exportAllCSVRecords()`（导出全部 CSV） | `StorageRouter.readAllRecordsForBackup()`，与完整备份同源 | 已归档记录也一起看 |

两者都只读，不写 `EXPORTED_RECORDS_KEY`，因此不会放行清理。
DB 主存模式下热层就是当前库，两条出口内容一致，`data-backup-csv` 会被置灰，只留“导出全部 CSV”。

---

## 错误码

`ERR` 按域分段，新增错误先登记再用；所有面向用户的失败走 `reportError(code, detail, {where})`：

| 段 | 范围 | 典型码 |
|---|---|---|
| E1xxx | 导入 | E1001 非 JSON、E1002 顶层非对象、E1101 字段无法识别、E1201 合集身份冲突、E1202 回读不一致 |
| E2xxx | 备份导出 | E2001 非历史页、E2002 主存库不可用、E2003 用户取消、E2004 保存未确认、E2005 浏览器拒绝写入、E2006 生成失败、E2007 等待下载结果超时、E2008 GM_download 失败、E2009 下载被拦截、E2010 写入默认目录失败、E2011 不支持选择目录、E2012 默认目录无写权限 |
| E3xxx | 存储 | E3002 写入校验失败、E3003 冷库失联、E3004 版本不兼容 |
| E4xxx | 冷库归档 | E4001 冷库导入失败、E4002 归档中断、E4003 移除旧库登记失败 |
| E5xxx | 维护工具 | E5001 迁移未完成、E5002 归并失败、E5003 身份修复失败 |
| E6xxx | 采集 | E6001 同步整体失败、E6002 同步单条失败、E6003 播放记录写入失败 |

日志写 `bvh_error_log_v1`，环形保留 50 条，且被 `ByteTool.calcStorageSize` 排除在容量统计之外。
设置页"运行日志"组按错误码归类显示（`E1201 ×2`），并支持一键复制。

### 失败必须可查（5.11.1 起）

判定标准：**用户能感知到“结果少了 / 没记上 / 失败了”，就必须能事后查证是哪一条、为什么。**

- 只写 `console.warn` / `console.error` 而功能仍在内部自动降级、且自带“下次启动重试”的路径（缓存读写、索引重建、跨标签刷新、残留清理、不可用冷库跳过），保持只打控制台，不进日志，避免噪音。
- 属于前者的路径一律补 `reportError(..., { silent: true })`，`where` 写明调用点：
  - `syncOfficial`：同步单条失败（E6002）。一次同步最多逐条记 12 条，其余写一条汇总，防止 50 条环被同类失败刷满。
  - `playbackCheckpoint`：检查点未提交 / 落盘失败 / 保存异常（E6003）。同键同因 60 秒内只记一条，同理防刷屏。
  - `bangumiUpsert`、`mergeEpIntoSeason`：分集无法确定所属整季、遇到旧多分集容器、ep 归并 ss 失败（E1102）——这正是“番剧没进合集”的上游原因。
  - `autoArchive`：自动归档失败（E4002），热层数据此时会保留。
- 同步的返回值 `summary` 带 `failures[]` 与 `skip.{noChange,timeParse,writeFailed}` 三个拆分计数：历史页 alert 列前 10 条明细，设置页静默入口列前 3 条，两者都指向“运行日志”取完整清单。

---

### 合集标题来源锁（5.14.0 起）

以前容器标题是“有值就写”，`_mergePartIntoContainer` 注释写着“只接受明确采集到的合集名”，但代码没校验它是不是真的合集名——上游只要把分集名塞进 `collectionTitle`，标题就被覆盖。现在统一走 `applyContainerTitle(container, title, source)`：

- 等级：`video`（分集名 / 视频名 / 官方历史标题 / 官方多P接口 `data.title`）= 1，`official`（官方季名、系列名、旧版遗留标题）= 2，`collection`（播放页 `.video-pod__header .title.jumpable` 的 `title` 属性、合集页扫描到的 `info.collectionTitle`）= 3。
- 规则：新来源等级 **低于** 现有等级时拒绝写入；同级允许写（合集改名要能纠正）；容器标题为空时任何来源都能先填上，并记住来源。
- 老数据没有 `titleSource` 但标题非空 → 按 `official` 处理：分集名再也改不动它，官方/合集名还能纠正。
- 容器新增 `titleSource` 字段：`normalizeCollection` 只保留三个合法值，`mergeContainers` 让 `titleSource` 跟着被选中的那个标题走。
- 写入点已全部改接：`_mergePartIntoContainer`（播放页/同步入口）、`_mergeEpisodeIntoSeason`（系列名）、扫描迁移的两处（`containerTitleFillOnly` 按 video 级）、番剧季名修复（official/collection）、两条“补空”逻辑（补空按 video / collection）。
- 可信度来源：`collectPlaylistInfo` 返回 `collectionTitleVerified`（只有 headerLink 的 `title` 属性才为 true），`applyCollectionInfo` 把这个标记同时写到 `record.collectionTitleVerified` 与 `upsertRecord` 的 `containerTitleVerified`。

### 点击记录打开视频的续播（5.15.6 起）

列表里点记录打开视频，默认跳到上次看到的位置，靠链接参数实现，不靠进页面后调播放器。

- 参数：`RecordKey.buildUrl(key, { startSeconds })`，普通视频追加 `?t=180`；分 P 键本身是 `BVxxx?p=3`，末尾已带 `?`，`withQuery` 改用 `&t=180`，`p` 与 `t` 同时生效。番剧单集 `bangumi/play/epNNN` 同样处理；直播没有秒数概念，不追加。不传 `startSeconds` 时行为与旧版完全一致。
- 整季 `ssNNN` 不走续播（5.15.7 起）：季记录的快照 `pos` 属于某一具体集，拼成 `bangumi/play/ssNNN?t=秒` 时，B 站落地的集与这个秒数不是同一集，点进去会先跳到别的集再 seek，表现成"乱跳"。`buildUrl` 对 `isSeasonKey` 的键不再追加 `t`，单集 ep 与多 P 视频不受影响。
- 秒数来源：`RecordKey.describeResume(snapshots)` 按 `ts` 从新到旧找第一条有精确秒数的快照，返回 `{ second, reason }`；`pickResumeSecond` 是只取秒数的简写。记录级 `lastProgress` 只有百分比、没有时长，无法反推秒数，因此不参与。
- 不续播的五种情况：该快照 `completed === true`；进度 ≥ `RESUME_SKIP_PROGRESS`(95%)，避免点进去立刻结束；`pos` 为 null（官方历史同步的老记录只有百分比，此时继续往前找）；`pos < RESUME_MIN_POS_SEC`(5 秒)，当作刚开头；往前找的跨度超过 `RESUME_LOOKBACK_MS`(30 天)。
- 前三种判定为"终态"，命中即停止、不再往更旧的快照找；只有 `pos` 为 null 才继续往前找，这样官方同步的百分比快照不会挡住更早的精确秒数。
- 排查：开发者模式下列表渲染会把跳过原因打到控制台（`ok` / `completed` / `progress-done` / `position-unknown` / `too-early` / `lookback-expired`）。
- 入口：分集行、最近快照行、记录行（冷库搜索结果走同一个渲染函数）三处都传续播秒数。右键菜单在可续播时多出「从头播放」，用于想重看的场景。

### 主题配色的读取与镜像（5.15.5 起）

主题色由 `document.documentElement` 上的 `--bvh-theme-*` 内联变量提供，CSS 里另有默认粉色兜底。

- 权威源是油猴存储 `bvh_color_theme_settings_v1`（v3 结构）。浏览器长时间闲置后扩展被挂起，唤醒初期首次 `GM_getValue` 可能返回空，主题会落到默认粉、需再刷新一次才恢复。
- 镜像：保存设置与读到有效值时会写 `localStorage['bvh_color_theme_mirror_v1']`（只含配色，不含观看数据）。`readColorThemeState` 先读油猴、读不到再读镜像，`pickThemeSettings` 只在 `version === 3` 时认值。`localStorage` 不可用时整段静默跳过。
- 启动后 `syncThemeUntilReady` 按 0.5s / 1.5s / 4s / 8s 递增重试套色，只在“油猴仍为空”时继续，读到有效值立即停止，避免把用户真的选的粉色当成未就绪。

### 写入核验与冷库提升的判定口径（5.15.4 起）

`RecordStore.setCommitted` 写完会走 `_verifyCommitted(key, value, completion)` 做“落盘核验”，防止写入被吞。

- 历史页非主存模式下，`StorageRouter.setValue` 写完热层后返回的是 `_trackWrite(... _promoteColdRecordToHot(key))`，也就是**提升合并**的完成信号：冷库里若还有同键副本，会把它与刚写入的值合并（快照取并集、`watchCount` 取最大）后写回热层，再删冷库副本。
- 因此核验的 `saved` 可能是“本次写入 + 冷库残留副本”的合并版，与传入的 `value` 必然不全等。旧口径做全等比较，只有存在冷库残留副本的记录会成批误报“记录落盘核验不一致，源记录保留”。
- 现口径：全等时直接通过；否则把 `saved` 再和 `value` 合并一次（`_mergeRecords(key, value, saved)`），结果仍等于 `saved` 说明本次写入内容确实都在盘上，判成功。真正丢内容（落盘值里没有本次写入的快照）时合并结果不等于 `saved`，仍报错，守门能力不降。
- 同类日志口径：整季卡片本地没有对应季容器属于设计性跳过（不新建空季），单独计入 `skip.seasonNoContainer`，不再写 `E6002`，避免刷满只留 50 条的运行日志环。

### 同 collectionKey 下多容器标题对齐（5.15.2 起）

跨 BV 合集在存储里是一个 BV 一个容器，靠 `collectionKey` 相等归组，因此“同一个合集”可能同时存在好几条容器记录，标题各不相同。典型脏数据：容器 A 的标题就是它唯一那一集的视频名（`part.title === container.title`），容器 B 的标题才是合集级名称（`part.title ≠ container.title`）。

- 纯函数 `resolveSiblingCollectionTitle(containers)`：容器标题等于其**唯一**分集标题时算“视频名型”；同组里存在“非视频名型”容器时，若后者标题唯一，就用它作为目标名，targets 为视频名型容器的 key。另外记录里旧字段 `collectionTitle`（normalize 只保留 title 会丢掉）也作为候选名。只有一个容器、全是视频名型又没有候选、或候选冲突时返回 `null`（不猜）。
- 分组必须先跨层合并（`groupContainersByCollectionKey`）：同一合集可能一条容器在冷库、另一条在热层，各自分组会永远凑不齐一对。
- 冷库侧 `ColdArchiveStore.collectCollectionContainers(limitRows = 8000, onProgress, timeoutMs = 8000)`：只读收集，每库 `readRecords` 一次，读库带超时、每 300 条让出主线程；超过 `limitRows` 返回 `tooLarge`（此时只用热层判定，避免拿半截分组做判断）。
- 热层侧 `StorageApi.collectHotCollectionContainers()`：只读遍历 `GM_listValues()`，返回容器数组与键集合。
- 写入：target 的键在热层就走 `StorageApi.applyTitleToHotContainer(key, title)`（`_clone` 试算、`RecordStore.updateCommitted`、顺带分集标题自检）；否则走 `ColdArchiveStore.applyTitleToArchivedContainer(key, title)`（内部即 `applyCollectionTitleToArchived`，带等级锁与多库回读核验）。
- 触发：共用入口 `reconcileCollectionTitlesNow()`。历史页打开、`reconcileDirectory` 之后延迟 1.8 秒自动跑一次，`siblingTitleSyncDone` 保证每个标签页只跑一次；设置 → 维护工具“对齐同合集容器标题”按钮与油猴菜单同名项可手动触发。
- 排查：命中 0 时结果与页面底部通知会报“扫描库数 / 条数 / 组数 / 多容器组数”，多容器组的 key、标题与分集标题会打到控制台，用来确认是分组拆散还是规则不认。
- 写入等级用 `official` 而不是 `collection`：这是本地推断出来的名字，能改掉 `video` 级标题，但不会把推断结果锁成页面确认过的最高级。

### 冷库记录也能纠错（5.15.0 起）

上面的锁和合并规则只解决“别被覆盖”，但归档记录本身没有纠错路径：`repairKnownPlaylistPartTitles` 枚举的是 `GM_listValues()`，热层副本被释放之后，冷库那份就不在任何扫描视野里，错误标题会永久留着。

- `ColdArchiveStore.locateRecords(keys)`：对每个可用库开一次连接、批量 `get` 指定的键，多库同键用 `_mergeRecords` 合并，返回 `{ ids, data }`。只点读，不遍历整库。
- `ColdArchiveStore.applyCollectionTitleToArchived(key, incoming)`：在 `updateMergedRecord(ids, key, fn)` 里按锁规则就地改写——容器走 `applyContainerTitle(..., 'collection')`；扁平记录只在“没有 `collectionTitleVerified` 或名字一致”时才改，改完标 `collectionTitleVerified = true`；`collectionKey` / `authorName` 只在缺省时补。写前先按合并值试算，没变化直接返回，不碰盘。
- 触发：`repairKnownPlaylistPartTitles` 末尾的冷库通道，仅在 `info.collectionTitleVerified === true` 时执行；候选键为当前视频的分集键、所属 BV 容器和 `${bv}#legacy`（旧版容器键），不逐集扫库。热层是否已有该键不再作为跳过条件（热层写入只会删同键冷库副本）。失败记 `E4002`（`where=repairCollectionTitle`），保留原值。
- 分集标题自检 `repairCollectionPartTitles(container)`（5.15.1 起）：若同容器里存在 title ≠ 合集名的正常分集，则把 title 等于合集名的那几条改成 `smallCollectionTitle`（≠ 合集名时），否则 `第{p}集`，拿不到 `p` 就不改；整季标题全等于合集名时不误判。热层锁内提交与冷库改写都会调用。
- `normalize` 相应放宽：`collectionTitleVerified === true` 现在也算“合集结构证据”并被保留，否则纠正后的 `collectionTitle` 会被规范化丢掉。

### 合并时同样按等级选标题（5.14.1 起）

写入锁只挡“新数据盖旧数据”，合并是另一条路：两份记录合成一条时，旧版 `mergeContainers` 是 `target.title || incoming.title`，谁排在前面谁赢。冷库→热层（`_readMergedRecords`）、主存迁移（`_migrateToPrimary`）、冷库导入（`_putRecords` + `mergeExisting`）、跨标签重放都走这条，于是低等级标题能把真合集名顶掉。

- `pickContainerTitle(target, incoming)`：无标题一方认输；等级不同则高的赢；等级相同看 `updatedAt`，更晚写入的一方赢；仍打平才保留 `target`。
- `_mergeRecords` 的容器分支 `mergeContainers(toContainer(left), toContainer(right))` 自动继承这套规则。扁平记录转容器时标题按 `official` 级对待（`collectionTitle` 派生，不带 `collection` 标记，避免老脏数据锁死最高级）。
- 归档写库的 `preferIncomingTitle` 也改成分级：容器用 `CONTAINER_TITLE_RANK`（video 1 / official 2 / collection 3），扁平记录仍用旧的“player > official”。
- 重放旧写入的 `applyEntity` 增加 `containerTitleRank(next) >= containerTitleRank(latest)` 条件，低等级 incoming 不再覆盖高等级 latest。

---

### 归档不立刻删热层（5.13.0 起）

- 归档写完全部候选、回读校验通过后，不再 `deleteRaw`，而是写台账 `GM[COLD_HOLD_KEY] = 'bvh_cold_hold_v1'`，形如 `{ [key]: { at, coldId } }`；`readHold / writeHold` 会丢掉非记录键与非法时间，空台账直接把 GM 键删掉。
- 释放：`ColdArchiveStore.releaseHeldRecords({ retainDays, targetId })` 只处理 `now - at >= retainDays` 的键，逐条按 `coldId` 找库（库没了退回默认目标库），把热层当前值 `_putRecords(merge, preferIncomingTitle)` 再写一次，`getRecord` 回读与写入结果逐字节比对一致才 `deleteRaw(..., {hotOnly:true})`。任何一步失败就留着，记 `E4002`（`where=releaseHold`）。
- 候选过滤：已在台账里的键不再参与归档，否则每轮归档都会重置 `at`，永远到不了期。
- 触发：`_archiveOldRecords` 开头先释放一次（归档时顺带清）；打开 history 页时若台账非空且本次不会跑归档，单独在 `StorageOperations.run(keys, ...)` 里再释放一次，与自动归档周期解耦。
- 配置：`CONFIG.COLD_HOT_RETAIN_DAY`（默认 45，存 `COLD_ARCHIVE_SETTINGS_KEY` 的 `hotRetainDays`）。保存时 `max(归档年龄, 输入值)`，所以不会出现“保留期比归档年龄短”。

---

### 开发者模式（5.12.0 起）

设置页第九组，排在“运行日志”之后。它不改任何业务逻辑，只决定右键菜单里有没有“写回原始数据”。

- 开关：`GM[DEV_MODE_KEY]`（默认 false）。开启必须走 `openTripleConfirm` 三步（能力说明 → 无二次确认/无业务校验的风险 → 冷库同样生效 + 建议先备份）；关闭不走确认，也不动数据。
- 留档：`GM[DEV_EDIT_BACKUP_KEY]` 环形数组，`DevMode.pushBackup / lastBackup / popBackup`，只留最近 `DEV_EDIT_BACKUP_LIMIT = 10` 份。两个键都进 `ErrorLog.EXCLUDED_FROM_SIZE`，不计容量、不进记录统计。
- 入口：`_bindRecordContextMenu` 里 `DevMode.isOn()` 为真时追加“☠ 开发者：写回原始数据”，走 `_openDevEditDialog(containerKey, coldDatabaseIds)`。
- 读：热层 `StorageRouter.getValue`（ep 键再退到 `readEpisodeExact().container`）；冷库用 `ColdArchiveStore.getRecord` 逐库读再 `StorageRouter._mergeRecords` 合并。
- 写：热层 `RecordStore.setCommitted(key, normalized)`；冷库 `ColdArchiveStore.updateMergedRecord(dbIds, key, () => parsed)`（多库同时覆盖）。
- 校验只有三条：能 `JSON.parse`、顶层是对象、`type === 'collection'` 不能翻转。**不做**业务校验（快照顺序、次数、归属都不管），这是故意的：它就是给调试用的。
- 失败：`E5004`（`where=devEdit / devUndo`），进运行日志。
- 撤销：设置页“撤销最近一次写回”按留档里的 `coldDatabaseIds` 决定走冷库还是热层写回，并 `popBackup`。

---

### 作者名只从可信位置取（5.11.4 起）

- 番剧/国创/电影/电视剧（`context.isBangumi === true`）**一律不取作者**：这类页面没有 UP 主，而 `space.bilibili.com` 链接在右栏推荐、评论区头像、追番列表里到处都是，全页选择器抓到谁就是谁。
- 普通视频只在明确的信息区取：`#v_upinfo / .up-panel-container / .up-info-container / .video-owner` 内的 `.up-name / .username / .name`，不再保留 `a[href*="space.bilibili.com/"] .name` 这类全局兜底。
- 整季容器（`_mergeEpisodeIntoSeason`）的 `authorName` 视为坏值：写入时若已有值就清空。旧版本曾把路人 UP 经容器固定成一季的作者，只清这一项，不动快照/次数/标题。
- 官方历史同步的进度值统一 `clampProgressText` 截到 0–100：整季卡片会把“已看集数/总集数”混进同一条进度样式，能算出 `1893%` 这种数。

---

### 整季卡片走整季聚合（5.11.3 起）

官方历史对番剧/国创常给 `/bangumi/play/ssNNN` 的**整季卡片**：只有“看了这一季 + 时间 + 进度”，没有 ep 身份。

- 旧做法（5.11.2 及以前）：当作普通记录走 `readSyncRecord`/`upsertRecord`。读侧 `p === 1` 兜底把该季第 1 集当成本条记录，写侧 `_mergePartIntoContainer` 找不到 `bv=ssNNN` 的 part 就**新建一条假分集**。由于 part 不保存 `mediaSubtitle/mediaTags`，元数据比对永远不相等 → 每轮同步都判“仅元数据变化”，白写盘并污染分集。
- 现做法：`_runSync` 命中 `type=bangumi && RecordKey.isSeasonKey(key)` 时走独立分支。
  - `RecordStore.readSeasonAggregate(key)` 取整季视图：`legacyAggregate.snapshots` ∪ 所有 part 的 `snapshots`。
  - 同一分钟（`minuteKeyOf` 相同）已存在快照 → 视为同一件事，计跳过，不改任何字段。
  - 否则 `RecordStore.upsertSeasonAggregate(key, record)` 把这条观看并进 `container.legacyAggregate`，再 `setCommitted` 落盘；**不新增、不占用任何 part**。
  - 本地没有该季容器 → 不新建空季（只有聚合、没有分集的季节在列表里既说不出是哪一集，也像新番剧），跳过并记 `E1102`（`where=syncOfficial`）。
- 分集记录（ep 键）不再把 `mediaType/mediaSubtitle/mediaTags` 计入 `metadataChanged`：这三项不会落到 part 上，比对无意义。分集只把“标题补全”和“作者变化”算作变更。

---

失败要能查，“这次到底改了哪几条”同样要能查，但它**不是长期档案**，所以走另一条通道。

- 载体：`sessionStorage[SYNC_UPDATES_TEMP_KEY]`（`bvh_sync_updates_tmp_v1`），由 `SyncChangeTrace.read/write/clear` 三个方法收口。**只写 sessionStorage，绝不进 GM 存储**，因此关标签页/刷新即消失。
- 写入时机：`_runSync` 每次结束覆盖写一次，内容为 `{ at, scanned, added, updated, totalItems, items[] }`；`items` 截到 `SYNC_UPDATES_TEMP_LIMIT = 50` 条，`totalItems` 记录截断前的真实条数。
- 条目形状：`{ key, kind, detail, at }`。`kind` 取值固定四类——`新增`、`新观看`、`同一次观看覆盖`、`仅元数据变化`，即“新增写进去”和“更新为什么算更新”在同一个字段里区分。
- 呈现：历史页面板列表**最上方**（压在“最近 N 次快照”之上）的 `_appendSyncChangesCard`，挂在 `renderInto` 的 history-page `onFinish` 里；全量整理未完成（`isBuilding`）时也挂一次，避免刚同步完看不到。默认收起，可展开、复制、关闭（关闭即 `SyncChangeTrace.clear()` 并移除卡片）。
- 边界：只读、只展示，不参与任何记录判定；没有数据时不挂卡片；只在 `/history` 页面出现。

---

## 设置页分组（M34）

顺序即用户看到的上到下：**常用个性化在前，调试与破坏性操作在后。**

| 组 | id | 内容 |
|---|---|---|
| 界面配色 | `bvh-group-theme` | 字号、预设主题、高级取色、对比度修正 |
| 面板尺寸 | `bvh-group-panel-size` | 历史页面板底部按钮条高度（24–56 px）、显示面板对照、恢复默认 |
| 观看去重 | `bvh-group-dedup` | 判定方式、时间差上限、进度差上限 |
| 记录与保留 | `bvh-group-retain` | 过期天数、同步页数、快照条数、来源配额、短观看阈值 / 保留天数 |
| 冷库与存储 | `bvh-group-cold` | 归档年龄 / 周期 / 开关、无结果查冷库、删空白库、立即归档、冷库清单、导入到冷库 |
| 数据导入导出 | `bvh-group-transfer` | 导出完整备份（含范围、时间筛选与默认保存目录）、导出热层 CSV、导出全部 CSV、导入到当前存储、同步官方历史、备份确认闸门 |
| 维护工具 | `bvh-group-maint` | 重置次数、归并单集、修复身份、迁移到合集容器、清理过期、清理短观看、清空全部 |
| 运行日志 | `bvh-group-log` | 错误码归类、复制全部、清空日志 |

新增按钮统一放在 `bvh-cold-management` 容器里，复用现有按钮样式与忙碌锁；
每个按钮下方必须有一行常驻说明（做什么 / 影响什么 / 能否撤销），不依赖 `title` 悬浮提示。

### 面板按钮条高度（5.11.0 起）

**分工原则：能从外面拖的不进设置页，进设置的只有"外部拖不到、点不准、容易误触"的内部尺寸。**

- 面板整体宽高：直接拖历史页面板 / 播放页浮窗右下角边框（`setupPersistentResize`，键 `BVH_PANEL_SIZE_*_V1`），不进设置页。
- 面板**内部**的底部按钮条高度：进 `面板尺寸` 组，键 `BVH_HP_ACTIONS_HEIGHT_V1`，范围 24–56 px、默认 34 px。
  - CSS 只读变量 `--bvh-hp-actions-btn-height`（`min-height` + `display:flex;align-items:center` 居中），base 与 dark 各一处引用；`applyHpActionsHeight(px)` 写到 `document.documentElement`。
  - `mainInit` 在 `loadSettings()` 之后立刻应用一次，首屏即生效；滑轨松手才 `GM_setValue`，拖动中不写。
  - **对照预览**：拖滑轨 / 点"显示面板对照调整"时调 `beginHistoryPanelPreview(overlay)`——把 `#bvh-history-page-panel` 固定贴屏幕左缘、抬到 `z-index:10051`（高于设置遮罩 10050），同时设 `opacity:0.68` 与 `pointer-events:none`：**半透明浮在最上层，鼠标点上去直接穿透到设置窗口**，既看得见真实按钮条、又不挡拖滑轨。设置窗口全程不动，拖动中不重排，取值不会跳。记录并还原 `left/bottom/z-index/opacity/pointer-events`，原本关闭的面板在预览结束时点浮标关回。停手 1.5 秒自动收起，关窗 / 刷新设置页也会强制收起。
  - 保存时机：值随手就存——滑轨 `input` 每 200ms 落一次盘（防拖到一半关窗丢值），`change`（松手 / 点圆点 / 数字框）立即落盘，不依赖"保存设置"按钮。
  - 滑轨交互（原版逻辑 + 两处必要修补）：轨道空白处按下即按坐标取值并拖动；按在刻度圆点上交给圆点自己的 `click` 取该点值；拖动只发 `input`，松手 / `pointercancel` 才补发一次 `change`（"这次取值定了"）。
  - **"点空白就回到最开头"的真因**：整行是 `<label>`，浏览器会把行内任意点击（文字、留白、右侧数字框上方）按坐标转发给里面的 `range`，坐标落在轨道外就夹成最左一格 = 最小值。修法是给每个滑轨行的 `<label>` 加一次性 `click` 守卫：除 `range` 自身外的点击一律 `preventDefault()`，取消 label 的转发；数字框的聚焦发生在 `pointerdown`，不受影响。slider 的取值只由 `pointerdown`（空白处）与圆点 `click`（指定点）决定。
  - 不在历史页时点"显示面板对照调整"会跳 `https://www.bilibili.com/history#bvh-panel-actions`，历史页初始化末尾检测该 hash 自动点浮标开面板。

### DB 主存模式下的置灰规则

`StorageRouter.isPrimaryMode()` 为真（归档年龄 = 0、已迁移）时，以下控件由 `SettingsOperations.sync` 统一停用：

| 控件 | 原因 |
|---|---|
| 归档年龄 / 归档周期 | 主存模式固定 0，不再从热层归档 |
| 自动归档（`data-cold-auto`） | 没有热层可归档 |
| 立即归档（`data-cold-archive`） | `archiveNow` 会直接报错 |
| 无结果自动查冷库（`data-cold-search-auto`） | 当前库就是冷库，记录已在 IndexedDB 里 |
| 导出范围的“只导出油猴存储”（`option[value="gm"]`） | 油猴里已无记录，等价于全量；选中时自动回退到“全部记录” |

冷库清单、导入 JSON 到冷库、删除空白冷库、导出、CSV、导入、清理、重置、归并、修复、迁移、清空**仍然可用**——`GM_*` 在文件顶部统一改写成 `StorageRouter` 调用，主存模式下走 DB。

### 主存模式的进入与退出（5.10.31 起）

两个方向都要在设置页内走完三步确认（`openTripleConfirm`），不用 `window.confirm`：浏览器连续弹窗会给出“阻止此页面创建更多对话框”，第二步会被静默吞掉，三重确认就失效了。

| 方向 | 入口 | 前置检查 | 实际动作 |
|---|---|---|---|
| 进入（`enablePrimaryMode`） | 归档年龄拖到 0 → 点“保存设置” | `previewPrimaryEnable()`（记录数、油猴条数、冷库个数、待落盘条数） | `_migrateToPrimary(true)`：写入 → 逐键回读比对 → 才置标志并删 GM 副本 |
| 退出（`disablePrimaryMode`） | 冷库组“退出主存模式（当前库转为归档）” | `preparePrimaryExit()`：须在主存模式、写队列为空、主库可读；GM 残留键分三类（`identical` 可清 / `keepOnly` 保留 / `conflict` 拒绝） | 不复制不合并：写回收设置 → 关主存标志 → 删主库指针 → 清 `identical` 副本 → 重建索引 |

退出时先写 `COLD_ARCHIVE_SETTINGS_KEY`（`ageDays` 取 `COLD_PRIMARY_PREV_KEY` 里迁移前记下的值，缺省 30；`targetId` 指向当前主库），最后才关标志，避免出现“模式已关但库未登记”的半态。进入时会在覆盖设置前先写 `COLD_PRIMARY_PREV_KEY`——没有它就无法知道该恢复成多少天。

退出后的语义：主库变成一份普通归档库，热层为空，历史面板需要“查冷库”；冷库记录不再按 `CONFIG.EXPIRE_DAY` 自动清理（`cleanExpireRecords` 只遍历 `GM_listValues()`），这些后果都写在第二步确认里。

危险视觉统一走两条规则，新增高风险入口照此办理：

| 位置 | 约定 |
|---|---|
| 三重确认面板 | 顶部 `.bvh-triple-banner` 红色横幅 + 标题 `⚠` 前缀 + 风险行 `.bvh-triple-warn`（红边红底，行首自动加 `⚠`）+ 步数 `<b>` 标红 + 最后一步按钮 `.is-danger` |
| 设置页按钮 | 会删除/合并/改写记录的按钮加 `class="bvh-danger"`（红边红字），文案另加 `⚠` 前缀；整组风险说明用 `.bvh-danger-note` 红底段落 |
| 原生 `confirm()` | 不可恢复的写成 `⚠ 高风险：…`，只是改写/合并的写成 `⚠ 注意：…`，与无前缀的普通确认区分开 |

当前标记为 `bvh-danger` 的按钮：`data-maint="reset-counts" / "merge-ep" / "migrate" / "clean-expire" / "delete-all"`、`data-cold-delete-empty`、`data-cold-exit-primary`。`clean-short`（只删快照）与 `repair-identity`（不改记录内容）保持普通样式。

### 危险操作一律先过三步面板（5.10.33 起）

上表里 7 个红色按钮全部接了 `openTripleConfirm`，不再只靠一次原生 `confirm`：

| 按钮 | 面板入口 | 面板里的数字来源 | 执行时怎么跳过内部确认 |
|---|---|---|---|
| 重置所有观看次数 | `DANGER_MAINT_PANELS['reset-counts']` | `GM_listValues()` 里的记录键数 | `resetAllWatchCounts({ confirmed: true })` |
| 归并单集到整季 | `DANGER_MAINT_PANELS['merge-ep']` | `RecordKey.isEpisodeKey` 的键数 | `mergeEpIntoSeason({ silent: true })`（原有能力） |
| 迁移到合集容器 | `DANGER_MAINT_PANELS['migrate']` | 记录键总数；缺备份时直接不弹面板 | `migrateToContainerStructure({ confirmed: true })` |
| 清理已备份过期记录 | `DANGER_MAINT_PANELS['clean-expire']` | `StorageApi._collectExpireCandidates()` | `cleanExpireRecords({ plan, confirmed: true, includeUnknownTime })` |
| 清空全部记录 | `DANGER_MAINT_PANELS['delete-all']` | 记录键数；主存模式下键为 0 则不弹面板 | `deleteAllRecords({ confirmed: true })` |
| 删除空白冷库 | 冷库组绑定内联 | 无预估数字（以实际 `count()` 为准） | `deleteEmptyDatabases()` 本身无确认 |
| 退出主存模式 | 冷库组绑定 | `preparePrimaryExit()` | `disablePrimaryMode()` |

两条关键约束：

- **面板必须在 `SettingsOperations.run` 之前打开**：`run` 会挂全屏忙碌遮罩并禁用所有控件，面板就点不动了。因此这些绑定改成 `async` click 处理器，先 `await openTripleConfirm(...)`，拿到结果后再进 `run`。
- **面板里显示的数字和执行用的是同一份数据**：`clean-expire` 把 `_collectExpireCandidates()` 的结果当 `plan` 传进 `cleanExpireRecords`，避免“面板写 12 条、实际删 15 条”。
- 互斥：进入面板前置 `overlay._bvhConfirming = true`，配合 `run` 的 `_bvhTask` 重入锁，双击或连点不会开出第二个面板。

`openTripleConfirm` 的第 3 步支持 `extra: [{ label, value }]`，渲染成一组红色附加按钮，返回 `value`（默认 `next` 返回 `true`、`cancel` 返回 `false`）。用于“同一操作有两种口径”的场景——目前只有清理过期记录用它区分“时间不明的记录要不要一起清”。

### 历史页面板不再放破坏性按钮（5.10.33 起）

历史页 `#bvh-hp-actions` 里的 `hp-clean`（清理已备份过期记录）与 `hp-clearall`（清空全部）已删除：面板随手就能打开，误触代价不可恢复。两个操作只在设置页的“维护工具”组保留，并且都要走三步面板。`updateCleanupButtonLabels()` 仍在（只同步可能存在的旧面板同名入口文案），`cleanExpireRecords` / `deleteAllRecords` 也仍保留原生确认路径，供油猴菜单与旧入口调用。


置灰同时给 `title` 写明原因，并在冷库组顶部显示一条 `bvh-primary-note` 说明，避免“看着能点其实不生效”。

### 长任务的忙碌状态

`SettingsOperations.run(overlay, name, action)` 是设置页所有耗时操作的唯一入口：

1. 首个动作同步写 `overlay._bvhTask = name`，第二个点击进来直接 `return`（重入锁）；
2. `sync` 打开 `.bvh-settings-busy` 遮罩（转圈 + `BUSY_TEXT[name]` 文案），并把全部 `button/input/select/textarea` 置 `disabled`，在 `finally` 之前不可能重复触发；
3. `finally` 清空任务名并再 `sync` 一次，遮罩收起、控件按 primary 规则重新算出状态。

新增任务名时必须在 `BUSY_TEXT` 里补一条中文说明，否则遮罩会显示兜底文案。
同步型任务（如热层 CSV 整理）要在动作开头 `await SettingsOperations.paintBusyFrame()`：
状态设置与任务结束在同一帧内完成时，浏览器根本来不及绘制，遮罩和按钮禁用都会一闪而过。
冷库扫描（`_bvhScanning`）只锁它自己的刷新按钮，不弹遮罩，避免每次开窗闪一下。

设置页之外：`StorageApi.exportAllRecords` 另有 `_exportingBackup` 重入锁，历史页连点也只生成一份文件。

---

## 命名与注释约定

- 模块头固定三行：`// 【模块 Mxx · 层：名称】` + 职责 + 边界（不该做什么）。
- CSS 片段头固定一行：`/* [族 X · 名称] 用途；由谁生成。 */`。
- 片段内按子块加 `/* ── 子块 ── */`，不再逐条注释。
- 类名统一 `.bvh-<组件>-<元素>-<状态>`；片段键用 `<组件><Aspect>` 英文驼峰。
- 存储层四个对象各带 `// ── 子模块 Sn · 名称 ──` 标记，便于在 2000 行模块里定位。

---

## 改动守则

1. **CSS 片段顺序就是层叠顺序**。不要移动规则、不要把同一条规则复制到两个片段；现有重复声明是有意的覆盖层，合并需要逐段视觉核对。
2. 新增界面元素：先在该组件对应片段末尾加规则，再回头更新片段头里的"由谁生成"。
3. 新增模块：banner 顺延编号插到合适位置即可，编号与执行顺序无关。
4. 只做注释 / 缩进这类零逻辑改动时，用下面的方式自证。
5. 新增用户可见行为时，照仓库惯例在头部 changelog 补一行并提版本号。

---

## 校验方法

```powershell
node --check src/bilibili-history/bilibili-history.user.js
node --test src/bilibili-history/tests/history-import.test.cjs `
  src/bilibili-history/tests/flat-collection-import.test.cjs `
  src/bilibili-history/tests/backup-gate.test.cjs
node tools/sync-readme-versions.mjs --check
git diff --ignore-all-space -U0 | Select-String '^-[^-]'     # 结构类改动应只剩注释行
```

最后一条用于确认"被删掉的只有注释"：忽略空白后，任何非注释的删除行都说明动了逻辑。

---

## 已知待办（本次未处理）

- 80 处重复选择器声明（占 298 个选择器的 27%），来源是"基础层 + 覆盖层"两遍写法，合并需逐段截图核对。
- `refreshSettingsWindow` 约 700 行单函数（含新增的导入导出、维护工具、日志三块闭包），可拆成 5–6 个命名函数。
- 普通下载档（`<a download>`）无法确认保存，只能靠用户在设置页点"我已确认文件已保存"。
  已提供 `GM_download` 档做真检测；若管理器不支持，仍会落到这一档。
- 启动自动修复 `repairAndCleanLocalRecords` 仍然在写回前不做备份，只在 GM 模式生效。
- 默认保存目录只做过静态校验与单元测试：`showDirectoryPicker({ id })` 是否被各浏览器接受、以及 `requestPermission` 在 `await` 之后是否仍处于点击手势窗口内，需要在真实浏览器里手测确认。
- 三步确认面板（`openTripleConfirm`，模块级函数）只做过静态校验：三步文案长度、遮罩层级（`z-index:60`）与第 3 步按钮的实际点击效果需要在真实浏览器中走一遍。
