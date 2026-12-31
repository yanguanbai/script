// ==UserScript==
// @name         Bilibili 视频观看历史记录 可回溯具体时间
// @namespace    Bilibili-video-History-Pro
// @version      5.16.5
// @description  本地记录 B 站观看历史；点击记录回到上次观看位置，支持冷库归档与检索。
// @author       Bart
// @match        https://www.bilibili.com/
// @match        https://www.bilibili.com/video/*
// @match        https://www.bilibili.com/bangumi/play/*
// @match        https://live.bilibili.com/*
// @match        https://t.bilibili.com/*
// @match        https://space.bilibili.com/*
// @match        https://search.bilibili.com/*
// @match        https://www.bilibili.com/history
// @match        https://www.bilibili.com/history/*
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_registerMenuCommand
// @grant        GM_download
// @grant        GM_addStyle
// @run-at       document-end
// @icon         https://www.bilibili.com/favicon.ico
// @license MIT
// @downloadURL  https://raw.githubusercontent.com/yanguanbai/script/main/src/bilibili-history/bilibili-history.user.js
// @updateURL    https://raw.githubusercontent.com/yanguanbai/script/main/src/bilibili-history/bilibili-history.user.js
// ==/UserScript==
// 5.16.5：批量补齐遇上 412 改为"退让后重试"，不再一次碰壁就丢整批。
//         - 用户实测：补到约 3000 条开始被 412 拒绝，而同一 IP 匿名请求两百多条
//           毫无问题 —— 说明配额按账号（带 cookie）的累计量算，不是按瞬时速率算，
//           一味提高并发到这一步就无效了。
//         - 分段休整：每补 COVER_BATCH_CHUNK 条主动歇 COVER_BATCH_REST 秒，
//           把请求摊薄，尽量不去撞那根线。
//         - 冷却重试：连续失败达到阈值时，先冷却 COVER_BATCH_COOL×2^(n-1) 秒
//           （默认 90/180/360），最多 COVER_BATCH_MAX_COOL 次。冷却期间能点停止；
//           冷却完把"被限流"的失败记忆清掉、并把这一批键放回队列重试 ——
//           只冷却不重排队等于空转，这是本版最容易漏掉的点。
//         - 冷却次数用尽后仍被拒才真正停止，返回 stopReason='throttled'，
//           面板据此提示"已补的都已写入，过一段时间再点再补一次"。
//         - 打开补全面板时会放掉上一轮被限流的失败记忆，让那些条目重新进候选；
//           确认没封面（gone）的继续记住，不反复请求。
// 5.16.4：批量补齐提速。
//         - 限速默认值从并发 2 / 间隔 350ms 一路调到并发 8 / 间隔 200ms。原来补
//           一万条要 35~50 分钟，几乎全耗在节流上。匿名实测（不带登录态）：
//           并发 4 / 6 / 8 / 12 / 16 / 24 全部 0 次 412，24 并发可到 80.9 条/秒，
//           失败条目都是业务码（62002 稿件不可见、62012 仅 UP 主可见、-404），不是风控。
//           默认不取极限值：浏览器里请求带登录态、每条还要写 IndexedDB，
//           写入很快会成为真正瓶颈，网络再快也会被它拖住。
//         - fillMany 的并发上限从 4 放宽到 24，控制台调高 COVER_BATCH_CONCURRENCY
//           不会被硬夹回 1。
//         - 补齐面板先给出预计耗时，过程中显示已用与剩余（按实际速度修正），
//           并说明当前并发与间隔，避免用户以为卡死。
//         - 冷库记录每条写入仍要走完整事务（读、写、回读校验、发布），这部分没动；
//           量大时总耗时仍会明显长于纯网络部分，已写进 README 与面板说明。
// 5.16.2：补齐封面支持冷库归档记录。
//         - 补齐面板的候选原来只取热层索引 itemsByKey，归档后热层副本已释放的记录
//           根本不在索引里，于是"冷库的封面补不上"。现在同时扫描全部可用冷库，
//           把缺封面的条目一起列出，冷库来源的条目带标记。
//         - 新增 ColdArchiveStore.scanRecords：逐行边读边筛，不在内存里攒整库副本；
//           每库有行数上限与超时，扫不完只提示不中断，避免一个大库卡住整个功能。
//         - 写入本来就走两条路（热层 writeCover、冷库 writeCoverToCold），本次只补候选来源。
// 5.16.1：列表条目改为紧凑三行布局，详细信息改为悬停展开。
//         - 条目主行只留「标题（两行封顶、超出省略）+ 观看次数 · 作者」，编号、进度、
//           类型、标签、快照与操作入口收进悬停浮层；标题行数固定，条目高度不再随标题
//           长短变化，列表整体高度稳定，滚动位置恢复不会来回跳。
//         - 悬停停留 500ms 才展开详情浮层，滑过列表不触发；浮层贴条目右侧，放不下翻到左侧，
//           内部提供续播打开 / 从头播放，复杂的次数调整与删除仍走右键菜单。
//         - 封面缩略图从绝对定位改为条目内的固定 54px 高（16:9），横向空间不足时只截断标题，
//           面板拉宽即可显示更多标题文字。
// 5.16.0：观看记录与历史列表支持封面缩略图。
//         - 封面以链接形式存储：record.pic、容器 pic 与分集 pic 统一规范为 https 的 hdslb 地址
//           加固定缩略后缀；无值时字段不落盘，读写链路对旧数据保持原样。
//         - 设置新增「视频封面」分组，含记录封面、显示封面两个独立开关与补齐封面入口；
//           采集覆盖视频播放页、番剧页、直播页与官方历史卡片，渲染覆盖列表条目、分组标题与分集行。
//         - 缩略图绝对定位、比例固定 16:9、高度随条目自适应，不参与纵向布局，
//           列表重渲染与滚动位置恢复不会因封面产生高度漂移。
//         - 新增 25-cover-service.js：按记录键映射 view / season / Room 三个接口，并发 2、
//           间隔 350ms、连续失败达到阈值中止；失败键在本次会话内短路，不再重复请求。
//         - 补齐封面面板按条勾选，写入成功的条目不再列出。
//         - 观看报告在「最常看的视频」与「追过的番剧与电视剧」两处渲染缩略图。// 5.15.9：源码按功能拆成 modules/，构建生成产物，脚本行为不变。
//         - 原 15688 行单文件切成模块（modules/00-head.js … 26-main.js），
//           仍按原顺序拼进同一个 IIFE，作用域与拆分前完全一致；
//           拆分后产出的脚本与 5.15.8 原文逐字节相同。
//         - 新增 tools/build-userjs.mjs：拼接模块生成 .user.js，--check 校验产物是否过期。
//           安装地址与 @downloadURL 不变，仍然是这个单文件。
//         - 模块不能单独 node --check（首尾两块是 IIFE 的开头和收尾），也不能调整拼接顺序。
// 5.15.8：续播的两处补强。
//         - 挑秒数改成"从新到旧找第一条有精确秒数的快照"：官方历史同步来的快照只有百分比
//           （pos 为 null），原来只要它是最新一条就直接放弃续播，前面明明有秒数也用不上。
//           已看完、进度达标、刚开头三种情况仍然不往前找，免得把用户拉回奇怪的位置；
//           往前找的范围限定 RESUME_LOOKBACK_MS（30 天）。
//         - 新增 RecordKey.describeResume 返回原因（ok / completed / progress-done /
//           position-unknown / too-early / lookback-expired）。开发者模式下列表渲染时
//           会把这些原因打到控制台，排查"点了没跳"不必再猜。
// 5.15.7：整季卡片不再带续播秒数。
//         - 季记录（ss）的快照 pos 属于某一具体集，拼成 /bangumi/play/ssN?t=秒 后，
//           B 站落地的集与这个秒数不是同一集，点进去会先跳到别的集再 seek，看着像乱跳。
//           buildUrl 对 ss 键不再追加 t；单集 ep、多 P 视频、普通视频不受影响。
//         - @description 同步为当前实际功能（点击续播、冷库归档与检索）。
// 5.15.5：修“长时间闲置后第一次进页面仍是默认粉、要再刷新一次才对”。浏览器闲置后油猴扩展被挂起，
//         扩展刚唤醒时首次 GM_getValue 可能拿到空值，主题就先落在 CSS 默认粉。
//         - 新增页面级配色镜像（localStorage，key=bvh_color_theme_mirror_v1，只存配色）：首屏同步读镜像上色，
//           不依赖扩展；油猴读到有效值时以油猴为准并回写镜像。
//         - 启动后按 0.5s/1.5s/4s/8s 递增间隔重试套色，只在“油猴仍为空”时继续，读到有效值即停。
// 5.15.4：修掉两类“看着像故障、其实不是”的运行日志。
//         - 整季卡片本地没有对应季容器是按设计跳过（不新建空季），之前按失败写 E6002，
//           一轮能刷十几条、把只留 50 条的运行日志环挤满；改为只计入 skip.seasonNoContainer。
//         - 历史页非主存模式下写完热层会紧接着把冷库残留同键副本提升合并进热层，
//           核验却仍拿合并前的值做全等比较，只有这类记录会成批误报“落盘核验不一致”。
//           核验基准改为“本次写入内容必须都在盘上”：落盘值再与本次写入合并一次仍等于落盘值即判成功，
//           真正丢内容照旧报错。
// 5.15.3：修复启动偶发退回默认粉色的问题。主题根节点变量只在 loadSettings 时套一次，首读若没拿到
//         已存配色就会暂留默认粉，且之后没有环节再回刷；打开设置窗口也只把配色画到局部预览，不回写根节点。
//         现在打开设置前先按已存配色回刷根节点，mainInit 收尾后延迟 300ms 再兜底回刷一次。
// 5.15.2：同一 collectionKey 下多个容器的标题对齐（跨 BV 合集本来是一 BV 一个容器）。
//         - 新增 resolveSiblingCollectionTitle：容器标题等于“它唯一分集的视频名”时算视频名型；
//           同组里若存在标题不等于自身分集名的容器（说明是合集级名称），就用它统一视频名型容器。
//           候选冲突、组内没有视频名型、只有一个容器时都不猜，保持原值。
//         - 冷库通道 ColdArchiveStore.collectCollectionContainers：只读收集容器（每库一次，超时跳过）。
//           热层通道 StorageApi.collectHotCollectionContainers：只读收集热层容器。
//           两层容器合在一起按 collectionKey 分组后纠正，避免“同一合集一半在冷库一半在热层”永远凑不齐一组。
//         - 写入按 official 级（能改低等级标题，但不冒充页面确认过的 collection 级）；热层有键走热层，
//           否则按冷库键就地改。
//         - 两者只在历史页打开时各跑一次（延迟 1.8s，siblingTitleSyncDone 防重复）。
// 5.15.1：冷库纠错不再“只认热层没有的键”，并补上分集标题自检。
//         - 冷库通道去掉 GM_getValue 跳过：热层写入删掉的是同键冷库副本，旧版 #legacy 容器键不受影响，
//           现在候选键增加 `${bv}#legacy`，读不到就跳过，读得到就按真合集名改标题。
//         - 新增 repairCollectionPartTitles(container)：某些路径把合集名写进了分集 title，展开后
//           每集都显示同一个合集名。判定保守——同容器里必须存在“和合集名不一样”的正常分集才动手；
//           修复值优先该分集自己的 smallCollectionTitle，其次“第N集”，拿不到分集号就不改。
//         - 热层写入的锁内提交与冷库 applyCollectionTitleToArchived 都会跑这套自检。
// 5.15.0：合集标题纠错补上冷库。改前唯一的纠错入口（repairKnownPlaylistPartTitles）只枚举
//         GM_listValues()，归档进冷库、热层副本已释放的记录从此不在任何扫描视野里，错误标题永久留着。
//         现在新增 ColdArchiveStore.locateRecords(keys)（每库一次连接、批量点读，多库合并）与
//         applyCollectionTitleToArchived(key, incoming)：按精确记录键就地改标题，不搬回热层、不改观看事实。
//         播放页读到“确认过的真合集名”（collectionTitleVerified）时才触发，且只改当前视频这条与其 BV 容器；
//         冷库里已标记为 verified 但名字不同的，不自动推翻，留给人工判断。番剧 ss 容器同类问题下一版处理。
// 5.14.2：“只导出油猴存储”这份 JSON 改成真读热层——新增 StorageRouter.readHotRecordsForBackup，
//         只用 GM_listValues + 归一化取值，不再经过冷库合并。改前它只是按“该键是否还在油猴存储里”
//         筛键，内容仍是冷库与热层合并后的值，想要热层原样对照/排障拿不到；现在 JSON 与“导出热层 CSV”
//         口径一致。其余范围（全部/按类型/按日期）仍读合并后的全集；备份文件结构与导入侧不变。
// 5.14.1：合并也按等级选标题（pickContainerTitle）：高等级胜低等级，同级按 updatedAt 取更晚的那条，
//         都没有才沿用 target。改前 mergeContainers 是“谁先有谁赢”，冷库→热层、主存迁移、冷库导入
//         都会把真合集名换成低等级的分集名。归档的 preferIncomingTitle 也改成按容器等级比较。
//         重放旧写入（applyEntity）加等级判断，低等级 incoming 不再覆盖高等级 latest。
// 5.14.0：合集标题加来源锁。容器标题不再“有值就写”，统一走 applyContainerTitle + 来源等级：
//         video（分集名/视频名/官方历史标题，只能填空）< official（官方季名/系列名）< collection
//         （播放页合集框 title 属性、合集页扫描到的真合集名）。已有非空但没标记的老标题按 official 对待，
//         所以手机看新分集再同步时分集标题再也盖不掉合集名；合集改名（同级 collection）仍可纠正。
//         容器新增 titleSource 字段（normalize 白名单保留、mergeContainers 跟随所取标题的来源）。
// 5.13.0：归档不再立刻删热层副本。设置页冷库组新增“热层保留天数”（默认 45，不能小于归档年龄）。
//         归档时把记录写进冷库并登记台账 bvh_cold_hold_v1，热层留着；过保留期后按当时的热层内容
//         再归档一次、回读校验通过才删，宽限期里新增的观看因此不会丢。台账处理与归档周期解耦，
//         不开自动归档也会在打开 history 页时清到期项；每条按当初归档的库校验，库没了退回默认库。
// 5.12.0：设置页新增第九组“开发者模式”（红色风险标注 + 三步确认开启）。
//         开启后，历史页与冷库搜索结果里右键记录会多出“☠ 开发者：写回原始数据”：
//         把这条记录的本地 JSON 摊开，改完保存即整条覆盖（不合并、不做业务校验）；
//         写回前自动留最近 10 份原值，设置页提供“撤销最近一次写回”。热层、冷库都生效。
// 5.11.4：修番剧被写上无关 UP 主。播放页取作者的两个入口都会在番剧页乱抓：
//         ① applyCollectionInfo 用全局 a[href*="space.bilibili.com/"] .name，番剧页右栏推荐、
//            评论区头像全是这种链接，抓到谁就是谁，还会经整季容器固定下来；
//         ② extractAuthorFromVideoPage 在番剧页也可能命中推荐位面板。
//         现在番剧一律不取作者，普通视频只在明确的视频信息区取；整季容器上的 authorName
//         判定为坏值，写入时清空。另外把官方卡片越界的进度值（如 1893%）统一截到 0–100。
// 5.11.3：修“番剧/国创每次都显示仅元数据变化”。官方历史对番剧、国创常给 /bangumi/play/ssNNN 的
//         整季卡片（没有 ep 身份），旧逻辑把它当成第 1 集比对和写入，mediaSubtitle/mediaTags 永远对不上，
//         于是每轮同步都判“有变化”并白写一次盘，还会往整季容器里塞假分集。
//         现在整季卡片单独走整季聚合（legacyAggregate）：同一分钟内已记过就跳过，没记过才并进聚合，
//         绝不占用任何分集；分集记录也不再拿分集不会保存的媒体字段判变更。
// 5.11.2：历史页新增“本次同步明细”卡片——把这次同步的新增与更新逐条列出来，
//         更新还标出原因（新观看 / 同一次观看覆盖 / 仅元数据变化），默认收起、可展开、可复制、可关闭；
//         数据只写 sessionStorage，页面刷新即消失，不落油猴存储，也不参与任何记录判定。
// 5.11.1：失败也能查到“是哪几条、为什么”——同步官方历史的单条失败不再只是一个数字，
//         每条失败都带键和原因写进设置页“运行日志”（E6002，最多逐条记 12 条，其余写汇总），
//         历史页同步提示里直接列前 10 条明细；“跳过”拆成无变化 / 时间无法解析 / 写入未提交三类分别计数；
//         设置页的静默同步入口也会把失败明细显示出来，不再只写“以历史页提示为准”。
//         同批补齐同类漏洞：播放记录检查点写入失败（E6003，同键同因 60 秒去重）、
//         番剧分集无法确定所属整季或遇到旧多分集容器（E1102）、ep 归并 ss 失败（E1102）、
//         自动归档失败（E4002）都改为写入运行日志，不再只在控制台里一闪而过。
// 5.11.0：历史页面板底部按钮条高度可在设置页调（面板尺寸组，24–56 px，默认 34 px，随手即存）——
//         面板整体宽高仍直接拖边框，进设置的只有“外部拖不到、点不准”的内部尺寸；
//         调整时面板半透明浮在最上层、点击穿透，停手 1.5 秒自动收起；
//         同时修掉“点滑轨空白处就回到最开头”：整行是 <label>，会把行内点击按坐标转发给 range，
//         现在除 range 自身外一律取消转发，点空白停在点的位置、点圆点才取该点值。
// 5.10.34：历史页面板底部按钮（同步官方历史、设置、导出 JSON、导出 CSV、导入 JSON）加大高度与内边距，
//          从原来贴边的 6px 内边距改成最小 34px 高，避免太扁、误点。
// 5.10.33：设置页其余危险操作补齐三步确认面板（重置次数、归并单集、迁移容器、清理过期、清空全部、删空白冷库），
//          面板里现算真实条数、写清后果，清理过期可在最后一步选择“连时间不明的记录一起清”；
//          历史页面板移除“清理已备份过期记录”与“清空全部”两个按钮，避免随手误触，这两个操作只在设置页保留。
// 5.10.32：危险操作统一加红色警示——三重确认面板顶部红色横幅、标题与风险行带 ⚠、步骤数标红、最终按钮红色；
//          设置页“清空/重置/迁移/清理/退出主存/删空白库”改为红色按钮，各处原生确认框补 ⚠ 高风险前缀。
// 5.10.31：新增“退出主存模式”——当前主库整份转为归档库、油猴热层从零开始记录，不复制也不合并任何记录；
//          进入与退出 DB 主存模式都改为设置页内三步确认，逐步写清会发生什么、之后怎么用、哪些入口会失效。
// 5.10.30：备份可记住一个默认保存目录——选一次后每次导出直接写进该目录、不再弹保存对话框；
//          写入仍以 createWritable().close() 完成为唯一成功判据，写完即自动登记；目录权限被收回时退回系统对话框。
// 5.10.29：DB 主存模式下“导出热层 CSV”与“导出全部 CSV”内容相同，热层入口置灰并指向全部 CSV。
// 5.10.28：让忙碌遮罩真的可见——同步型任务先让出一帧再干活，遮罩加深一层暗色，按钮禁用状态不再一闪而过。
// 5.10.27：备份“待确认”三个按钮改名并写清各自含义；环境无保存对话框时“另存”置灰且不再重复下载。
// 5.10.26：设置页长任务加全程遮罩（转圈 + 说明当前在做什么），期间锁定全部控件防重复点击；导出备份加重入锁。
// 5.10.25：CSV 导出一分为二——热层 CSV 与全部 CSV（热层 + 全部冷库合并后展开），共用同一套列与格式。
// 5.10.24：DB 主存模式（归档年龄=0）下把归档、自动查冷库、“只导出油猴存储”等失效控件统一置灰并写明原因；迁移成功后立即生效。
// 5.10.23：修复沙箱内调用系统保存对话框报 Illegal invocation（改用真实窗口调用，失败静默降级）；导出新增“只导出油猴存储”；设置页把界面配色移到最前、运行日志移到末尾。
// 5.10.22：保存备份新增 GM_download 档，以下载完成回调判定保存成功并自动登记；失败或超时退回普通下载并给错误码。
// 5.10.21：导出拆成"构建/保存/确认"三段，只有确认文件确实保存后才登记可清理；新增按范围导出、错误码与运行日志；设置页按功能重排为七组并补齐全部功能入口。
// 5.10.20：官方多P接口视频名仅补空合集名；扫描迁移保留扁平记录合集名，锁内保护最新名称；页面缺名不清空已有合集名。
// 5.10.19：扁平记录并入合集时不再用当前视频标题回退覆盖合集名；合集名仅接受明确识别的合集标题。
// 5.10.18：修正内部键大小写识别；仅清理历史派生索引中的误入设置项，保留 GM 尺寸设置和观看记录。
// 5.10.17：恢复路由轮询兜底与切换保护；检查点待落盘期间按会话去重并允许失败后重试。
// 5.10.16：冷库回热/归档保留更新热层标题；合集标题修复在记录锁内更新最新值并核验后清理未变化来源。
// 5.10.15：恢复合集扫描整理的原有观看次数、状态和分集创建规则；保留精确身份匹配与提交核验。
// 5.10.14：补齐普通记录卡片左键跳转；热层与冷库共用原有链接生成方式，保留右键菜单。
// 5.10.13：统一 SPA 路由订阅和记录器启停；回收媒体事件、观察器及计时器；设置职责拆分、CSS 按原顺序分段复用。
// 5.10.12：同源维护锁与记录锁协调写入；导入事务内合并、归档/回热保护源副本；落盘核验后通知，冷库编辑/删除失效备份标记并报告部分失败。
// 5.10.11：普通副本合并逐字段保留有效元信息；统一动态 HTML 文本转义，保持原始记录与备份格式。
// 5.10.10：主存模式仅由迁移成功标志启用；立即归档不修改设置草稿；设置事件一次绑定、任务防重入及主存控件完整禁用。
// 5.10.9：设置页可移除已确认不存在的旧冷库登记；只删除油猴目录项，不删除仍存在的数据库或其中记录。
// 5.10.8：设置页自动扫描并展示 IndexedDB 冷库信息；识别到缺失元信息的可用库时登记并复用，结构异常库显示不可用状态。
// 5.10.7：新增“无结果自动查冷库”开关，默认关闭；本地数据较少可开启。有搜索词且热层零命中时自动深搜，空查询或热层命中不扫描；保留底部手动深搜卡片。
// 5.10.6：归档目标存在同键旧记录时在事务内合并后核验，防止保留热层记录并反复报错。
// 5.10.5：自动清理已丢失的空库目录项；失联非空库不再阻断归档和深搜，但完整备份仍会报错。
// 5.10.4：合并多冷库同键副本后再深度搜索；清理空库后同步默认库状态。
// 5.10.3：冷库改为自动发现和复用，移除手动建库/选库/单库导出/自动深搜；冷库导入同键记录改为安全合并。
// 5.10.2：主存模式只认指定主库；启动、搜索和完整备份忽略遗留库副本；故障写入/删除进入队列并在恢复后核验。
// 5.10.1：自动选库及空库清理；修复归档误删冷库副本和完整导出入口；补齐主存模式设置与兼容备份。
// 5.10.0：新增 IndexedDB 冷库分级存储、多库管理、按需深度搜索、冷库 JSON 导入导出及定期归档设置。
// 5.9.5：普通视频导入同键冲突时合并快照和观看事实，按较新时间保留最近进度，避免旧备份回滚本地记录。
// 5.9.4：最近快照来源比例只保证 player 最低展示名额，剩余名额从两边候选按时间补齐；0% 时也按时间混排；设置项说明补充建议值。
// 5.9.3：番剧过期清理按已备份的 ep 分集逐条判断；ss 季导入按季身份合并，旧扁平累计保留为 legacyAggregate；独立 ep 按 seasonId/本地精确身份归季，无法确认时跳过；禁止按标题把不同 ss 季合并。
// 5.9.2：修复合集子项右键调整次数读取/写入错误的顶层 BV 键；改为按真实容器与分集身份定位，并保留手动设置的 0 次。
// 5.9.1：修复日志 TAG 作用域、历史子路径匹配、番剧分集删除的旧字段兼容及合集导入按 p 错误合并；番剧分集合并改按 ep 身份，普通视频合集继续按 p 合并。
// 5.9.0：修复番剧分集右键操作无法修改或删除记录的问题；右键菜单、观看次数写入和删除前置检查均按 ep 精确定位 ss 容器中的对应分集。
// 5.8.25：合并连续颜色事件以降低预览刷新负载；恢复默认按钮移入高级颜色选择并按当前主题单独显示。
// 5.8.26：历史搜索卡片观看次数文字接入自定义颜色；设置窗口关闭按钮悬停样式跟随当前主题。
// 5.8.24：颜色选择过程中不再重设原生颜色控件，只更新样例里实际变化的主题变量，避免选择器卡色。
// 5.8.23：每个预设的恢复默认按钮放在各自主题卡下方，只显示当前选中主题的按钮。
// 5.8.22：粉、蓝、黑金预设分别记忆配色；改色只更新样例，保存后才应用全局主题。
// 5.8.21：调整大小预览框和设置图标/分组标记的光晕改为主题色；预览与恢复预设不写入存储。
// 5.8.20：配色仅在点击保存后记忆；左下角提供粉、蓝、黑金三个整套默认恢复按钮。
// 5.8.19：配色项改动即时记忆并提供单项默认恢复；搜索框边框独立调色；拖拽和调整大小提示跟随主题色。
// 5.8.18：历史记录搜索框边框颜色加入独立自定义项；检查设置窗口强调色均使用主题色。
// 5.8.17：恢复悬浮窗操作按钮横向布局；观看次数绿色加入自定义配色，三套预设默认保持绿色。
// 5.8.16：历史页操作按钮改为自适应网格；视频页和历史页入口悬浮窗改用主题文字色，不再残留固定粉色。
// 5.8.15：黑金操作按钮改为暖炭黑底和低饱和暗金边框，避免冷灰边框破坏黑金配色。
// 5.8.14：三套预设标题栏文字改为用户选定色；黑金历史悬浮窗去掉深色外框。
// 5.8.13：历史列表重绘遮罩跟随主题面板色；悬浮窗按钮焦点边框跟随主色，清除蓝色主题下的白色洗淡和粉色残边。
// 5.8.12：黑金标题文字改为暖棕色，避免纯黑压在金色渐变上；标题、“!”和关闭符号仍共用可调文字色。
// 5.8.11：标题栏文字、“!”和关闭符号共用可调文字色；黑金改用香槟金，滑轨刻度点使用柔和边框。
// 5.8.10：设置文字与历史记录文字分开配色；“!”跟随设置文字；标题渐变与滑轨刻度点独立调色。
// 5.8.8：新增独立的标题栏渐变起止色选择，预设、实时预览和面板标题栏共用同一组颜色。
// 5.8.7：收敛黑金主题边框、替换白色滚动条，压低操作按钮高度并调整为自适应网格。
// 5.8.6：预设主题改为始终读取当前内置配色，迁移旧缓存；滑轨活动态残粉改为主题色。
// 5.8.5：修复 accent2 未映射到 CSS 变量名导致辅色回退成默认粉；滑轨活动态残留粉色光晕改为主题色。
// 5.8.4：黑金主题改用香槟金与中性灰细边框，移除暗色面板和合集卡片的白色内描边。
// 5.8.3：暗色主题改为黑金，并补齐悬浮窗、菜单及设置控件中的主题强调色覆盖。
// 5.8.2：新增粉/蓝/暗主题和高级配色预览，可自定义面板、卡片、文字、边框及进度渐变。
// 5.8.1：官方历史页首次读取前 N 条后固定 official 候选；player 候选继续实时更新。
// 5.8.0：历史悬浮窗从每来源 N 条、合计 2N 的候选池选取最近快照。
// 5.7.27：从新版历史卡片外层读取标题、作者和时间，修复时间为空导致同步跳过。
// 5.7.25：适配新版官方历史卡片；弹窗关闭后延迟 200ms 解锁背景滚轮。
// 5.7.24：统一搜索帮助与实际匹配规则；界面字号应用到历史列表/说明卡；合并高频 DOM 观察处理。
// 5.7.23：修正合成层拖动结束时的最终坐标提交，并完善播放页外部点击保护。
 // 5.7.17：重做设置窗口滑块为 Astra 风格的粗条渐变液体滑轨，取消圆形按钮；设置窗口改为与脚本其他浮层一致的浅色磨砂玻璃风格。
// 5.7.16：设置窗口改为液体质感滑块，支持滑块/数值双向精细调节；连续观看时间差限制为 1–180 分钟；播放页移除设置及导入/导出/清理入口，数据管理操作仅保留在历史记录页。
// 5.7.14：统一播放页与官方历史的观看去重；新增时间/进度差值判定模式和脚本内设置窗口，普通参数不再分散在油猴菜单。
// 5.7.8：基于5.7.3修复播放页悬浮窗初始化被分集历史读取异常阻断的问题；不改电视剧/番剧存储结构。
// 5.7.9：系列元数据必须命中当前季；移除错误兜底系列，防止无关季被归入番剧系列；安全拆分未获当前系列确认的旧季归属。
// 5.7.10：修复 ep 路由切换时沿用旧 active 集节点/前缀相似链接导致分集身份串写；播放页改为精确只读 ep 记录，禁止 UI 读取按 p 回填；timeupdate 只采样播放位置、不反复重读 DOM；番剧无明确季名时不补造季名。
// 5.7.11：只对电视剧恢复季分组兜底；优先使用明确季名与系列 season 列表顺序，普通番剧仍不自动显示“第1季”。
// 5.7.13：修复番剧 ep 季 ID 无法从当前 DOM/SSR 精确解析时播放页/官方历史同步写入被跳过的问题；按 ep_id 请求官方季信息作为精确兜底，并且只有真正写入存储后才计为成功。
// 5.7.12：修复索引展开时把电视剧“第N季”兜底标题也过滤掉的问题；仅番剧隐藏自动生成的季名，电视剧保留 UI 分季标题。
// 5.7.3：电视剧/番剧按明确的 series.series_id 跨季归组；季度名称保存在分集的小合集字段，旧 ss 容器兼容升级，不新增空字段。
(function (nativeGMGetValue, nativeGMSetValue, nativeGMDeleteValue, nativeGMListValues) {
    'use strict';

    const GMNative = {
        getValue: nativeGMGetValue,
        setValue: nativeGMSetValue,
        deleteValue: nativeGMDeleteValue,
        listValues: nativeGMListValues
    };
    const GM_getValue = (key, fallback) => StorageRouter.getValue(key, fallback);
    const GM_setValue = (key, value, options) => StorageRouter.setValue(key, value, options);
    const GM_deleteValue = key => StorageRouter.deleteValue(key);
    const GM_listValues = () => StorageRouter.listValues();

    const TAG = '[BVH]';

    // 功能总览（以下注释描述现有职责，不代表新增或改变功能）：
    // 1. 记录采集：普通视频/番剧播放页、直播页分别采集；官方历史同步作为另一数据来源。
    // 2. 记录身份：RecordKey 统一解析 BV、分P、合集、ss/ep 与 live 身份，减少读写入口不一致。
    // 3. 原始存储：RecordStore 负责原始记录的增删改、容器/分集归并和跨标签页变更通知。
    // 4. 派生索引：HistoryViewIndex 服务排序、搜索与最近快照首屏；缓存可重建，不替代原始记录。
    // 5. 兼容维护：LegacyMigration、RecordNormalizer、StorageApi 处理旧格式、导入导出、修复与清理。
    // 6. 查询展示：SearchQuery 解析筛选条件，HistoryListRenderer 统一渲染分组/分集/快照列表。
    // 7. 页面 UI：CardDom 识别卡片；PlaybackUI 显示播放页悬浮窗；HistoryPageUI 显示历史记录面板。
    // 8. 交互与设置：拖动/停靠模块处理悬浮窗位置；脚本内设置窗口统一保存用户可调参数。
    //
    // ============================================================================
    // 本地观看记录统一为"容器"结构：
    //   - 同 BV 多P：容器 key = BV 号（无 ?p），分集在 parts[] 里按 p 区分；
    //   - 跨 BV 合集：容器 key = 合集标题（规范化），parts[] 存各分集；
    //   - 单个视频（无合集）：仍按 BV 单独一条，不进容器；
    //   - 番剧/电视剧仅以 ss 作为整季容器，ep 只作为 parts[] 中的分集身份，禁止创建 ep-key 的合集容器；
    //   - 普通合集分集保留完整 BV 身份，同 BV 多P 使用 BV?p=N；直播 live 保持现状。
    // 旧版本扁平分P记录（BV?p=N）由"迁移"入口一次性归并进容器。
    // HistoryViewIndex 提供排序与搜索；最近快照使用独立小缓存优先显示。
    // ============================================================================

    // ============================================================================
    // 代码地图（按功能层编号；Ctrl+F 搜「模块 M」可直接跳到任意一段）
    //   M01–M03    常量层   内部键名 / 运行参数 / CSV 字段
    //   M04–M05    工具层   时间换算 / 存储用量统计
    //   M06, M08–M09 身份层 记录键识别 / 旧格式兼容 / 数据规范化
    //   M10–M11, M14 存储层 容器合并 / 容器查找 / 原始记录读写
    //   M12–M13    索引层   视图索引 / 已开列表刷新
    //   M15, M32–M36 运维层 清理导入导出 / 设置读取 / 启动修复
    //   M16, M18   渲染层   展示状态 / 列表 HTML
    //   M17        查询层   搜索语法与条件匹配
    //   M19–M22, M31 采集层 播放页 / 直播 / 官方历史 / 卡片标记
    //   M23–M25    交互层   拖动 / 尺寸记忆 / 停靠吸附
    //   M26        样式层   全部内嵌 CSS（14 个片段，按族 A–I 分块注释）
    //   M27–M30, M34 界面层 播放浮窗 / 历史面板 / 设置窗口
    //   M37        入口层   mainInit
    // 样式族：A 玻璃面板 / B 数值滑轨 / C 开关 / D 列表 / E 卡片角标 /
    //        F 菜单与对话框 / G 主题变量 / H 状态修饰 / I 字号
    // ============================================================================

    // 【模块 M01 · 常量层：记录变更通知与索引标识】
    // 页面内的列表、播放悬浮窗和存储层需要共享同一份记录状态。这里定义内部变更事件、
    // 跨脚本管理器标签页广播用的信号键，以及各类索引、设置和缓存的持久化键名。
    // 这些键名属于存储协议的一部分；修改它们会影响旧数据读取或跨页面同步，因此这里只作说明，不改键值。
    const RECORD_CHANGE_EVENT = 'bvh-record-storage-changed';
    const RECORD_CHANGE_SIGNAL_KEY = 'bvh_internal_record_change_signal_v1';

    const HISTORY_VIEW_INDEX_KEY = 'bvh_history_view_index_v1';
    // 一次性本地数据修复标记：清除旧版本遗留的空观看记录，避免每次启动重复迁移。
    const LOCAL_DATA_REPAIR_VERSION_KEY = 'bvh_local_data_repair_version_v1';
    // 独立保存少量最近快照，避免首次打开面板时为了显示顶部 N 条而先读取整个大索引。
    const RECENT_SNAPSHOT_CACHE_KEY = 'bvh_recent_snapshot_cache_v1';
    // 最近快照按来源配额选取：同一观看的跨来源快照按时间窗口去重，再按全局观看时间排序展示。
    // 取数分两轮：面板 N 个名额里 player 至少占 ceil(N * quota)；source 缺失或非法的快照按 official 处理。
    const HISTORY_VIEW_INDEX_VERSION = 14;

    const EXPIRE_SETTINGS_KEY = 'bvh_expire_settings_v1';
    const EXPORTED_RECORDS_KEY = 'bvh_exported_record_keys_v1';
    const SHORT_WATCH_SETTINGS_KEY = 'bvh_short_watch_settings_v1';
    const HISTORY_SYNC_SETTINGS_KEY = 'bvh_history_sync_settings_v1';
    const RECENT_SNAPSHOT_SETTINGS_KEY = 'bvh_recent_snapshot_settings_v1';
    const RECENT_SNAPSHOT_QUOTA_SETTINGS_KEY = 'bvh_recent_snapshot_quota_settings_v1';
    const CONTINUOUS_GAP_SETTINGS_KEY = 'bvh_continuous_gap_settings_v1';
    const CONTINUOUS_PROGRESS_SETTINGS_KEY = 'bvh_continuous_progress_settings_v1';
    const CONTINUOUS_MODE_SETTINGS_KEY = 'bvh_continuous_mode_settings_v1';
    const UI_FONT_SIZE_SETTINGS_KEY = 'bvh_ui_font_size_settings_v1';
    const COLOR_THEME_SETTINGS_KEY = 'bvh_color_theme_settings_v1';
    // 主题配色的页面级镜像：油猴存储长时间闲置后扩展刚被唤醒时，首读可能拿到空值，
    // 主题就会先落在 CSS 里的默认粉。镜像用同步的 localStorage，不依赖扩展，保证首屏就是上次选的色。
    const COLOR_THEME_MIRROR_KEY = 'bvh_color_theme_mirror_v1';
    const COLD_DIRECTORY_KEY = 'bvh_cold_database_directory_v1';
    const COLD_ARCHIVE_SETTINGS_KEY = 'bvh_cold_archive_settings_v1';
    const COLD_ARCHIVE_RUN_KEY = 'bvh_cold_archive_last_run_v1';
    // 已归档但还没到“热层延迟删除”期限的记录：{ [key]: { at, coldId } }。到期后重新归档一次再删热层。
    const COLD_HOLD_KEY = 'bvh_cold_hold_v1';
    const COLD_PRIMARY_MODE_KEY = 'bvh_cold_primary_mode_v1';
    const COLD_PRIMARY_DB_KEY = 'bvh_cold_primary_database_v1';
    // 启用主存前记下原来的归档年龄 / 归档目标，供“退出主存模式”原样恢复。
    const COLD_PRIMARY_PREV_KEY = 'bvh_cold_primary_prev_v1';
    const COLD_WRITE_QUEUE_KEY = 'bvh_cold_cross_origin_write_queue_v1';
    // 最近一次"已确认保存"的备份信息（时间/文件名/条数/保存方式）；只用于界面呈现，不参与记录判定。
    const BACKUP_CONFIRM_KEY = 'bvh_backup_confirm_v1';
    // 运行日志：面向用户的失败按错误码记录，只保留最近若干条。
    const ERROR_LOG_KEY = 'bvh_error_log_v1';
    // 最近一次同步的“更新明细”：只写 sessionStorage，不落油猴存储——页面刷新即消失，
    // 用来回答“这次同步到底更新了哪几条、为什么算更新”，不参与任何记录判定。
    const SYNC_UPDATES_TEMP_KEY = 'bvh_sync_updates_tmp_v1';
    const SYNC_UPDATES_TEMP_LIMIT = 50;
    // 开发者模式开关：默认关闭。打开后右键记录会出现“写回原始数据”，属于直接改库的能力。
    const DEV_MODE_KEY = 'bvh_dev_mode_v1';
    // 写回前的原值留档（最近 10 次），只用于“撤销最近一次写回”。不进备份包，也不计入容量统计。
    const DEV_EDIT_BACKUP_KEY = 'bvh_dev_edit_backup_v1';
    const DEV_EDIT_BACKUP_LIMIT = 10;
    // 封面开关：记录 / 显示 两个独立开关，默认都关。存的是封面链接，不是图片本体。
    const COVER_SETTINGS_KEY = 'bvh_cover_settings_v1';

    // 【模块 M02 · 常量层：统一运行参数】
    // 集中管理记录过期、最近快照数量与来源配额、存储容量、采集间隔、搜索防抖、
    // 官方历史同步页数、短观看过滤和连续观看合并阈值。脚本内设置窗口按对应配置项读写参数。
    // 配额、缓存上限和时间阈值之间存在配套关系，调整时应同时检查相关注释及使用位置。
    const CONFIG = {
        EXPIRE_DAY: 60,
        EXPIRE_MS: 60 * 24 * 3600 * 1000,
        MAX_RECORD_COUNT: 5,
        RECENT_SNAPSHOT_COUNT: 5,
        // 最近快照热池的池容量 = N，不是写死的值。N 就是 RECENT_SNAPSHOT_COUNT，
        // 也就是面板"最近N次快照"的设置值：每个来源桶各留最近 N 条，两桶合计 2N 条候选，
        // 面板只归并显示其中最新的 N 条。RECENT_SNAPSHOT_MAX = 50 是 N 的上限，不是池容量。
        // 池容量 = 2N，与全量记录条数无关，因此排序/合并耗时是常数级，不会随历史增长而卡顿。
        RECENT_SNAPSHOT_MAX: 50,
        // 最近快照来源配额：面板显示的 N 条里，player（播放页/直播页自动获取）
        // 至少占 ceil(N * RECENT_SNAPSHOT_PLAYER_QUOTA) 个名额；剩余名额从两来源未选候选中按时间补齐。
        //   0.5 = player 至少占一半；0 = 不设 player 保底，但仍按时间混排；1 = player 先占满展示名额。
        // 引入原因：纯时间归并下，一次官方历史翻页（一页可达 20 条、时间戳跨 2 小时）
        // 就能把 official 桶整桶刷成同一片时间窗，面板 N 个名额被单一来源占满，
        // "2N 候选"买到的只是候选数翻倍、不是覆盖面翻倍。
        RECENT_SNAPSHOT_PLAYER_QUOTA: 0,
        RECENT_SNAPSHOT_QUOTA_MIN: 0,
        RECENT_SNAPSHOT_QUOTA_MAX: 1,
        // 同一次观看的时间容差：官方历史只给到分钟精度（ts 落在整分钟），播放页是秒级，
        // 同一次观看跨桶最大可能相差 59 秒，故按 60 秒窗口判同一观看。
        RECENT_SNAPSHOT_DEDUP_WINDOW_MS: 60 * 1000,
        STORAGE_MAX_BYTE: 5 * 1024 * 1024,
        STORAGE_WARN_THRESHOLD: 4.5 * 1024 * 1024,
        RECORD_INTERVAL: 5000,
        SEARCH_DEBOUNCE: 300,
        SHORT_WATCH_EXPIRE_DAY: 7,
        SHORT_WATCH_MAX_POS_SEC: 5,
        // 点击记录打开视频时续播的最小秒数：低于这段当作"刚开头"，续播没有意义。
        RESUME_MIN_POS_SEC: 5,
        // 最近进度达到这个百分比就视为已看完，不再带 t 参数，否则点进去立刻结束。
        RESUME_SKIP_PROGRESS: 95,
        // 往旧快照找精确秒数的回溯窗口：最新那条只有百分比时，只认这段时间内的其它快照，
        // 避免翻出很久以前的进度把用户拉到奇怪的位置。
        RESUME_LOOKBACK_MS: 30 * 24 * 3600 * 1000,
        AUTO_SYNC_DEBOUNCE: 1200,
        HISTORY_SYNC_PAGES: 30,
        // 连续观看判定：官方历史卡片在该间隔内持续更新、且进度向前推进时，
        // 视为"挂着持续播放的同一次观看"，不累加次数（详见 _isContinuousView）
        CONTINUOUS_GAP_MIN: 30,
        CONTINUOUS_PROGRESS_DELTA: 10,
        UI_FONT_SIZE: 16,
        COLD_ARCHIVE_AGE_DAY: 30,
        COLD_ARCHIVE_INTERVAL_DAY: 7,
        COLD_ARCHIVE_TARGET_ID: '',
        COLD_ARCHIVE_ENABLED: false,
        COLD_HOT_RETAIN_DAY: 45,
        COLD_SEARCH_AUTO: false,
        COLD_PRIMARY_MODE: false,
        CONTINUOUS_DEDUP_MODE: 'both', // time：只看时间；progress：只看进度差；both：两项同时满足
        // ── 封面（5.16.0）──
        // 只存封面链接，不存图片本体：GM 是文本存储，一张图几百 KB，一万条会撑爆配额。
        // 代价是断网时列表没有图，退回原来的纯文字排版。两个开关默认关。
        COVER_RECORD: false,
        COVER_SHOW: false,
        // 缩略图尺寸后缀：B 站图片支持 @宽w_高h_裁剪 参数，加在 URL 末尾。
        // 用 webp + 1c（裁成 16:9）可以把单张压到几十 KB，列表里几十张图也不会拖慢滚动。
        COVER_THUMB_SUFFIX: '@320w_180h_1c.webp',
        // 只认这几个域名，避免把 data: / blob: / 第三方图床塞进存储。
        COVER_HOST_PATTERN: /^https?:\/\/(?:[a-z0-9-]+\.)*hdslb\.com\//i,
        COVER_MAX_URL_LENGTH: 400,
        // 批量补齐的节流参数。
        // 5.16.4 起默认并发 8、间隔 200ms。依据是 2026-12-31 的匿名实测（不带登录态）：
        // 并发 4 / 6 / 8 / 12 / 16 / 24 全部 0 次 412，24 并发能到 80.9 条/秒；
        // 失败的那几条都是业务码（62002 稿件不可见、62012 仅 UP 主可见、-404），不是风控。
        // 这里不取实测极限值：浏览器里请求带登录态、且每条还要写 IndexedDB，
        // 写入会很快成为真正的瓶颈，网络再快也会被写入拖住。
        COVER_BATCH_CONCURRENCY: 8,
        COVER_BATCH_INTERVAL: 200,
        // 连续失败到这个数就判定被限流，进入冷却而不是直接放弃整批。
        COVER_BATCH_MAX_FAIL: 5,
        // 分段休整：每补完这么多条主动歇 COVER_BATCH_REST 秒。
        // 用户实测补到约三千条开始被 412 拒绝，而同一 IP 匿名请求两百多条毫无问题，
        // 说明配额按账号（带 cookie）的累计量算，不是瞬时速率算 —— 一味提高并发到这里就没用了，
        // 得让整批在途中主动松手几次。
        COVER_BATCH_CHUNK: 1000,
        COVER_BATCH_REST: 90,
        // 撞墙后的冷却：第 n 次冷却 COVER_BATCH_COOL × 2^(n-1) 秒（默认 90、180、360），
        // 最多 COVER_BATCH_MAX_COOL 次；冷却期间可随时点停止，冷却完把被限流的条目放回队列重试。
        COVER_BATCH_COOL: 90,
        COVER_BATCH_MAX_COOL: 3,
    };

    const COLOR_THEMES = {
        pink: { label: 'B站粉', accent: '#fb7299', accent2: '#f6a0b9', watchCountText: '#27ae60', headerStart: '#f45f8b', headerEnd: '#ffb4ca', headerText: '#f5eff2', sliderDot: '#d65b80', panel: '#fffafd', card: '#ffffff', settingsText: '#624b54', recordText: '#39343a', muted: '#77717c', border: '#eadfe5', searchBorder: '#eadfe5', progressStart: '#fb7299', progressEnd: '#f7a4bd' },
        blue: { label: 'B站蓝', accent: '#00a1d6', accent2: '#66c7e5', watchCountText: '#27ae60', headerStart: '#087fa9', headerEnd: '#56c4e4', headerText: '#cedfe4', sliderDot: '#007da5', panel: '#f5fbff', card: '#ffffff', settingsText: '#36535f', recordText: '#263642', muted: '#657984', border: '#d7e8ef', searchBorder: '#d7e8ef', progressStart: '#00a1d6', progressEnd: '#8dd8ee' },
        dark: { label: '黑金', accent: '#c6a04b', accent2: '#e6ce8c', watchCountText: '#27ae60', headerStart: '#a47a2d', headerEnd: '#e3c774', headerText: '#e6d8b3', sliderDot: '#e6ce8c', panel: '#151618', card: '#202124', settingsText: '#e6d8b3', recordText: '#f1efe9', muted: '#a6a49d', border: '#51452f', searchBorder: '#51452f', progressStart: '#9a7226', progressEnd: '#e6ce8c' }
    };
    const THEME_COLOR_KEYS = ['accent', 'accent2', 'watchCountText', 'headerStart', 'headerEnd', 'headerText', 'sliderDot', 'panel', 'card', 'settingsText', 'recordText', 'muted', 'border', 'searchBorder', 'progressStart', 'progressEnd'];
    const THEME_PRESETS = ['pink', 'blue', 'dark'];
    const isThemeHex = value => /^#[0-9a-f]{6}$/i.test(value || '');
    const cloneColorTheme = value => Object.fromEntries(THEME_COLOR_KEYS.map(key => {
        const fallback = key === 'headerStart' ? (isThemeHex(value?.accent) ? value.accent : COLOR_THEMES.pink.headerStart)
            : key === 'headerEnd' ? (isThemeHex(value?.accent2) ? value.accent2 : COLOR_THEMES.pink.headerEnd)
            : key === 'watchCountText' ? '#27ae60'
                : key === 'searchBorder' ? (isThemeHex(value?.border) ? value.border : COLOR_THEMES.pink.border)
                : key === 'headerText' ? (isThemeHex(value?.settingsText) ? value.settingsText : COLOR_THEMES.pink.headerText)
                : key === 'sliderDot' ? (isThemeHex(value?.accent) ? value.accent : COLOR_THEMES.pink.sliderDot)
                : key === 'settingsText' || key === 'recordText' ? (isThemeHex(value?.text) ? value.text : COLOR_THEMES.pink[key])
                : COLOR_THEMES.pink[key];
        return [key, isThemeHex(value?.[key]) ? value[key] : fallback];
    }));
    function applyColorTheme(theme) {
        const values = cloneColorTheme(theme);
        const root = document.documentElement;
        Object.entries(values).forEach(([key, value]) => {
            const cssKey = key === 'accent2' ? 'accent-2' : key.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
            root.style.setProperty(`--bvh-theme-${cssKey}`, value);
        });
        root.style.setProperty('--bvh-theme-text', values.settingsText);
        const darkText = theme?.mode === 'dark' ? '#17191e' : values.settingsText;
        const accentText = themeContrastRatio(values.accent, darkText) >= themeContrastRatio(values.accent, '#ffffff') ? darkText : '#ffffff';
        root.style.setProperty('--bvh-theme-accent-text', accentText);
        root.style.setProperty('--bvh-theme-header-text', values.headerText);
        root.dataset.bvhTheme = theme?.mode === 'dark' || theme?.preset === 'dark' ? 'dark' : 'light';
        return values;
    }
    function applyColorThemePreview(theme, preview) {
        if (!preview) return cloneColorTheme(theme);
        const values = cloneColorTheme(theme);
        Object.entries(values).forEach(([key, value]) => {
            const cssKey = key === 'accent2' ? 'accent-2' : key.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
            const property = `--bvh-theme-${cssKey}`;
            if (preview.style.getPropertyValue(property) !== value) preview.style.setProperty(property, value);
        });
        if (preview.style.getPropertyValue('--bvh-theme-text') !== values.settingsText) preview.style.setProperty('--bvh-theme-text', values.settingsText);
        const darkText = theme?.mode === 'dark' || theme?.preset === 'dark' ? '#17191e' : values.settingsText;
        const accentText = themeContrastRatio(values.accent, darkText) >= themeContrastRatio(values.accent, '#ffffff') ? darkText : '#ffffff';
        if (preview.style.getPropertyValue('--bvh-theme-accent-text') !== accentText) preview.style.setProperty('--bvh-theme-accent-text', accentText);
        return values;
    }
    // 主题配色镜像：从 localStorage 同步读取，避开“油猴扩展刚唤醒、首读为空”的窗口期。
    function readColorThemeMirror() {
        try {
            const raw = window.localStorage.getItem(COLOR_THEME_MIRROR_KEY);
            return raw ? JSON.parse(raw) : null;
        } catch (_) { return null; }
    }
    function writeColorThemeMirror(state) {
        try {
            window.localStorage.setItem(COLOR_THEME_MIRROR_KEY, JSON.stringify(state));
        } catch (_) { /* 隐私模式或配额受限时忽略：镜像只是兜底，丢了还有油猴存储 */ }
    }
    // v3 结构（含 activePreset 与 themes）才算有效；空值或旧结构都视为“没读到”。
    function pickThemeSettings(primary, mirror) {
        const valid = value => value && typeof value === 'object' && !Array.isArray(value) && value.version === 3 ? value : null;
        return valid(primary) || valid(mirror);
    }

    function readColorThemeState() {
        // 5.15.5：油猴存储读到的有效设置优先；读不到（长时间闲置后扩展未就绪）就退回页面镜像。
        // 镜像只存配色，不含任何观看数据；localStorage 不可用（隐私模式等）时静默跳过。
        const primary = GM_getValue(COLOR_THEME_SETTINGS_KEY, null);
        const saved = pickThemeSettings(primary, readColorThemeMirror());
        if (saved && saved === primary) writeColorThemeMirror(saved);
        const themes = Object.fromEntries(THEME_PRESETS.map(preset => {
            const stored = saved?.version === 3 ? saved.themes?.[preset] : null;
            const colors = cloneColorTheme(stored ? { ...COLOR_THEMES[preset], ...stored } : COLOR_THEMES[preset]);
            return [preset, { ...COLOR_THEMES[preset], ...colors, preset, basePreset: preset, mode: preset === 'dark' ? 'dark' : 'light' }];
        }));
        let activePreset = THEME_PRESETS.includes(saved?.activePreset) ? saved.activePreset : null;
        if (!activePreset && saved?.preset === 'custom') {
            const legacyPreset = THEME_PRESETS.includes(saved.basePreset)
                ? saved.basePreset
                : THEME_PRESETS.find(preset => saved.accent === COLOR_THEMES[preset].accent) || (saved.mode === 'dark' ? 'dark' : 'pink');
            themes[legacyPreset] = {
                ...themes[legacyPreset],
                ...cloneColorTheme({ ...themes[legacyPreset], ...saved }),
                preset: legacyPreset,
                basePreset: legacyPreset,
                mode: legacyPreset === 'dark' ? 'dark' : 'light'
            };
            activePreset = legacyPreset;
        }
        if (!activePreset) activePreset = THEME_PRESETS.includes(saved?.preset) ? saved.preset : 'pink';
        return { version: 3, activePreset, themes };
    }
    function readColorTheme() {
        const state = readColorThemeState();
        return { ...state.themes[state.activePreset] };
    }
    function themeColorLuminance(hex) {
        const rgb = String(hex || '').match(/^#([0-9a-f]{6})$/i)?.[1];
        if (!rgb) return 0;
        const channels = [0, 2, 4].map(i => parseInt(rgb.slice(i, i + 2), 16) / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    }
    function themeContrastRatio(a, b) {
        const x = themeColorLuminance(a), y = themeColorLuminance(b);
        return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    }
    function bestThemeTextColor(backgrounds) {
        return ['#17191e', '#f5f6f8', '#626873', '#b5bbc5']
            .map(color => ({ color, ratio: Math.min(...backgrounds.map(bg => themeContrastRatio(color, bg))) }))
            .sort((a, b) => b.ratio - a.ratio)[0].color;
    }

    // 同一次观看判定统一入口：时间差、进度差可单独启用，也可要求两项同时满足。
    // 进度使用绝对差值，避免进度回退/重看被误判为连续推进。
    function isDuplicateWatchBySettings(lastSnap, newTs, newProgressNum) {
        const lastTs = Number(lastSnap && lastSnap.ts || 0);
        const incomingTs = Number(newTs);
        const oldProgress = parseFloat(lastSnap && lastSnap.progress);
        const currentProgress = Number(newProgressNum);
        if (!lastTs || !Number.isFinite(incomingTs) || !Number.isFinite(currentProgress)) return false;
        const timeMatch = Math.abs(incomingTs - lastTs) <= CONFIG.CONTINUOUS_GAP_MIN * 60000;
        const progressMatch = Number.isFinite(oldProgress)
            && Math.abs(currentProgress - oldProgress) <= CONFIG.CONTINUOUS_PROGRESS_DELTA;
        if (CONFIG.CONTINUOUS_DEDUP_MODE === 'time') return timeMatch;
        if (CONFIG.CONTINUOUS_DEDUP_MODE === 'progress') return progressMatch;
        return timeMatch && progressMatch;
    }

    // 【模块 M03 · 常量层：CSV 导入/导出字段定义】
    // 将内部记录字段映射为稳定的 CSV 列名与中文表头，供导出文件和导入解析共用。
    // 该列表是文件交换格式的一部分；字段名需要与导入、导出代码保持一致。
    const CSV_COLUMNS = [
        ['bv_key', '视频BV号'],
        ['title', '视频标题'],
        ['author_name', '作者名字'],
        ['media_type', '内容类型'],
        ['media_tags', '卡片标签'],
        ['media_subtitle', '分集/副标题'],
        ['collection_title', '合集标题'],
        ['small_collection_title', '小合集标题'],
        ['collection_key', '合集标识'],
        ['part_number', '分集序号'],
        ['part_total', '分集总数'],
        ['is_expired', '是否失效'],
        ['last_ts', '最后播放时间'],
        ['last_progress', '最后播放进度'],
        ['watch_count', '观看次数'],
        ['has_reached_watch_threshold', '是否达到观看阈值'],
        ['snapshot_ts', '快照时间'],
        ['snapshot_pos', '快照播放位置'],
        ['snapshot_progress', '快照进度'],
        ['snapshot_watch_time', '快照观看时长说明'],
        ['snapshot_completed', '快照是否看完'],
        ['snapshot_author', '快照作者'],
        ['file_format', '文件格式'],
        ['file_version', '文件版本'],
        ['exported_at', '导出时间'],
    ];

    // ── 时间工具：时间戳格式化 + 把 B 站相对时间文本解析成时间戳 ──
    // 【模块 M04 · 工具层：时间解析与格式化】
    // 统一处理本地时间显示、B 站官方历史卡片的相对日期文本，以及跨来源快照使用的时间值。
    // 官方页面可能显示“今天/昨天/前天”、月日或完整年月日等不同格式；无法可靠解析时保留无效标记，
    // 避免把无法识别的文本静默当成有效观看时间。
    const TimeTool = {
        now: () => Date.now(),
        // 把时间戳格式化为本地日期和时间，非法时间返回空字符串。
        formatTimestamp(ts) {
            const d = new Date(ts);
            if (!Number.isFinite(d.getTime())) return '';
            return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        },
        // 解析 B 站历史卡片上的相对时间或日期文本，返回时间戳及有效性标记。
        parseWatchTime(text, nowTs = Date.now()) {
            if (!text) return { ts: 0, text: '', valid: false };
            const raw = String(text).trim().replace(/\s+/g, ' ');
            const now = new Date(nowTs);
            let m;
            let d = new Date(nowTs);

            if ((m = raw.match(/^(今天|昨日|昨天|前天)\s*(\d{1,2}):(\d{1,2})$/))) {
                if (Number(m[2]) > 23 || Number(m[3]) > 59) return { ts: 0, text: raw, valid: false };
                const dayOffset = m[1] === '前天' ? 2 : (m[1] === '昨天' || m[1] === '昨日' ? 1 : 0);
                d.setDate(d.getDate() - dayOffset);
                d.setHours(Number(m[2]), Number(m[3]), 0, 0);
                return { ts: d.getTime(), text: raw, valid: Number.isFinite(d.getTime()) };
            }

            if ((m = raw.match(/^(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{1,2})$/))) {
                if (Number(m[1]) < 1 || Number(m[1]) > 12 || Number(m[2]) < 1 || Number(m[2]) > 31 || Number(m[3]) > 23 || Number(m[4]) > 59) {
                    return { ts: 0, text: raw, valid: false };
                }
                d = new Date(now.getFullYear(), Number(m[1]) - 1, Number(m[2]), Number(m[3]), Number(m[4]), 0, 0);
                if (d.getMonth() !== Number(m[1]) - 1 || d.getDate() !== Number(m[2])) return { ts: 0, text: raw, valid: false };
                if (d.getTime() > nowTs) d.setFullYear(d.getFullYear() - 1);
                return { ts: d.getTime(), text: raw, valid: Number.isFinite(d.getTime()) };
            }

            if ((m = raw.match(/^(\d{4})[-年](\d{1,2})[-月](\d{1,2})日?\s*(\d{1,2}):(\d{1,2})$/))) {
                if (Number(m[2]) < 1 || Number(m[2]) > 12 || Number(m[3]) < 1 || Number(m[3]) > 31 || Number(m[4]) > 23 || Number(m[5]) > 59) {
                    return { ts: 0, text: raw, valid: false };
                }
                d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0);
                const valid = Number.isFinite(d.getTime())
                && d.getFullYear() === Number(m[1])
                && d.getMonth() === Number(m[2]) - 1
                && d.getDate() === Number(m[3]);
                return { ts: valid ? d.getTime() : 0, text: raw, valid };
            }

            return { ts: 0, text: raw, valid: false };
        }
    };

    // ── 存储体积工具：估算 GM 存储占用（结果缓存 1.5 秒，避免频繁全量序列化） ──
    // 【模块 M05 · 工具层：油猴存储用量统计】
    // 汇总 GM 存储中的键和值，估算当前占用空间和记录条数，并提供界面展示所需的单位格式。
    // 统计结果带短时缓存，避免搜索、列表刷新等高频操作反复序列化全部数据。
    const ByteTool = {
        _cache: { ts: 0, size: 0, recordCount: 0 },
        // 按字节、KB、MB 选择合适单位，供存储信息展示。
        format(bytes) {
            if (bytes < 1024) return bytes + ' B';
            if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(2) + ' KB';
            return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
        },
        // 遍历油猴存储并估算占用体积；短时间内复用缓存，避免重复序列化。
        calcStorageSize() {
            const now = Date.now();
            if (now - this._cache.ts < 15000) return this._cache.size;
            const keys = GM_listValues();
            let totalStr = '';
            let recordCount = 0;
            keys.forEach(k => {
                // 诊断类键不计入占用：日志和备份确认信息不应影响容量判断与清理提示。
                if (ErrorLog.EXCLUDED_FROM_SIZE.includes(k)) return;
                totalStr += k + JSON.stringify(GM_getValue(k));
                if (RecordKey.isRecordKey(k)) recordCount++;
            });
            this._cache = { ts: now, size: new Blob([totalStr]).size, recordCount };
            return this._cache.size;
        },
        // 汇总当前已用空间和剩余空间，并提供格式化后的显示值。
        getStorageInfo() {
            const used = this.calcStorageSize();
            return {
                used,
                free: Math.max(0, CONFIG.STORAGE_MAX_BYTE - used),
                usedStr: this.format(used),
                freeStr: this.format(Math.max(0, CONFIG.STORAGE_MAX_BYTE - used)),
                recordCount: this._cache.recordCount
            };
        }
    };

    // ── 诊断：错误码与运行日志 ──
    // 【模块 M05b · 工具层：错误码与运行日志】
    // 所有面向用户的失败都从这里上报：给出可识别的错误码、写一条运行日志、返回可直接展示的文本。
    // 日志只保留最近 MAX 条，并且不计入存储占用（见 ByteTool.calcStorageSize 的排除列表）。
    // 约定：错误码按域分段，E1 导入、E2 备份导出、E3 存储、E4 冷库、E5 维护；新增错误先在此登记再使用。
    const ERR = {
        // E1xxx 导入
        E1001: '文件内容不是有效 JSON',
        E1002: '备份顶层不是对象',
        E1003: '备份里没有可识别的记录',
        E1101: '记录字段无法识别',
        E1102: '分集归属无法确定',
        E1201: '合集身份冲突',
        E1202: '合集写入后回读不一致',
        E1203: '记录写入提交校验失败',
        // E2xxx 备份与导出
        E2001: '只能在 B 站历史页执行',
        E2002: 'DB 主存库不可用，无法生成完整备份',
        E2003: '已取消保存，未登记为备份',
        E2004: '保存未确认，不登记为备份',
        E2005: '浏览器拒绝写入文件',
        E2006: '备份生成失败，未生成文件',
        E2007: '等待下载结果超时，无法确认是否保存',
        E2008: 'GM_download 下载失败',
        E2009: '下载请求被浏览器拦截',
        E2010: '写入默认保存目录失败',
        E2011: '当前浏览器不支持选择保存目录',
        E2012: '默认保存目录没有写入权限',
        // E3xxx 存储
        E3001: '存储占用接近上限',
        E3002: '存储写入校验失败',
        E3003: '冷库失联',
        E3004: '数据库版本不兼容',
        E3005: '存储写入失败',
        // E4xxx 冷库与归档
        E4001: '没有可用冷库',
        E4002: '归档中断',
        E4003: '移除旧库登记失败',
        // E5xxx 维护工具
        E5001: '结构迁移未完成',
        E5002: '单集归并失败',
        E5003: '分集身份修复失败',
        E5004: '开发者模式写回失败',
        // E6xxx 采集
        E6001: '同步官方历史失败',
        E6002: '同步官方历史单条失败',
        E6003: '播放记录写入失败',
    };

    const ErrorLog = {
        MAX: 50,
        // 排除在存储占用统计之外的键：诊断数据不应影响容量判断。
        EXCLUDED_FROM_SIZE: [ERROR_LOG_KEY, BACKUP_CONFIRM_KEY, DEV_MODE_KEY, DEV_EDIT_BACKUP_KEY],
        read() {
            try {
                const raw = GM_getValue(ERROR_LOG_KEY, []);
                return Array.isArray(raw) ? raw.filter(item => item && typeof item === 'object') : [];
            } catch (_) { return []; }
        },
        write(list) {
            try { GM_setValue(ERROR_LOG_KEY, list.slice(-this.MAX)); } catch (_) { /* 日志写不进去不能影响主流程 */ }
        },
        clear() { this.write([]); },
        // 上报一次失败。code 必须是 ERR 里的键；detail 具体到哪条记录/哪个文件；
        // silent=true 表示只进日志不弹窗（用于被吞掉的内部降级路径）。
        report(code, detail = '', { where = '', silent = false } = {}) {
            const label = ERR[code] || '未归类错误';
            const text = `[${code}] ${label}${detail ? `：${detail}` : ''}`;
            const entry = { ts: Date.now(), code, label, detail: String(detail || ''), where: String(where || '') };
            try { console.error(`[BVH ${code}] ${label}`, detail || '', where || ''); } catch (_) { /* 控制台不可用时忽略 */ }
            const list = this.read();
            list.push(entry);
            this.write(list);
            return silent ? '' : text;
        },
        // 把一组日志按错误码归类，供界面显示“E1201 ×2”这类摘要。
        summarize(entries = null) {
            const items = Array.isArray(entries) ? entries : this.read();
            const map = new Map();
            items.forEach(item => {
                const code = item?.code || 'UNKNOWN';
                const bucket = map.get(code) || {
                    code,
                    label: item?.label || ERR[code] || '未归类错误',
                    count: 0,
                    first: item?.detail || '',
                    where: item?.where || ''
                };
                bucket.count++;
                if (!bucket.first && item?.detail) bucket.first = item.detail;
                map.set(code, bucket);
            });
            return [...map.values()].sort((a, b) => b.count - a.count);
        }
    };

    // 简写入口：业务代码只关心“报哪个码 + 具体细节”，不需要自己拼文案。
    function reportError(code, detail, options) { return ErrorLog.report(code, detail, options); }

    // 同步变更明细（新增 + 更新）的临时存储：只写 sessionStorage，不落油猴存储。
    // 页面一刷新就消失；每次同步覆盖上一次，因此永远只反映“最近这一次同步”。
    const SyncChangeTrace = {
        read() {
            try {
                const raw = sessionStorage.getItem(SYNC_UPDATES_TEMP_KEY);
                if (!raw) return null;
                const parsed = JSON.parse(raw);
                if (!parsed || !Array.isArray(parsed.items)) return null;
                return parsed;
            } catch (_) { return null; }
        },
        write(payload) {
            try {
                const source = Array.isArray(payload?.items) ? payload.items : [];
                sessionStorage.setItem(SYNC_UPDATES_TEMP_KEY, JSON.stringify({
                    at: TimeTool.now(),
                    scanned: Number(payload?.scanned) || 0,
                    added: Number(payload?.added) || 0,
                    updated: Number(payload?.updated) || 0,
                    totalItems: source.length,
                    items: source.slice(-SYNC_UPDATES_TEMP_LIMIT)
                }));
                return true;
            } catch (_) { return false; }
        },
        clear() { try { sessionStorage.removeItem(SYNC_UPDATES_TEMP_KEY); } catch (_) { /* 忽略 */ } }
    };

    // 开发者模式：默认关闭。开启需要设置页三步确认；开启后右键记录才能“写回原始数据”。
    const DevMode = {
        isOn() {
            try { return GM_getValue(DEV_MODE_KEY, false) === true; } catch (_) { return false; }
        },
        set(on) {
            try { GM_setValue(DEV_MODE_KEY, on === true); } catch (_) { /* 忽略 */ }
            return this.isOn();
        },
        // 写回前把原值压进环形留档，撤销时按这条还原；只留最近 DEV_EDIT_BACKUP_LIMIT 条。
        pushBackup(entry) {
            try {
                const ring = Array.isArray(GM_getValue(DEV_EDIT_BACKUP_KEY, [])) ? GM_getValue(DEV_EDIT_BACKUP_KEY, []) : [];
                ring.push({ at: TimeTool.now(), ...entry });
                GM_setValue(DEV_EDIT_BACKUP_KEY, ring.slice(-DEV_EDIT_BACKUP_LIMIT));
                return true;
            } catch (_) { return false; }
        },
        lastBackup() {
            try {
                const ring = Array.isArray(GM_getValue(DEV_EDIT_BACKUP_KEY, [])) ? GM_getValue(DEV_EDIT_BACKUP_KEY, []) : [];
                return ring.length ? ring[ring.length - 1] : null;
            } catch (_) { return null; }
        },
        popBackup() {
            try {
                const ring = Array.isArray(GM_getValue(DEV_EDIT_BACKUP_KEY, [])) ? GM_getValue(DEV_EDIT_BACKUP_KEY, []) : [];
                const last = ring.length ? ring[ring.length - 1] : null;
                GM_setValue(DEV_EDIT_BACKUP_KEY, ring.slice(0, Math.max(0, ring.length - 1)));
                return last;
            } catch (_) { return null; }
        },
        backupCount() {
            try {
                const ring = GM_getValue(DEV_EDIT_BACKUP_KEY, []);
                return Array.isArray(ring) ? ring.length : 0;
            } catch (_) { return 0; }
        }
    };

    // 渲染循环里要频繁判断开发者模式，读一次油猴存储缓存 5 秒，避免逐条记录都发一次 GM_getValue。
    let _devModeCacheAt = 0;
    let _devModeCacheValue = false;
    function devModeCached() {
        const now = TimeTool.now();
        if (now - _devModeCacheAt > 5000) {
            _devModeCacheValue = DevMode.isOn();
            _devModeCacheAt = now;
        }
        return _devModeCacheValue;
    }

    // 合并短时间内连续触发的调用，只在最后一次触发后等待指定时间执行。
    function debounce(fn, delay) {
        let t = null;
        return function (...args) {
            clearTimeout(t);
            t = setTimeout(() => fn.apply(this, args), delay);
        };
    }

    // 把耗时工作尽量安排在浏览器空闲时执行，避免阻塞页面交互。
    function runWhenIdle(callback, timeout = 1200) {
        if (typeof window.requestIdleCallback === 'function') {
            window.requestIdleCallback(callback, { timeout });
        } else {
            setTimeout(() => callback({ timeRemaining: () => 0, didTimeout: true }), 80);
        }
    }

    // 返回高精度计时值；不支持 performance.now() 时退回普通时间戳。
    function nowHighRes() {
        return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    }

    // ── 分钟级去重工具（跨来源重复判断的统一入口） ──
    // 官方历史卡片只显示 HH:mm（没有秒），播放页快照精确到秒，
    // 直接比 ts 永远对不上；压到"分钟"后，同一次观看产生的多条快照
    //（播放页轮询、官方卡片、ep→ss 合并）才能对上号。
    // 注意粒度就是"分钟"：同一分钟内进度差很多是正常现象
    //（5 秒轮询连续记录、拖动进度条、官方卡片实时刷新），
    // 所以快照去重只认分钟、不认进度；跨分钟的情况由
    // OfficialHistorySync._isContinuousView 再判是否"连续播放"。
    function minuteKeyOf(ts) {
        const n = Number(ts);
        return Number.isFinite(n) && n > 0 ? Math.floor(n / 60000) : '';
    }

    // 进度归一化：把 "45%"/"45.0%"/"45.00%" 都归到 45，用来判断"是不是同一个进度"。
    function normalizeProgressValue(value) {
        const raw = String(value == null ? '' : value).trim();
        const match = raw.match(/-?\d+(?:\.\d+)?/);
        return match ? Number(match[0]) : raw;
    }

    // ── 记录键工具：识别视频/番剧/直播及合集容器的存储键 ──
    // 5.3.0 容器结构：同BV多P容器 key=BV号；跨BV合集容器 key=合集标题；单视频=BV；番剧=ss/ep；直播=live。
    // 【模块 M06 · 身份层：记录键识别与规范化】
    // 负责识别普通 BV、BV 分 P、番剧季 ss、番剧集 ep、直播 live 等身份形式，
    // 并提供容器键转换、分组键计算、URL 解析和播放链接构建。
    // 这里决定“某条记录属于哪个视频/分集/整季”，是存储、同步、迁移和悬浮窗读取共同依赖的身份规则。
    const RecordKey = {
        // 判断是否为脚本管理的记录存储键：非空、且不以 bvh_ 开头（设置项/索引/信号都带该前缀，大小写不敏感）。
        // 跨BV合集容器以标题为键，无法用格式正则判定，故用排除法识别。
        isRecordKey(key) {
            return typeof key === 'string' && key.trim() !== '' && !/^bvh_/i.test(key);
        },
        // 判断是否为旧格式分 P 视频键（BV?p=N，迁移前存在，新写入归入容器）。
        isPartKey(key) {
            return typeof key === 'string' && /^BV[a-zA-Z0-9]+\?p=\d+$/i.test(key);
        },
        // 判断是否为纯 BV 键（无 ?p），可能是同BV容器或单视频，靠 value.type 区分。
        isPlainBvKey(key) {
            return typeof key === 'string' && /^BV[a-zA-Z0-9]+$/i.test(key);
        },
        // 把分P/单视频/番剧/直播/标题容器键归一到"容器存储键"：
        // 同BV多P（BV?p=N）→ BV号（容器）；单视频BV不变；番剧/直播不变；跨BV标题容器原样。
        toContainerKey(key) {
            const s = String(key == null ? '' : key).trim();
            const v = s.match(/^(BV[a-zA-Z0-9]+)(?:\?p=\d+)?$/i);
            if (v) return v[1];
            const bg = s.match(/^(ss|ep)(\d+)$/i);
            if (bg) return `${bg[1].toLowerCase()}${bg[2]}`;
            const live = s.match(/^live(\d+)$/i);
            if (live) return `live${live[1]}`;
            return s;
        },
        // 判断是否为番剧容器键（整季ss或单集ep）。
        isBangumiKey(key) { return /^(?:ss|ep)\d+$/i.test(key); },
        // 判断记录键是否为番剧单集 ep 格式。
        isEpisodeKey(key) { return /^ep\d+$/i.test(key); },
        // 判断记录键是否为番剧整季 ss 格式。
        isSeasonKey(key) { return /^ss\d+$/i.test(key); },
        // 判断记录键是否为直播间格式。
        isLiveKey(key) { return /^live\d+$/i.test(key); },
        // 把分 P 视频、番剧、直播或标题容器映射到用于归组的统一键。
        getGroupKey(key) {
            if (typeof key !== 'string') return null;
            const videoMatch = key.match(/^(BV[a-zA-Z0-9]+)/);
            if (videoMatch) return videoMatch[1];
            const bangumiMatch = key.match(/^(ss|ep)(\d+)$/i);
            if (bangumiMatch) return `${bangumiMatch[1].toLowerCase()}${bangumiMatch[2]}`;
            const liveMatch = key.match(/^live(\d+)$/i);
            if (liveMatch) return `live${liveMatch[1]}`;
            // 跨BV标题容器：本身自成一组。
            return key;
        },
        // 将搜索框内容拆成普通关键词和结构化条件。
        parse(url) {
            const raw = String(url || '');
            const bv = raw.match(/BV[a-zA-Z0-9]+/);
            if (bv) {
                const pMatch = raw.match(/[?&]p=(\d+)/);
                const p = pMatch ? pMatch[1] : '1';
                return {
                    type: 'video',
                    key: bv[0] + (Number(p) > 1 ? `?p=${p}` : ''),
                    bvid: bv[0],
                    p
                };
            }
            const bg = raw.match(/\/bangumi\/play\/(ss|ep)(\d+)/i);
            if (bg) {
                const key = `${bg[1].toLowerCase()}${bg[2]}`;
                return {
                    type: 'bangumi',
                    key,
                    bvid: key,
                    p: '1',
                    isBangumi: true,
                    isEpisode: /^ep/i.test(key),
                    isSeason: /^ss/i.test(key)
                };
            }
            const live = raw.match(/live\.bilibili\.com\/(\d+)/) || raw.match(/\/live\/(\d+)/);
            if (live) {
                const key = `live${live[1]}`;
                return { type: 'live', key, bvid: key, p: '1', isLive: true };
            }
            return null;
        },
        // 从快照里挑"续播秒数"，并说明为什么续播 / 为什么不续播。
        // 按时间从新到旧看：
        //   - 最新一条已完成（completed）或进度 ≥ RESUME_SKIP_PROGRESS：直接不续播，
        //     不往前找——否则会把用户拉回看完之前的位置；
        //   - 这一条只有百分比、没有精确秒数（官方历史同步来的老格式）：继续往前找，
        //     但只认 RESUME_LOOKBACK_MS 以内的快照；
        //   - 有秒数但不足 RESUME_MIN_POS_SEC：当作刚开头，不续播，也不往前找。
        // 返回 { second, reason }，reason 用于开发者模式下排查"为什么点了没跳"。
        describeResume(snapshots, options = {}) {
            if (!Array.isArray(snapshots) || !snapshots.length) return { second: null, reason: 'no-snapshot' };
            const ordered = snapshots
                .filter(item => item && typeof item === 'object')
                .sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0));
            if (!ordered.length) return { second: null, reason: 'no-snapshot' };
            const lookback = Number(options.lookbackMs) > 0 ? Number(options.lookbackMs) : CONFIG.RESUME_LOOKBACK_MS;
            const newestTs = Number(ordered[0].ts || 0);
            let sawUnknownPosition = false;
            let expired = false;
            for (const snap of ordered) {
                const ts = Number(snap.ts || 0);
                if (newestTs && lookback > 0 && newestTs - ts > lookback) { expired = true; break; }
                if (snap.completed === true) return { second: null, reason: 'completed' };
                const progressNum = parseFloat(String(snap.progress == null ? '' : snap.progress));
                if (Number.isFinite(progressNum) && progressNum >= CONFIG.RESUME_SKIP_PROGRESS) {
                    return { second: null, reason: 'progress-done' };
                }
                const posNum = snap.pos === null || snap.pos === undefined || snap.pos === ''
                    ? NaN
                    : Number(snap.pos);
                if (!Number.isFinite(posNum)) { sawUnknownPosition = true; continue; }
                if (posNum < CONFIG.RESUME_MIN_POS_SEC) return { second: null, reason: 'too-early' };
                return { second: Math.floor(posNum), reason: 'ok' };
            }
            if (sawUnknownPosition) return { second: null, reason: 'position-unknown' };
            if (expired) return { second: null, reason: 'lookback-expired' };
            return { second: null, reason: 'no-snapshot' };
        },
        // 调用方只关心秒数时的简写。
        pickResumeSecond(snapshots, options) {
            return this.describeResume(snapshots, options).second;
        },
        // 根据记录键生成对应的视频、番剧或直播地址。
        // startSeconds 有效时追加 B 站原生的 t 参数，打开即跳到上次看到的位置。
        buildUrl(key, options = {}) {
            const value = String(key || '');
            const rawStart = Number(options.startSeconds);
            const resumeQuery = Number.isFinite(rawStart) && rawStart > 0 ? `t=${Math.floor(rawStart)}` : '';
            if (this.isBangumiKey(value)) {
                // 整季 ss 不带 t：季记录的快照 pos 属于某一具体集，套在季地址上，
                // B 站落地的集与这个秒数不是同一集，点进去会跳到别的集再 seek，看着像乱跳。
                // 单集 ep 的秒数就是那一集的，可以续播。
                const query = this.isSeasonKey(value) ? '' : resumeQuery;
                return this.withQuery(`https://www.bilibili.com/bangumi/play/${value}`, query);
            }
            // 直播没有"看到第几秒"的概念，不续播。
            if (this.isLiveKey(value)) return `https://live.bilibili.com/${value.slice(4)}`;
            const bv = value.match(/BV[a-zA-Z0-9]+/);
            if (!bv) return '';
            return this.withQuery(`https://www.bilibili.com/video/${value}`, resumeQuery);
        },
        // 分 P 键自带 ?p=N，追加参数要用 & 而不是再补一个 ?。
        withQuery(url, query) {
            if (!query) return url;
            return `${url}${url.includes('?') ? '&' : '?'}${query}`;
        }
    };

    // ── 页面数据：在 __INITIAL_STATE__ 等全局对象里深度搜索 seasonId（限深防循环） ──
    // 【模块 M07 · 采集层：从当前播放页解析番剧身份】
    // 结合页面 URL、页面数据和可用的 DOM 信息，尽可能确定番剧季 ID、媒体 ID 与内容类型。
    // 页面结构会随 B 站版本变化；无法取得某项信息时应允许后续逻辑使用已有记录或其他识别路径。
    const PageData = {
        // 当前播放页的封面地址（5.16.0）。只在“记录封面”开启时调用。
        //
        // 主来源是 og:image：普通视频页和番剧页都有，而且指向的正是当前这一集/这个视频的封面，
        // 不会像列表页那样指向别人。实测普通视频给 @1200w_630h、番剧给原图，
        // 统一交给 normalizeCoverUrl 剥掉后缀换小图。
        // 直播页没有 og:image，退回 DOM 里的封面图；实在拿不到就留空，后面由批量补齐兜。
        resolveCoverUrl() {
            const candidates = [];
            try {
                const og = document.querySelector('meta[property="og:image"]');
                if (og) candidates.push(og.getAttribute('content'));
            } catch (_) { /* 页面结构异常时忽略 */ }
            try {
                const s = window.__INITIAL_STATE__;
                candidates.push(s?.videoData?.pic, s?.epInfo?.cover, s?.seasonInfo?.cover);
            } catch (_) { /* 没有 SSR 数据时忽略 */ }
            try {
                const img = document.querySelector(
                    '.bpx-player-video-poster img, .room-cover img, .live-room-cover img, .bili-video-card__image img'
                );
                if (img) candidates.push(img.currentSrc || img.src);
            } catch (_) { /* 选择器失效时忽略 */ }
            for (const value of candidates) {
                const cover = normalizeCoverUrl(value);
                if (cover) return cover;
            }
            return '';
        },

        // DOM/SSR 无法精确确认当前 ep 所属季时，按 ep_id 查询官方剧集接口。
        // 缓存以 ep ID 为键，避免 SPA 切集时把上一集的 seasonId 套到当前集。
        _episodeSeasonIdCache: new Map(),
        _episodeSeasonIdRequests: new Map(),
        _episodeSeasonIdLastAttempt: new Map(),
        _requestEpisodeSeasonId(episodeId) {
            const id = String(episodeId || '').replace(/^ep/i, '').trim();
            if (!/^\d+$/.test(id)) return null;
            if (this._episodeSeasonIdCache.has(id)) return Promise.resolve(this._episodeSeasonIdCache.get(id));
            if (this._episodeSeasonIdRequests.has(id)) return this._episodeSeasonIdRequests.get(id);
            const lastAttempt = Number(this._episodeSeasonIdLastAttempt.get(id) || 0);
            if (Date.now() - lastAttempt < 30000) return null;
            this._episodeSeasonIdLastAttempt.set(id, Date.now());
            const request = fetch(`https://api.bilibili.com/pgc/view/web/season?ep_id=${encodeURIComponent(id)}`, {
                credentials: 'include',
                cache: 'no-store'
            }).then(response => {
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                return response.json();
            }).then(json => {
                const result = json?.result || json?.data?.result || json?.data || null;
                const seasonId = Number(result?.season_id ?? result?.seasonId) || 0;
                if (Number(json?.code) !== 0 || !Number.isSafeInteger(seasonId) || seasonId < 1000) return 0;
                this._episodeSeasonIdCache.set(id, seasonId);
                // 如果此前暂停时因缺少季 ID 没写成功，通知播放记录模块重新尝试当前集。
                try {
                    window.dispatchEvent(new CustomEvent('bvh-bangumi-season-resolved', {
                        detail: { episodeKey: `ep${id}`, seasonId }
                    }));
                } catch (_) {}
                return seasonId;
            }).catch(error => {
                console.warn(`${TAG} [番剧季 ID 解析] 官方 ep_id 查询失败：ep${id}`, error);
                return 0;
            }).finally(() => {
                this._episodeSeasonIdRequests.delete(id);
            });
            this._episodeSeasonIdRequests.set(id, request);
            return request;
        },
        // 从 B 站页面初始化数据中有限深度地查找 seasonId，避免循环引用导致递归失控。
        resolveBangumiSeasonId() {
            try {
                const bangumiMatch = location.pathname.match(/\/bangumi\/play\/(ss|ep)(\d+)/i);
                if (!bangumiMatch) return null;
                // ss 地址本身就是明确的整季身份，优先级高于页面中可能同时存在的其他季数据。
                if (/^ss$/i.test(bangumiMatch[1])) {
                    const urlSeasonId = Number(bangumiMatch[2]);
                    return Number.isSafeInteger(urlSeasonId) && urlSeasonId >= 1000 ? urlSeasonId : null;
                }

                const episodeKey = `ep${bangumiMatch[2]}`.toLowerCase();
                const episodeId = String(bangumiMatch[2]);
                const cachedSeasonId = Number(this._episodeSeasonIdCache.get(episodeId) || 0);
                if (cachedSeasonId >= 1000) return cachedSeasonId;
                // ep 页面优先读取包含当前 ep 链接的分区面板，不读取其他隐藏分区的季标签。
                const panels = Array.from(document.querySelectorAll('.SectionPanel_panel__rImmk'));
                // 路由刚切换时，active 标记可能还停留在上一集；只接受 href 中 ep ID 完全一致的面板。
                // 不用 href*=ep181 这样的前缀选择器，否则它也会匹配 ep1810。
                const panelHasCurrentEpisode = panel => Array.from(panel.querySelectorAll('a[href*="/bangumi/play/ep"]')).some(link => {
                    const match = String(link.getAttribute('href') || '').match(/\/bangumi\/play\/(ep\d+)/i);
                    return match && match[1].toLowerCase() === episodeKey;
                });
                const panel = panels.find(panelHasCurrentEpisode) || null;
                const panelSeasonId = Number(
                    panel?.querySelector('.SectionTabs_wrap__wxiTB[data-active-id]')?.getAttribute('data-active-id')
                    || panel?.querySelector('.SectionTabs_tab__gqNSD.SectionTabs_active__cms8S')?.getAttribute('data-item-id')
                    || panel?.querySelector('[data-active-id].SectionTabs_wrap__wxiTB')?.getAttribute('data-active-id')
                ) || 0;
                if (panelSeasonId >= 1000) return panelSeasonId;

                // 新版番剧页把 SSR 数据放在 __NEXT_DATA__；优先沿当前 ep 对应的数据节点向上找季信息。
                const roots = [];
                const nextDataNode = document.querySelector('script#__NEXT_DATA__[type="application/json"]');
                if (nextDataNode?.textContent) {
                    try { roots.push(JSON.parse(nextDataNode.textContent)); } catch (_) {}
                }
                for (const value of [window.__INITIAL_STATE__, window.__pinia, window.__BILI_SSR_DATA__]) {
                    if (value && !roots.includes(value)) roots.push(value);
                }

                const readSeasonId = value => {
                    const n = Number(value);
                    return Number.isSafeInteger(n) && n >= 1000 ? n : 0;
                };
                const directSeasonId = obj => {
                    if (!obj || typeof obj !== 'object') return 0;
                    for (const key of ['season_id', 'seasonId']) {
                        const id = readSeasonId(obj[key]);
                        if (id) return id;
                    }
                    for (const key of ['season_info', 'seasonInfo', 'ogv_season_info', 'ogvSeasonInfo', 'season']) {
                        const nested = obj[key];
                        if (nested && typeof nested === 'object') {
                            const id = directSeasonId(nested);
                            if (id) return id;
                        }
                    }
                    return 0;
                };
                const episodeFields = new Set(['ep_id', 'episode_id', 'epid', 'episodeId', 'epId']);
                const episodePaths = [];
                const visited = new Set();
                const walk = (obj, path, depth) => {
                    if (!obj || typeof obj !== 'object' || depth > 18 || visited.has(obj)) return;
                    visited.add(obj);
                    let matchesEpisode = false;
                    for (const [key, value] of Object.entries(obj)) {
                        if (episodeFields.has(key) && String(value) === episodeId) matchesEpisode = true;
                        if ((key === 'id' || key === 'ep') && String(value) === episodeId && /episode|ep|report|supplement/i.test(path.map(x => String(x)).join('.'))) matchesEpisode = true;
                    }
                    if (matchesEpisode) episodePaths.push(path.concat(obj));
                    for (const [key, value] of Object.entries(obj)) {
                        if (value && typeof value === 'object') walk(value, path.concat(obj, key), depth + 1);
                    }
                };
                for (const root of roots) walk(root, [], 0);

                for (const path of episodePaths) {
                    // 从当前 ep 数据节点向外逐层查找，优先取最近的 season_info/season_id。
                    for (let i = path.length - 1; i >= 0; i--) {
                        const node = path[i];
                        if (!node || typeof node !== 'object') continue;
                        const id = directSeasonId(node);
                        if (id) return id;
                    }
                }

                // 不用 SSR 中“唯一一个 seasonId”盲猜，防止 SPA 切集时把当前集写入上一季。
                // 改为按当前 URL 的 ep_id 查询官方接口；返回值按 ep 单独缓存，映射关系明确。
                this._requestEpisodeSeasonId(episodeId);
                return null;
            } catch (_) {
                return null;
            }
        },
        // 读取电视剧/番剧的系列级身份。media_id 是单季媒体身份，不能用于跨季归组。
        // 只接受明确的 series.series_id / series.series_title；缺失时不猜测系列 ID。
        resolveBangumiSeriesInfo(seasonId = 0) {
            try {
                const roots = [];
                const nextDataNode = document.querySelector('script#__NEXT_DATA__[type="application/json"]');
                if (nextDataNode?.textContent) {
                    try { roots.push(JSON.parse(nextDataNode.textContent)); } catch (_) {}
                }
                for (const value of [window.__INITIAL_STATE__, window.__pinia, window.__BILI_SSR_DATA__]) {
                    if (value && !roots.includes(value)) roots.push(value);
                }
                const wantedSeasonId = Number(seasonId) || 0;
                // 没有当前季的可靠 ID 时，不能从页面任意一个 series 对象猜系列；
                // 否则可能把另一个系列的 seasons 列表写进当前季容器，制造不存在的季。
                if (!Number.isSafeInteger(wantedSeasonId) || wantedSeasonId <= 0) return null;
                const visited = new Set();
                const walk = (obj, depth) => {
                    if (!obj || typeof obj !== 'object' || depth > 20 || visited.has(obj)) return null;
                    visited.add(obj);
                    const series = obj.series;
                    if (series && typeof series === 'object') {
                        const id = String(series.series_id ?? series.seriesId ?? '').trim();
                        const title = String(series.series_title ?? series.seriesTitle ?? '').trim();
                        if (/^\d+$/.test(id) && Number(id) > 0 && title) {
                            const seasons = Array.isArray(obj.seasons) ? obj.seasons : [];
                            const matchingSeason = seasons.find(item => Number(item?.season_id ?? item?.seasonId) === wantedSeasonId);
                            const currentId = Number(obj.season_id ?? obj.seasonId) || 0;
                            const belongsToCurrentSeries = currentId === wantedSeasonId || !!matchingSeason;
                            if (belongsToCurrentSeries) {
                                return {
                                    seriesId: id,
                                    seriesTitle: title,
                                    seasonTitle: String(matchingSeason?.season_title || matchingSeason?.seasonTitle || matchingSeason?.title || (currentId === wantedSeasonId ? (obj.season_title || obj.seasonTitle || '') : '')).trim(),
                                    seasons: seasons.filter(item => Number(item?.season_id ?? item?.seasonId) > 0).map(item => ({
                                        seasonId: Number(item.season_id ?? item.seasonId) || 0,
                                        seasonTitle: String(item.season_title || item.seasonTitle || item.title || '').trim()
                                    })).filter(item => item.seasonId)
                                };
                            }
                        }
                    }
                    for (const value of Object.values(obj)) {
                        if (value && typeof value === 'object') {
                            const found = walk(value, depth + 1);
                            if (found) return found;
                        }
                    }
                    return null;
                };
                for (const root of roots) {
                    const found = walk(root, 0);
                    if (found) return found;
                }
                // 不再返回 fallback：未证明当前季属于该 series 时，交由调用方按独立 ss 季处理。
                return null;
            } catch (_) { return null; }
        },
        // 兼容旧调用者；此值仅代表媒体 ID，不用于跨季度系列归组。
        resolveBangumiMediaId() {
            try {
                const visited = new Set();
                const search = (obj, depth) => {
                    if (!obj || typeof obj !== 'object' || depth > 9 || visited.has(obj)) return '';
                    visited.add(obj);
                    for (const k of Object.keys(obj)) {
                        if (/^(mediaId|media_id|mediaid)$/i.test(k)) {
                            const value = String(obj[k] == null ? '' : obj[k]).trim();
                            if (/^\d+$/.test(value) && Number(value) > 0) return value;
                        }
                    }
                    for (const k of Object.keys(obj)) {
                        const found = search(obj[k], depth + 1);
                        if (found) return found;
                    }
                    return '';
                };
                const roots = [];
                const nextDataNode = document.querySelector('script#__NEXT_DATA__[type="application/json"]');
                if (nextDataNode?.textContent) {
                    try { roots.push(JSON.parse(nextDataNode.textContent)); } catch (_) {}
                }
                for (const value of [window.__INITIAL_STATE__, window.__pinia, window.__BILI_SSR_DATA__]) {
                    if (value && !roots.includes(value)) roots.push(value);
                }
                for (const root of roots) {
                    const result = search(root, 0);
                    if (result) return result;
                }
                return '';
            } catch (_) { return ''; }
        },
        resolveBangumiMediaType() {
            const labels = [
                document.title,
                document.querySelector('.media-info, .media-detail, .media-info-title, .media-title, .season-title')?.textContent,
                document.querySelector('.media-info-tag, .media-tag, .media-info .tag')?.textContent
            ].filter(Boolean).map(value => String(value));
            // B站不同播放页版本把作品类型放在不同的初始化对象字段里；
            // 只读取类型相关字段，避免把简介、评论等任意文本误判成媒体类型。
            try {
                const visited = new Set();
                const collectTypeLabels = (obj, depth) => {
                    if (!obj || typeof obj !== 'object' || depth > 8 || visited.has(obj)) return;
                    visited.add(obj);
                    for (const [key, value] of Object.entries(obj)) {
                        if (typeof value === 'string' && /(?:mediaType|media_type|typeName|type_name|seasonTypeName|season_type_name|categoryName|category_name)$/i.test(key)) {
                            labels.push(value);
                        }
                    }
                    for (const value of Object.values(obj)) {
                        if (value && typeof value === 'object') collectTypeLabels(value, depth + 1);
                    }
                };
                const roots = [];
                const nextDataNode = document.querySelector('script#__NEXT_DATA__[type="application/json"]');
                if (nextDataNode?.textContent) {
                    try { roots.push(JSON.parse(nextDataNode.textContent)); } catch (_) {}
                }
                for (const value of [window.__INITIAL_STATE__, window.__pinia, window.__BILI_SSR_DATA__]) {
                    if (value && !roots.includes(value)) roots.push(value);
                }
                roots.forEach(root => collectTypeLabels(root, 0));
            } catch (_) {}
            const text = labels.join(' ');
            if (/电视剧|连续剧|TV剧/i.test(text)) return '电视剧';
            if (/纪录片/.test(text)) return '纪录片';
            if (/电影/.test(text)) return '电影';
            return '番剧';
        }
    };

    // ── 旧格式迁移：把 4.x 早期的数组格式 / 简单对象格式升级成当前快照结构 ──
    // 【模块 M08 · 身份层：旧格式记录兼容】
    // 把旧版本可能使用的数组、普通对象等记录形态转换为当前记录处理流程可接受的数据。
    // 这是兼容入口，不负责决定最终容器归属；规范化后的数据仍需交给统一的记录规范化/迁移逻辑。
    const LegacyMigration = {
        // 把旧版本数组记录转换成当前记录对象，并尽可能保留旧快照。
        fromArray(oldArr) {
            if (!Array.isArray(oldArr)) return null;
            const [_status, _oldField, lastProgress, _lastTime, title, lastTs, oldHistoryList] = oldArr;
            const snapshots = [];
            if (Array.isArray(oldHistoryList)) {
                oldHistoryList.forEach(h => {
                    if (!Array.isArray(h)) return;
                    const [posSec, progressPct, watchTimeStr, ts] = h;
                    snapshots.push({
                        ts: ts ?? 0,
                        pos: posSec ?? null,
                        progress: progressPct ?? '0%',
                        watchTimeStr: watchTimeStr ?? null,
                        // 旧数组格式的历史列表本就来自官方历史页，迁移时明确标注来源，
                        // 避免迁移快照因缺 source 变成 unknown
                        source: 'official'
                    });
                });
            }
            return {
                title: title ?? null,
                lastTs: lastTs ?? 0,
                lastProgress: lastProgress ?? '0%',
                watchCount: snapshots.length,
                snapshots,
                hasReachedWatchThreshold: oldArr.hasReachedWatchThreshold === true
            };
        },
        // 把旧版简单对象转换成当前记录结构，补出基础快照和时间信息。
        fromPlainObject(oldObj) {
            if (!oldObj || typeof oldObj !== 'object' || Array.isArray(oldObj)) return null;
            const title = oldObj.title || null;
            const lastProgress = oldObj.progress ?? '0%';
            const watchTimeStr = oldObj.watchDate || '';
            const savedTs = Number(oldObj.lastTs);
            const parsed = watchTimeStr ? TimeTool.parseWatchTime(watchTimeStr) : { ts: 0, valid: false };
            const ts = Number.isFinite(savedTs) && savedTs > 0 ? savedTs : (parsed.valid ? parsed.ts : 0);
            return {
                title,
                lastTs: ts,
                lastProgress,
                watchCount: Number.isFinite(Number(oldObj.watchCount)) && Number(oldObj.watchCount) > 0
                ? Math.floor(Number(oldObj.watchCount)) : 1,
                snapshots: [{ ts, pos: null, progress: lastProgress, watchTimeStr, source: 'official' }],
                hasReachedWatchThreshold: oldObj.hasReachedWatchThreshold === true
            };
        },
        // 识别旧记录格式并执行对应迁移；当前格式则原样交给后续归一化。
        migrateAny(raw) {
            if (Array.isArray(raw)) return this.fromArray(raw);
            if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.progress && !Array.isArray(raw.snapshots)) {
                return this.fromPlainObject(raw);
            }
            return raw;
        }
    };

    // ── 记录归一化：所有记录读写的统一入口（字段补全、按分钟去重、快照裁剪） ──
    // 【模块 M09 · 身份层：记录数据规范化】
    // 将历史版本或外部导入的数据整理成当前统一字段结构，处理时间、快照数量、容器及分集字段，
    // 并把容器记录展开为索引可使用的条目。规范化用于兼容不同来源的数据，不应凭空制造观看事实。
    // 封面链接规范化（5.16.0）：只收 B 站图床的地址，统一 https，末尾挂统一尺寸后缀。
    // 任何不合法的输入都返回空串——调用方据此决定“不加这个字段”，
    // 这样没有封面的记录存出来的结构和 5.15.9 完全一样，不产生空字段。
    //
    // 为什么存带尺寸后缀的地址：列表里几十张图同时加载，原图动辄几百 KB；
    // @320w_180h_1c 拿到的就是 320×180 的 16:9 裁切图，单张只有几十 KB。
    // 报告端要更大的图时，把后缀换掉即可，不需要迁移存储。
    function normalizeCoverUrl(value) {
        if (typeof value !== 'string') return '';
        let url = value.trim();
        if (!url || url.length > CONFIG.COVER_MAX_URL_LENGTH) return '';
        if (url.startsWith('//')) url = `https:${url}`;
        if (!/^https?:\/\//i.test(url)) return '';
        if (!CONFIG.COVER_HOST_PATTERN.test(url)) return '';
        url = url.replace(/^http:\/\//i, 'https://');
        // 先剥掉原有的 @ 尺寸参数，否则会叠成 xxx.jpg@480w_270h@320w_180h_1c。
        url = url.split('@')[0];
        if (!url) return '';
        return `${url}${CONFIG.COVER_THUMB_SUFFIX}`;
    }

    const RecordNormalizer = {
        // 优先用有效时间戳生成标准时间文本；时间戳无效时保留原始文本。
        normalizeWatchTime(ts, original) {
            const n = Number(ts);
            if (Number.isFinite(n) && n > 0) {
                const formatted = TimeTool.formatTimestamp(n);
                if (formatted) return formatted;
            }
            return typeof original === 'string' ? original : '';
        },

        // 快照上限策略：
        //   1. 普通快照按"分钟"去重 —— 同一分钟只保留时间戳最新的一条。
        //      同一分钟内进度本来就会连续变化（轮询/拖条/卡片刷新），
        //      带进度去重会把一次观看拆成多条；播放页轮询、官方历史反复同步、
        //      ep→ss 合并产生的重复快照也都会按分钟收敛。
        //   2. completed 快照（100%看完凭据）固定占 1 个永久名额，绝不参与上面的裁剪。
        //   3. 普通快照保留最新 N-1 条（N = MAX_RECORD_COUNT）。
        keepSnapshotsWithinLimit(snapshots) {
            const list = Array.isArray(snapshots) ? snapshots.filter(s => s && typeof s === 'object') : [];
            const completed = list.filter(s => s.completed === true);
            const ordinary = list.filter(s => s.completed !== true);

            // 普通快照：【仅按分钟】去重，同一分钟只保留时间戳最大（最新）的一条。
            // 后写入的（同分钟则 ts 更大）覆盖先写入的。
            const dedupMap = new Map();
            ordinary
                .slice()
                .sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0))
                .forEach(snap => {
                dedupMap.set(minuteKeyOf(snap.ts), snap);
            });
            const deduped = Array.from(dedupMap.values());

            // completed 永久占 1 个名额（最近的一条）
            const permanent = completed.sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0))[0] || null;
            const recent = deduped
            .sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0))
            .slice(-Math.max(0, CONFIG.MAX_RECORD_COUNT - (permanent ? 1 : 0)));

            const result = permanent ? [...recent, permanent] : recent;
            return result.sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0));
        },

        // 快照写入：官方同步、播放页轮询两条路径的统一实现。
        //   1. 作者等不随单次观看变化的固定数据只存在记录顶层，快照里不重复保存；
        //   2. 进度为 100% 时自动打 completed 标记（官方卡片可能不显式给 completed）；
        //   3. completed 快照顶掉旧的 completed（保持"永久名额"只留最近一条）；
        //   4. 统一走 keepSnapshotsWithinLimit，然后刷新 lastTs / lastProgress。
        appendSnapshot(record, snapshot) {
            if (!Array.isArray(record.snapshots)) record.snapshots = [];
            if (String(snapshot.progress || '') === '100%') snapshot.completed = true;
            if (snapshot.completed === true) {
                record.snapshots = record.snapshots.filter(s => s && s.completed !== true);
            }
            record.snapshots.push(snapshot);
            record.snapshots = this.keepSnapshotsWithinLimit(record.snapshots);
            record.lastTs = Number(snapshot.ts || TimeTool.now());
            record.lastProgress = snapshot.progress || record.lastProgress || '0%';
        },

        // 补齐记录字段、修复数据类型、迁移旧结构并规范快照，是读写记录的统一入口。
        normalize(raw) {
            let rec = LegacyMigration.migrateAny(raw);
            if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;

            // 5.3.0 容器分支：type==='collection' 或带 parts 数组的即合集容器。
            if (rec.type === 'collection' || Array.isArray(rec.parts)) {
                return this.normalizeCollection(rec);
            }

            // 普通视频不写入合集专用字段。只有存在明确的合集/分集结构证据时，才保留这些字段；
            // collectionTitle 单独出现不作为合集证据，避免把普通视频标题误存成“大标题”。
            const hasCollectionStructure = rec.isCollection === true
                || (Number.isFinite(Number(rec.partTotal)) && Number(rec.partTotal) > 1)
                || (Number.isFinite(Number(rec.partNumber)) && Number(rec.partNumber) > 1)
                || (typeof rec.collectionKey === 'string' && !!rec.collectionKey.trim())
                || (typeof rec.smallCollectionTitle === 'string' && !!rec.smallCollectionTitle.trim())
                || (Number.isFinite(Number(rec.collectionOrder)) && Number(rec.collectionOrder) > 0)
                || (Number.isFinite(Number(rec.seasonId)) && Number(rec.seasonId) > 0)
                // 5.15.0：标记过“合集名已确认”的记录本身也是合集证据，否则纠正后的 collectionTitle 会被规范化丢掉。
                || rec.collectionTitleVerified === true;
            const hasValidWatchCount = Number.isFinite(Number(rec.watchCount)) && Number(rec.watchCount) >= 0;
            const normalized = {
                title: typeof rec.title === 'string' ? rec.title : (rec.title == null ? null : String(rec.title)),
                titleSource: rec.titleSource === 'player' || rec.titleSource === 'official' ? rec.titleSource : '',
                lastTs: Number.isFinite(Number(rec.lastTs)) && Number(rec.lastTs) > 0 ? Number(rec.lastTs) : 0,
                lastProgress: typeof rec.lastProgress === 'string' && /^\d{1,3}(?:\.\d+)?%$/.test(rec.lastProgress)
                ? rec.lastProgress : '0%',
                watchCount: hasValidWatchCount ? Math.floor(Number(rec.watchCount)) : 0,
                snapshots: [],
                hasReachedWatchThreshold: rec.hasReachedWatchThreshold === true,
                officialHistorySeen: rec.officialHistorySeen === true,
                // 空记录只做标记，不删除。以后有真实观看数据时会自动变回有效记录。
                emptyRecord: false,
                schemaVersion: 2,
                authorName: typeof rec.authorName === 'string'
                ? rec.authorName
                : (typeof rec.author === 'string' ? rec.author : ''),
                mediaType: typeof rec.mediaType === 'string' && rec.mediaType.trim() ? rec.mediaType.trim() : '视频',
                mediaSubtitle: typeof rec.mediaSubtitle === 'string' ? rec.mediaSubtitle : '',
                mediaTags: Array.isArray(rec.mediaTags)
                ? [...new Set(rec.mediaTags.map(v => String(v || '').trim()).filter(Boolean))]
                : []
            };

            // 封面：只有拿到了合法地址才落字段，没封面时结构不变。
            const cover = normalizeCoverUrl(rec.pic);
            if (cover) normalized.pic = cover;

            // 合集字段按需保存；普通视频的存储对象不携带空的大标题/小标题/分集排序字段。
            if (hasCollectionStructure) {
                const collectionTitle = typeof rec.collectionTitle === 'string' ? rec.collectionTitle.trim() : '';
                const smallCollectionTitle = typeof rec.smallCollectionTitle === 'string' ? rec.smallCollectionTitle.trim() : '';
                const collectionKey = typeof rec.collectionKey === 'string' ? rec.collectionKey.trim() : '';
                const partTitle = typeof rec.partTitle === 'string' ? rec.partTitle.trim() : '';
                const partNumber = Number(rec.partNumber);
                const partTotal = Number(rec.partTotal);
                const collectionOrder = Number(rec.collectionOrder);
                if (collectionTitle) normalized.collectionTitle = collectionTitle;
                // 5.15.0：保留“合集名已确认”的标记，冷库纠错与后续合并都靠它判断要不要再覆盖。
                if (rec.collectionTitleVerified === true) normalized.collectionTitleVerified = true;
                if (smallCollectionTitle) normalized.smallCollectionTitle = smallCollectionTitle;
                if (collectionKey) normalized.collectionKey = collectionKey;
                if (partTitle) normalized.partTitle = partTitle;
                if (Number.isFinite(partNumber) && partNumber > 0) normalized.partNumber = Math.floor(partNumber);
                if (Number.isFinite(partTotal) && partTotal > 0) normalized.partTotal = Math.floor(partTotal);
                if (Number.isFinite(collectionOrder) && collectionOrder > 0) normalized.collectionOrder = Math.floor(collectionOrder);
            }

            // 保留 seasonId：mergeEpIntoSeason 里的 seasonId 匹配依赖它，之前丢失导致永远匹配不上
            const sid = Number(rec.seasonId);
            if (Number.isFinite(sid) && sid > 0) normalized.seasonId = sid;

            if (Array.isArray(rec.snapshots)) {
                normalized.snapshots = rec.snapshots
                    .filter(s => s && typeof s === 'object' && !Array.isArray(s))
                    .map(s => {
                    const tsNum = Number(s.ts);
                    const snapTs = Number.isFinite(tsNum) && tsNum > 0 ? tsNum : 0;
                    const posNum = s.pos === null || s.pos === undefined || s.pos === '' ? null : Number(s.pos);
                    const progress = typeof s.progress === 'string' && /^\d{1,3}(?:\.\d+)?%$/.test(s.progress)
                    ? s.progress : '0%';
                    return {
                        ts: snapTs,
                        pos: posNum !== null && Number.isFinite(posNum) && posNum >= 0 ? posNum : null,
                        progress,
                        watchTimeStr: this.normalizeWatchTime(snapTs, s.watchTimeStr),
                        ...(s.source === 'official' || s.source === 'player' ? { source: s.source } : {}),
                        ...(s.completed === true || progress === '100%' ? { completed: true } : {})
                    };
                });
            }

            normalized.snapshots = this.keepSnapshotsWithinLimit(normalized.snapshots);

            if (!hasValidWatchCount && normalized.snapshots.length) {
                normalized.watchCount = normalized.snapshots.length;
            }
            if (normalized.lastTs <= 0 && normalized.snapshots.length) {
                const newest = normalized.snapshots.reduce((a, b) => Number(a.ts || 0) >= Number(b.ts || 0) ? a : b);
                if (Number(newest.ts) > 0) normalized.lastTs = Number(newest.ts);
            }
            if ((!rec.lastProgress || rec.lastProgress === '0%') && normalized.snapshots.length) {
                const newest = normalized.snapshots.reduce((a, b) => Number(a.ts || 0) >= Number(b.ts || 0) ? a : b);
                normalized.lastProgress = newest.progress || normalized.lastProgress;
            }
            if (!normalized.hasReachedWatchThreshold) {
                normalized.hasReachedWatchThreshold = normalized.snapshots.some(s =>
                                                                                Number.isFinite(s.pos) && s.pos >= CONFIG.SHORT_WATCH_MAX_POS_SEC);
            }
            // 只标记“没有任何观看事实”的旧记录，保留键、标题、作者及合集元数据供后续修复匹配。
            normalized.emptyRecord = normalized.snapshots.length === 0
                && normalized.watchCount <= 0
                && normalized.lastTs <= 0
                && normalized.officialHistorySeen !== true
                && normalized.hasReachedWatchThreshold !== true;
            return normalized;
        },

        // 规范化合集容器（5.3.0）：type==='collection'，parts[] 存分集。
        normalizeCollection(rec) {
            const parts = (Array.isArray(rec.parts) ? rec.parts : [])
                .filter(p => p && typeof p === 'object' && !Array.isArray(p))
                .map(p => this.normalizePart(p, rec));
            const rawTitle = typeof rec.title === 'string' ? rec.title : (typeof rec.collectionTitle === 'string' ? rec.collectionTitle : '');
            const safeTitle = /^(?:undefined|null)$/i.test(rawTitle.trim()) ? '' : rawTitle.trim();
            const container = {
                type: 'collection',
                key: typeof rec.key === 'string' ? rec.key : '',
                title: safeTitle,
                authorName: typeof rec.authorName === 'string' ? rec.authorName : (typeof rec.author === 'string' ? rec.author : ''),
                mediaType: typeof rec.mediaType === 'string' && rec.mediaType.trim() ? rec.mediaType.trim() : '视频',
                collectionKey: typeof rec.collectionKey === 'string' ? rec.collectionKey : '',
                smallCollections: Array.isArray(rec.smallCollections)
                    ? rec.smallCollections.map(sc => ({ title: String(sc?.title || '').trim(), order: Number.isFinite(Number(sc?.order)) && Number(sc.order) >= 0 ? Math.floor(Number(sc.order)) : 0 })).filter(sc => sc.title)
                    : [],
                parts,
                ...(rec.legacyAggregate && typeof rec.legacyAggregate === 'object' ? { legacyAggregate: rec.legacyAggregate } : {}),
                ...(CONTAINER_TITLE_SOURCES.includes(rec.titleSource) ? { titleSource: rec.titleSource } : {}),
                schemaVersion: 4,
                updatedAt: Number.isFinite(Number(rec.updatedAt)) && Number(rec.updatedAt) > 0 ? Number(rec.updatedAt) : 0
            };
            // 容器级封面：季 / 合集在没有分集封面的情况下用它兜底。
            const containerCover = normalizeCoverUrl(rec.pic);
            if (containerCover) container.pic = containerCover;
            return container;
        },

        // 规范化合集容器内的单个分集（parts[] 元素）。
        normalizePart(part, container) {
            const snapshots = (Array.isArray(part.snapshots) ? part.snapshots : [])
                .filter(s => s && typeof s === 'object' && !Array.isArray(s))
                .map(s => {
                    const tsNum = Number(s.ts);
                    const snapTs = Number.isFinite(tsNum) && tsNum > 0 ? tsNum : 0;
                    const posNum = s.pos === null || s.pos === undefined || s.pos === '' ? null : Number(s.pos);
                    const progress = typeof s.progress === 'string' && /^\d{1,3}(?:\.\d+)?%$/.test(s.progress) ? s.progress : '0%';
                    return {
                        ts: snapTs,
                        pos: posNum !== null && Number.isFinite(posNum) && posNum >= 0 ? posNum : null,
                        progress,
                        watchTimeStr: this.normalizeWatchTime(snapTs, s.watchTimeStr),
                        ...(s.source === 'official' || s.source === 'player' ? { source: s.source } : {}),
                        ...(s.completed === true || progress === '100%' ? { completed: true } : {})
                    };
                });
            // 旧格式的分集身份可能落在 episodeKey/key/bvid/bvKey，不能只看 bv；
            // 例如 bv=ssNN、episodeKey=ep181 时，必须以精确 ep 身份为准，避免读错或覆盖另一集。
            const canonicalEpKey = [part.epKey, part.episodeKey, part.key, part.bvid, part.bvKey, part.bv]
                .map(value => String(value || '').trim().toLowerCase())
                .find(value => /^ep\d+$/i.test(value)) || '';
            const rawSmallCollectionTitle = typeof part.smallCollectionTitle === 'string' ? part.smallCollectionTitle.trim() : '';
            const hasValidWatchCount = Number.isFinite(Number(part.watchCount)) && Number(part.watchCount) >= 0;
            const normalized = {
                p: Number.isFinite(Number(part.p)) && Number(part.p) > 0 ? Math.floor(Number(part.p)) : (Number.isFinite(Number(part.partNumber)) && Number(part.partNumber) > 0 ? Math.floor(Number(part.partNumber)) : 0),
                // 与 5.4.5 的实际存储格式一致：番剧/电视剧分集的 bv、epKey 都保留完整 ep 标识；
                // epKey 是分集身份字段，不是独立存储键。整季唯一容器仍是 ssNN。
                bv: canonicalEpKey || (typeof part.bv === 'string' ? part.bv.trim() : ''),
                ...(canonicalEpKey ? { epKey: canonicalEpKey } : {}),
                ...(part.seasonTitleVerified === true ? { seasonTitleVerified: true } : {}),
                ...(Number.isFinite(Number(part.seasonId)) && Number(part.seasonId) > 0 ? { seasonId: Math.floor(Number(part.seasonId)) } : {}),
                ...(typeof part.sectionTitle === 'string' && part.sectionTitle.trim() ? { sectionTitle: part.sectionTitle.trim() } : {}),
                title: (() => { const value = typeof part.title === 'string' ? part.title : (typeof part.partTitle === 'string' ? part.partTitle : ''); return /^(?:undefined|null)$/i.test(value.trim()) ? '' : value; })(),
                partTotal: Number.isFinite(Number(part.partTotal)) && Number(part.partTotal) > 0 ? Math.floor(Number(part.partTotal)) : 0,
                ...(rawSmallCollectionTitle ? { smallCollectionTitle: rawSmallCollectionTitle } : {}),
                ...(Number.isFinite(Number(part.collectionOrder)) && Number(part.collectionOrder) > 0 ? { collectionOrder: Math.floor(Number(part.collectionOrder)) } : {}),
                lastTs: Number.isFinite(Number(part.lastTs)) && Number(part.lastTs) > 0 ? Number(part.lastTs) : 0,
                lastProgress: typeof part.lastProgress === 'string' && /^\d{1,3}(?:\.\d+)?%$/.test(part.lastProgress) ? part.lastProgress : '0%',
                watchCount: hasValidWatchCount ? Math.floor(Number(part.watchCount)) : 0,
                snapshots,
                hasReachedWatchThreshold: part.hasReachedWatchThreshold === true,
                officialHistorySeen: part.officialHistorySeen === true,
                emptyRecord: false
            };
            // 分集封面：番剧每一集封面不同，必须落在分集上，不能只存容器级。
            const partCover = normalizeCoverUrl(part.pic);
            if (partCover) normalized.pic = partCover;
            if (!hasValidWatchCount && normalized.snapshots.length) normalized.watchCount = normalized.snapshots.length;
            if (normalized.lastTs <= 0 && normalized.snapshots.length) {
                const newest = normalized.snapshots.reduce((a, b) => Number(a.ts || 0) >= Number(b.ts || 0) ? a : b);
                if (Number(newest.ts) > 0) normalized.lastTs = Number(newest.ts);
            }
            if ((!part.lastProgress || part.lastProgress === '0%') && normalized.snapshots.length) {
                const newest = normalized.snapshots.reduce((a, b) => Number(a.ts || 0) >= Number(b.ts || 0) ? a : b);
                normalized.lastProgress = newest.progress || normalized.lastProgress;
            }
            if (!normalized.hasReachedWatchThreshold) {
                normalized.hasReachedWatchThreshold = normalized.snapshots.some(s => Number.isFinite(s.pos) && s.pos >= CONFIG.SHORT_WATCH_MAX_POS_SEC);
            }
            normalized.emptyRecord = normalized.snapshots.length === 0
                && normalized.watchCount <= 0
                && normalized.lastTs <= 0
                && normalized.officialHistorySeen !== true
                && normalized.hasReachedWatchThreshold !== true;
            return normalized;
        },

        // 提取列表索引需要的字段，避免索引缓存携带无关数据。
        toIndexRecord(key, raw) {
            const rec = this.normalize(raw);
            if (!rec) return null;
            if (rec.type === 'collection') {
                const allSnapshots = [];
                let lastTs = 0, lastProgress = '0%', watchCount = 0, anyThreshold = false;
                if (rec.legacyAggregate && typeof rec.legacyAggregate === 'object') {
                    const legacy = rec.legacyAggregate;
                    lastTs = Number(legacy.lastTs) || 0;
                    lastProgress = legacy.lastProgress || '0%';
                    watchCount = Math.max(0, Number(legacy.watchCount) || 0);
                    anyThreshold = legacy.hasReachedWatchThreshold === true;
                    if (Array.isArray(legacy.snapshots)) allSnapshots.push(...legacy.snapshots);
                }
                for (const p of rec.parts) {
                    if (Number(p.lastTs) > lastTs) lastTs = Number(p.lastTs);
                    if (p.lastProgress) lastProgress = p.lastProgress;
                    watchCount += Math.max(0, Number(p.watchCount) || 0);
                    anyThreshold = anyThreshold || p.hasReachedWatchThreshold === true;
                    for (const s of p.snapshots) allSnapshots.push(s);
                }
                return {
                    key: rec.key || key,
                    isCollection: true,
                    collectionTitle: rec.title || '',
                    collectionKey: rec.collectionKey || rec.key || key,
                    title: rec.title || '',
                    collectionOrder: 0,
                    partTitle: '',
                    partNumber: 0,
                    partTotal: rec.parts.length,
                    lastProgress,
                    lastTs,
                    watchCount,
                    snapshots: allSnapshots,
                    authorName: rec.authorName,
                    mediaType: rec.mediaType,
                    mediaSubtitle: '',
                    mediaTags: [],
                    parts: rec.parts,
                    hasReachedWatchThreshold: anyThreshold,
                    ...(rec.pic ? { pic: rec.pic } : {})
                };
            }
            return {
                key,
                title: rec.title == null ? '' : String(rec.title),
                collectionTitle: rec.collectionTitle || '',
                smallCollectionTitle: rec.smallCollectionTitle || '',
                collectionOrder: rec.collectionOrder || 0,
                collectionKey: rec.collectionKey || '',
                partTitle: rec.partTitle || '',
                partNumber: rec.partNumber || 0,
                partTotal: rec.partTotal || 0,
                lastProgress: rec.lastProgress,
                lastTs: rec.lastTs,
                watchCount: rec.watchCount,
                snapshots: rec.snapshots,
                authorName: rec.authorName,
                mediaType: rec.mediaType,
                mediaSubtitle: rec.mediaSubtitle,
                mediaTags: rec.mediaTags,
                ...(rec.pic ? { pic: rec.pic } : {})
            };
        },

        // 5.3.0：把存储转成索引条目数组。容器展开成分集条目（key=BV?p=N 或 BV），
        // 单视频返回单条；这样归组/渲染完全复用既有"分集条目 + collectionKey 归组"逻辑。
        expandToIndexItems(key, raw) {
            const rec = this.normalize(raw);
            if (!rec) return [];
            if (rec.type === 'collection') {
                const cKey = rec.key || key;
                const cTitle = rec.title || '';
                const cAuthor = rec.authorName || '';
                const cMedia = rec.mediaType || '视频';
                const cColKey = rec.collectionKey || cKey;
                const total = Math.max(1, rec.parts.length);
                return rec.parts.map(part => {
                    const isBangumiPart = /^ep\d+$/i.test(String(part.bv || part.epKey || ''));
                    const rawPartNumber = Number(part.p) || 0;
                    const p = isBangumiPart ? rawPartNumber : Math.max(1, rawPartNumber || 1);
                    const rawSmallTitle = String(part.smallCollectionTitle || '').trim();
                    // 番剧不应凭 seasonId 虚构季名；电视剧则需要用“第N季”作为 UI 分组名。
                    // 这里仅影响展开后的展示字段，不修改原始 parts 数据。
                    const isSyntheticSeasonTitle = isBangumiPart
                        && /^第\s*(?:\d+|[一二三四五六七八九十百]+)\s*季$/.test(rawSmallTitle);
                    const isTelevisionContainer = /电视剧|television|\btv\b/i.test(String(cMedia || ''));
                    const displaySmallTitle = isSyntheticSeasonTitle && !isTelevisionContainer ? '' : rawSmallTitle;
                    const storedBv = part.bv || cKey;
                    const parsedBv = String(storedBv).match(/^(BV[a-zA-Z0-9]+)(?:\?p=(\d+))?$/i);
                    const baseBv = parsedBv ? parsedBv[1] : storedBv;
                    // 新数据直接从 bv 读取完整键；旧数据若仍是基础 BV，则兼容推导 ?p=N。
                    const isBvMultiPartContainer = /^BV[a-zA-Z0-9]+$/i.test(cKey)
                        && /^BV[a-zA-Z0-9]+$/i.test(baseBv)
                        && baseBv.toUpperCase() === cKey.toUpperCase();
                    const partKey = isBangumiPart ? storedBv : (parsedBv && parsedBv[2] ? storedBv : (isBvMultiPartContainer && p > 1 ? `${baseBv}?p=${p}` : storedBv));
                    return {
                        key: partKey,
                        containerKey: cKey,
                        bvKey: isBangumiPart ? storedBv : baseBv,
                        ...(isBangumiPart ? { isBangumiPart: true, seasonId: part.seasonId || Number(String(cKey).replace(/^ss/i, '')) || 0, sectionTitle: part.sectionTitle || '' } : {}),
                        isCollectionPart: true,
                        collectionKey: cColKey,
                        collectionTitle: cTitle,
                        title: part.title || '',
                        authorName: cAuthor || part.authorName || '',
                        mediaType: cMedia,
                        partTitle: part.title || '',
                        partNumber: p,
                        partTotal: part.partTotal || total,
                        smallCollectionTitle: displaySmallTitle,
                        seasonTitleVerified: part.seasonTitleVerified === true,
                        collectionOrder: part.collectionOrder || 0,
                        lastTs: part.lastTs || 0,
                        lastProgress: part.lastProgress || '0%',
                        watchCount: part.watchCount || 0,
                        snapshots: part.snapshots || [],
                        hasReachedWatchThreshold: part.hasReachedWatchThreshold === true,
                        // 分集自己的封面优先，没有就用容器的（多 P 视频每一 P 共用主封面）。
                        ...(part.pic || rec.pic ? { pic: part.pic || rec.pic } : {})
                    };
                });
            }
            const it = this.toIndexRecord(key, raw);
            return it ? [it] : [];
        }
    };

    // ── 合集去重合并辅助（导入/归并时复用）──────────────────────────────
    // 分集优先按真实身份合并：番剧按 ep；非番剧保持原有按 p 合并行为。
    // 只要任一分集带有 ep 身份，就必须双方 ep 相同才合并，避免同 p 的不同番剧分集被吞并。
    // 快照按签名去重，观看次数取大、最近时间取新；非空元信息保留，不丢弃不同身份的分集。
    // 【模块 M10 · 存储层：合并两个容器记录】
    function mergeLegacyAggregates(...values) {
        const aggregates = values.filter(value => value && typeof value === 'object' && !Array.isArray(value));
        if (!aggregates.length) return null;

        const snapshots = new Map();
        aggregates.forEach(aggregate => {
            (Array.isArray(aggregate.snapshots) ? aggregate.snapshots : []).forEach(snap => {
                if (!snap || typeof snap !== 'object') return;
                const sig = `${Number(snap.ts) || 0}|${snap.pos == null ? '' : Number(snap.pos)}|${String(snap.progress || '')}|${snap.completed === true ? 1 : 0}`;
                const previous = snapshots.get(sig);
                if (!previous || String(snap.watchTimeStr || '').length > String(previous.watchTimeStr || '').length) {
                    snapshots.set(sig, { ...snap });
                }
            });
        });

        const allSnapshots = [...snapshots.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0));
        const latest = aggregates.reduce((best, aggregate) =>
            Number(aggregate.lastTs || 0) > Number(best?.lastTs || 0) ? aggregate : best, null);
        return {
            title: aggregates.find(aggregate => String(aggregate.title || '').trim())?.title || '',
            watchCount: Math.max(...aggregates.map(aggregate => Number(aggregate.watchCount) || 0), allSnapshots.length),
            lastTs: Math.max(...aggregates.map(aggregate => Number(aggregate.lastTs) || 0)),
            lastProgress: latest?.lastProgress || aggregates.find(aggregate => aggregate.lastProgress)?.lastProgress || '0%',
            snapshots: RecordNormalizer.keepSnapshotsWithinLimit(allSnapshots),
            hasReachedWatchThreshold: aggregates.some(aggregate => aggregate.hasReachedWatchThreshold === true)
        };
    }

    function seasonContainerFromFlatRecord(key, record) {
        const seasonId = Number(String(key).replace(/^ss/i, '')) || 0;
        const hasViewingFacts = (Array.isArray(record.snapshots) && record.snapshots.length > 0)
            || Number(record.watchCount) > 0 || Number(record.lastTs) > 0
            || record.hasReachedWatchThreshold === true || record.officialHistorySeen === true;
        const aggregate = hasViewingFacts ? mergeLegacyAggregates({
            title: record.title || '',
            watchCount: Number(record.watchCount) || 0,
            lastTs: Number(record.lastTs) || 0,
            lastProgress: record.lastProgress || '0%',
            snapshots: Array.isArray(record.snapshots) ? record.snapshots : [],
            hasReachedWatchThreshold: record.hasReachedWatchThreshold === true
        }) : null;
        return RecordNormalizer.normalize({
            type: 'collection',
            key,
            title: record.title || record.collectionTitle || '',
            authorName: record.authorName || '',
            mediaType: record.mediaType && record.mediaType !== '视频' ? record.mediaType : '番剧',
            collectionKey: record.collectionKey || `season:${seasonId || key}`,
            parts: [],
            ...(aggregate ? { legacyAggregate: aggregate } : {}),
            schemaVersion: 4
        });
    }

    // 合集标题的来源等级（5.14.0 起）：只有更可信的来源才能改写已有标题。
    // video：分集名/视频名/官方历史标题，最低，只能填空；
    // official：官方接口给出的季名/系列名；collection：播放页合集框 title 属性、合集页扫描到的真合集名。
    const CONTAINER_TITLE_SOURCES = ['video', 'official', 'collection'];
    const CONTAINER_TITLE_RANK = { video: 1, official: 2, collection: 3 };
    // 已有非空标题但没有来源标记的老数据按 official 对待：分集标题压不过它，官方/合集名仍能纠正它。
    const containerTitleRank = container => !String(container?.title || '').trim()
        ? 0
        : (CONTAINER_TITLE_RANK[container?.titleSource] || CONTAINER_TITLE_RANK.official);
    function applyContainerTitle(container, title, source) {
        const incoming = String(title || '').replace(/\s+/g, ' ').trim();
        if (!container || !incoming) return false;
        const level = CONTAINER_TITLE_RANK[source] || CONTAINER_TITLE_RANK.video;
        if (level < containerTitleRank(container)) return false;
        if (String(container.title || '').trim() === incoming && CONTAINER_TITLE_SOURCES.includes(source)) {
            container.titleSource = source;
            return false;
        }
        container.title = incoming;
        container.titleSource = CONTAINER_TITLE_SOURCES.includes(source) ? source : 'video';
        return true;
    }

    // 合并两个容器时选标题：等级优先（高等级胜低等级），同级再按 updatedAt 取更晚写入的那条，
    // 都没有就保留 target。这样冷库→热层、主存迁移、导入合并都不会把合集名换成低等级的分集名。
    function pickContainerTitle(target, incoming) {
        const rankOf = container => !String(container?.title || '').trim() ? 0 : containerTitleRank(container);
        const tRank = rankOf(target);
        const iRank = rankOf(incoming);
        if (!iRank) return { title: target.title || '', titleSource: target.titleSource };
        if (!tRank) return { title: incoming.title || '', titleSource: incoming.titleSource };
        if (iRank > tRank) return { title: incoming.title || '', titleSource: incoming.titleSource };
        if (iRank < tRank) return { title: target.title || '', titleSource: target.titleSource };
        const tUpdated = Number(target.updatedAt) || 0;
        const iUpdated = Number(incoming.updatedAt) || 0;
        return iUpdated > tUpdated
            ? { title: incoming.title || '', titleSource: incoming.titleSource }
            : { title: target.title || '', titleSource: target.titleSource };
    }

    // 合集内分集标题自检（5.15.1 起）：某些写入路径把合集名塞进了分集的 title，
    // 面板展开就看到“第1集 / 同一个合集名”这样重复错名。判定与修复都很保守：
    // - 只有同时存在“和合集名不一样”的正常分集，才认为等于合集名的那几条是污染（单集合集不误伤）；
    // - 修复值优先分集自己的 smallCollectionTitle（小合集/分P名），否则用“第N集”；
    // - 拿不到 N 就跳过，绝不把空标题或合集名再写回去。
    function repairCollectionPartTitles(container) {
        if (!container || container.type !== 'collection') return false;
        const collectionName = String(container.title || '').replace(/\s+/g, ' ').trim();
        if (!collectionName) return false;
        const parts = Array.isArray(container.parts) ? container.parts : [];
        const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
        const isPolluted = part => clean(part?.title) === collectionName;
        const hasNormalSample = parts.some(part => clean(part?.title) && !isPolluted(part));
        if (!hasNormalSample) return false;
        let changed = false;
        for (const part of parts) {
            if (!isPolluted(part)) continue;
            const small = clean(part.smallCollectionTitle);
            const pageNumber = Number(part.p) > 0 ? Number(part.p) : 0;
            const replacement = small && small !== collectionName
                ? small
                : (pageNumber ? `第${pageNumber}集` : '');
            if (!replacement || clean(part.title) === replacement) continue;
            part.title = replacement;
            changed = true;
        }
        return changed;
    }

    // 同 collectionKey 下的容器标题对齐（5.15.2 起）：跨 BV 合集会被拆成多个容器（每个 BV 一个），
    // 靠 collectionKey 归组显示。若其中某个容器的标题其实是“它唯一分集的视频名”，而另一个容器的
    // 标题不是自己分集的标题（说明那才是合集级名称），就用后者统一前者。
    // 候选不止一个或同组没有“视频名型”容器时不猜，返回 null。
    // 容器标题等于它唯一分集的标题，说明这个标题其实是视频名，不是合集名。
    function isVideoLikeContainer(item) {
        const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
        const parts = Array.isArray(item?.parts) ? item.parts : [];
        const titles = parts.map(part => clean(part?.title)).filter(Boolean);
        if (titles.length !== 1) return false;
        return titles[0] === clean(item?.title);
    }

    function resolveSiblingCollectionTitle(containers) {
        const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
        const items = (Array.isArray(containers) ? containers : [])
            .filter(item => item && item.type === 'collection' && clean(item.title));
        if (items.length < 2) return null;
        const videoLike = items.filter(isVideoLikeContainer);
        const nameLike = items.filter(item => !videoLike.includes(item));
        if (!videoLike.length) return null;
        // 候选名：来自“非视频名型”容器的标题，以及记录里旧字段 collectionTitle（有些老数据标题被视频名覆盖、
        // 但 collectionTitle 仍留着合集名，normalize 只留 title 会把这条线索丢掉）。
        const candidates = new Set();
        for (const item of nameLike) candidates.add(clean(item.title));
        for (const item of items) {
            const alt = clean(item.altTitle);
            if (alt) candidates.add(alt);
        }
        // 兜底：整组都是“视频名型”，但其中有容器的标题短、且不像视频名（如“完整版”“第X季”），
        // 就把它当合集名候选。只认唯一一个，且必须与该容器自己的分集标题不同，避免拿视频名当合集名。
        if (!candidates.size) {
            for (const item of items) {
                const title = clean(item.title);
                const parts = Array.isArray(item.parts) ? item.parts : [];
                const partTitles = parts.map(part => clean(part?.title)).filter(Boolean);
                if (!title || title.length > 12) continue;
                if (/[《》【】\[\]！!?？|~～]/.test(title)) continue;
                if (partTitles.length === 1 && partTitles[0] === title) continue;
                candidates.add(title);
            }
        }
        if (candidates.size !== 1) return null;
        return { title: [...candidates][0], targets: videoLike.map(item => String(item.key || '')) };
    }

    // 按 collectionKey 把容器分组；冷库和热层的容器放在一起分，才能凑出“同一合集被拆到两层”的情况。
    function groupContainersByCollectionKey(containers) {
        const groups = new Map();
        for (const item of Array.isArray(containers) ? containers : []) {
            const key = String(item?.collectionKey || '').trim();
            if (!key) continue;
            const bucket = groups.get(key) || [];
            bucket.push(item);
            groups.set(key, bucket);
        }
        return groups;
    }

    function mergeContainers(target, incoming) {
        const picked = pickContainerTitle(target, incoming);
        const mergedTitle = picked.title;
        const mergedTitleSource = picked.titleSource;
        const out = {
            type: 'collection',
            key: target.key || incoming.key || '',
            title: mergedTitle,
            ...(CONTAINER_TITLE_SOURCES.includes(mergedTitleSource) ? { titleSource: mergedTitleSource } : {}),
            authorName: target.authorName || incoming.authorName || '',
            mediaType: target.mediaType && target.mediaType !== '视频' ? target.mediaType : (incoming.mediaType || '视频'),
            collectionKey: target.collectionKey || incoming.collectionKey || '',
            smallCollections: [...(target.smallCollections || []), ...(incoming.smallCollections || [])],
            parts: (target.parts || []).map(p => ({ ...p, snapshots: [...(p.snapshots || [])] })),
            ...((target.legacyAggregate || incoming.legacyAggregate)
                ? { legacyAggregate: mergeLegacyAggregates(target.legacyAggregate, incoming.legacyAggregate) }
                : {}),
            schemaVersion: 4
        };
        const episodeIdentity = part => [part.epKey, part.episodeKey, part.key, part.bvid, part.bvKey, part.bv]
            .map(value => String(value || '').trim().toLowerCase())
            .find(value => /^ep\d+$/i.test(value)) || '';
        const bvIdentity = part => {
            const value = [part.bv, part.bvid, part.bvKey, part.key]
                .map(candidate => String(candidate || '').trim())
                .find(candidate => /^BV[a-zA-Z0-9]+(?:\?p=\d+)?$/i.test(candidate));
            if (!value) return '';
            const match = value.match(/^(BV[a-zA-Z0-9]+)(?:\?p=(\d+))?$/i);
            return `${match[1].toLowerCase()}?p=${Number(match[2]) || Number(part.p) || 1}`;
        };
        const findMatchingPart = candidate => {
            const candidateEpisode = episodeIdentity(candidate);
            const candidateBv = bvIdentity(candidate);
            return out.parts.find(part => {
                const existingEpisode = episodeIdentity(part);
                if (candidateEpisode || existingEpisode) return !!candidateEpisode && candidateEpisode === existingEpisode;
                const existingBv = bvIdentity(part);
                // 序号只是排序线索，不是跨 BV 合集的分集身份。
                if (candidateBv || existingBv) return !!candidateBv && candidateBv === existingBv;
                return Number(candidate.p) > 0 && Number(candidate.p) === Number(part.p);
            }) || null;
        };
        for (const incPart of (incoming.parts || [])) {
            const exist = findMatchingPart(incPart);
            if (!exist) {
                out.parts.push({ ...incPart, snapshots: [...(incPart.snapshots || [])] });
                continue;
            }
            const snapMap = new Map();
            for (const s of [...(exist.snapshots || []), ...(incPart.snapshots || [])]) {
                if (!s || typeof s !== 'object') continue;
                const sig = `${Number(s.ts) || 0}|${s.pos == null ? '' : Number(s.pos)}|${String(s.progress || '')}|${s.completed === true ? 1 : 0}`;
                const old = snapMap.get(sig);
                if (!old || String(s.watchTimeStr || '').length > String(old.watchTimeStr || '').length) snapMap.set(sig, s);
            }
            exist.snapshots = RecordNormalizer.keepSnapshotsWithinLimit([...snapMap.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0)));
            exist.watchCount = Math.max(Number(exist.watchCount) || 0, Number(incPart.watchCount) || 0, exist.snapshots.length);
            if (incPart.title && !exist.title) exist.title = incPart.title;
            if (incPart.bv && /^ep\d+$/i.test(String(incPart.bv)) && !/^ep\d+$/i.test(String(exist.bv || ''))) exist.bv = incPart.bv;
            if (incPart.epKey && !exist.epKey) exist.epKey = incPart.epKey;
            if (incPart.seasonId && !exist.seasonId) exist.seasonId = incPart.seasonId;
            if (incPart.sectionTitle && !exist.sectionTitle) exist.sectionTitle = incPart.sectionTitle;
            if (Number(incPart.lastTs || 0) > Number(exist.lastTs || 0)) {
                exist.lastTs = Number(incPart.lastTs);
                exist.lastProgress = incPart.lastProgress || exist.lastProgress;
            }
            exist.partTotal = Math.max(Number(exist.partTotal) || 0, Number(incPart.partTotal) || 0);
            exist.hasReachedWatchThreshold = exist.hasReachedWatchThreshold === true || incPart.hasReachedWatchThreshold === true;
            exist.officialHistorySeen = exist.officialHistorySeen === true || incPart.officialHistorySeen === true;
            if (incPart.smallCollectionTitle && !exist.smallCollectionTitle) exist.smallCollectionTitle = incPart.smallCollectionTitle;
        }
        out.parts.sort((a, b) => (Number(a.p) || 0) - (Number(b.p) || 0));
        return out;
    }

    // 扁平合集分集只能凭完整 BV + 分 P 身份归并；序号 p 不能识别跨 BV 视频。
    function collectionPartIdentity(rawKey, part = {}) {
        const match = String(rawKey || '').trim().match(/^(BV[a-zA-Z0-9]+)(?:\?p=(\d+))?$/i);
        if (!match) return '';
        const page = Number(match[2]) || Number(part.p) || Number(part.partNumber) || 1;
        return `${match[1].toLowerCase()}?p=${page}`;
    }

    // 在本地已有容器里找可与 incoming 合并的目标：
    //  1) 去掉 ?p= 后 BV 相同 → 必为同一合集；
    //  2) 标题相同且作者相同 → 必为同一合集；
    // 都不满足返回 null（先当独立/扁平，等播放页读到合集信息再归并）。
    // 【模块 M11 · 存储层：为待合并记录寻找本地容器】
    // 根据 incoming 的身份信息，在本地已有记录中寻找可能承载该记录的容器。
    // 此处用于迁移/修复阶段的归属判断；不能仅凭标题相似就把不同视频或不同番剧季合并。
    function findLocalContainerToMerge(incoming, incomingKey = '') {
        const sourceKey = String(incomingKey || incoming.key || '');
        // 番剧每季都有独立 ss 身份；不得用系列标题/作者把不同季并到一起。
        if (RecordKey.isSeasonKey(sourceKey)) return null;
        const incomingBv = (incoming.key || '').match(/^(BV[a-zA-Z0-9]+)/i)?.[1] || '';
        const incomingTitle = String(incoming.title || '').trim();
        const incomingAuthor = String(incoming.authorName || '').trim();
        for (const k of GM_listValues()) {
            if (RecordKey.isSeasonKey(k)) continue;
            const rec = RecordNormalizer.normalize(GM_getValue(k, null));
            if (!rec || rec.type !== 'collection') continue;
            const incomingGroup = String(incoming.collectionKey || '').trim();
            const localGroup = String(rec.collectionKey || '').trim();
            if (incomingGroup && localGroup && incomingGroup === localGroup) return { key: k, container: rec };
            // 不同的稳定合集键不能仅靠同标题/作者或相同 BV 推断为同一容器。
            if (incomingGroup && localGroup && incomingGroup !== localGroup) continue;
            if (incomingBv) {
                const localBv = (rec.key || '').match(/^(BV[a-zA-Z0-9]+)/i)?.[1] || '';
                if (localBv && localBv.toLowerCase() === incomingBv.toLowerCase()) return { key: k, container: rec };
            }
            if (incomingTitle && incomingAuthor
                && String(rec.title || '').trim() === incomingTitle
                && String(rec.authorName || '').trim() === incomingAuthor) {
                return { key: k, container: rec };
            }
        }
        return null;
    }

    // ── 历史视图索引：全量记录的有序镜像，后台分批构建 + 防抖落盘，供面板快速渲染 ──
    // 【模块 M12 · 索引层：历史视图索引与最近快照缓存】
    // 原始记录存储是观看数据的事实来源；本模块维护可重建的排序/搜索索引，并另存容量受限的最近快照缓存。
    // 列表首屏可优先读取小缓存，完整索引则在需要时重建或刷新。索引与缓存都属于派生数据，
    // 即使丢失也应能从原始记录重新生成，不应反过来覆盖原始观看记录。
    const HistoryViewIndex = {
        _index: null,
        _ready: false,
        _building: false,
        _generation: 0,
        _saveTimer: null,
        _refreshTimer: null,
        _refreshIdleId: null,
        _pendingChanges: new Map(),
        // 自上次重建以来发生过变更的记录键：热池据此【只并入这些键】，
        // 因此面板级快照列表的维护代价与本地总记录数无关。
        _dirtyKeys: new Set(),
        _recentCacheMemory: null,
        _recentCacheLoaded: false,
        _recentCacheSaveTimer: null,
        // 官方历史页每次整页加载后，固定首次读取到的前 N 条 official 候选；player 桶仍实时维护。
        _pageOfficialSnapshots: null,
        _ensureAfterPaintScheduled: false,

        // 快照来源分桶：只认显式的 official / player，其余一律 unknown。
        // 改前：source 缺失（旧格式迁移、直播页写入）会被默认判成 player，
        // 于是"自动获取那 N 条"里混进无出处快照，池一满就顶掉真正的新 player 候选。
        // 改后：unknown 不入热池；写入路径已在源头补齐 source，存量 unknown 会随
        // 下一次 _pruneHotPool / 同步自然淘汰，无需手动清库。
        _sourceBucket(snap) {
            const src = snap && snap.source;
            if (src === 'official') return 'official';
            if (src === 'player') return 'player';
            return 'unknown';
        },

        _isOfficialHistoryPage() {
            return location.pathname === '/history' || location.pathname.startsWith('/history/');
        },

        // 首次官方同步读满 N 张卡片后，只固定这些卡片对应的 official 快照；本页后续同步照常写历史。
        pinOfficialSnapshotsFromHistoryCards(cardDataList, nowTs = TimeTool.now()) {
            if (!this._isOfficialHistoryPage() || Array.isArray(this._pageOfficialSnapshots)) return false;
            const count = Math.max(1, Math.min(CONFIG.RECENT_SNAPSHOT_MAX,
                Math.floor(Number(CONFIG.RECENT_SNAPSHOT_COUNT) || 1)));
            if (!Array.isArray(cardDataList) || cardDataList.length < count) return false;

            const firstCards = cardDataList.slice(0, count);
            const parsedTimes = firstCards.map(data => TimeTool.parseWatchTime(data?.dateText, nowTs));
            // 未成功读出前 N 张卡片的时间时不冻结；后续同步仍可重试。
            if (parsedTimes.some(parsed => !parsed.valid || !parsed.ts)) return false;

            const pinned = [];
            for (let i = 0; i < firstCards.length; i++) {
                const data = firstCards[i];
                const ident = data?.ident;
                if (!ident?.key) continue;
                const record = RecordStore.readSyncRecord(ident.key)?.flat;
                if (!record || !Array.isArray(record.snapshots)) continue;
                const targetMinute = minuteKeyOf(parsedTimes[i].ts);
                const snapshot = record.snapshots
                    .filter(snap => snap?.source === 'official' && minuteKeyOf(snap.ts) === targetMinute)
                    .sort((a, b) => Math.abs(Number(a.ts || 0) - parsedTimes[i].ts) - Math.abs(Number(b.ts || 0) - parsedTimes[i].ts))[0];
                if (!snapshot) continue;
                pinned.push({
                    ...snapshot,
                    bvKey: ident.key,
                    title: record.title || data.title || '',
                    authorName: record.authorName || data.authorName || '',
                    watchCount: Number(record.watchCount) || 0,
                    mediaType: record.mediaType || data.mediaType || '',
                    mediaSubtitle: record.mediaSubtitle || data.subtitle || '',
                    mediaTags: Array.isArray(record.mediaTags) ? record.mediaTags : (data.mediaTags || [])
                });
            }
            pinned.sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0));
            this._pageOfficialSnapshots = pinned;
            return true;
        },

        // 把 keys 对应的记录快照插入有序数组 latest（按 ts 降序，最多 maxCount 条）。
        // _collectLatestSnapshots（全量）和 _mergeSnapshotsIntoLatest（增量）都走这里。
        // sourceFilter 非空时只收该来源桶的快照，供热池分来源使用。
        _insertSnapshots(latest, keys, itemsByKey, limit, sourceFilter = null) {
            const maxCount = Math.max(1, Math.min(CONFIG.RECENT_SNAPSHOT_MAX, Number(limit) || 5));
            for (const key of keys) {
                const it = itemsByKey[key];
                if (!it) continue;
                for (const snap of (Array.isArray(it.snapshots) ? it.snapshots : [])) {
                    if (sourceFilter && this._sourceBucket(snap) !== sourceFilter) continue;
                    const candidate = {
                        ...snap,
                        bvKey: it.key,
                        title: it.title,
                        authorName: it.authorName || '',
                        watchCount: it.watchCount,
                        mediaType: it.mediaType || '',
                        mediaTags: it.mediaTags || [],
                        mediaSubtitle: it.mediaSubtitle || ''
                    };
                    const ts = Number(candidate.ts || 0);
                    let insertAt = latest.findIndex(item => ts > Number(item.ts || 0));
                    if (insertAt < 0) insertAt = latest.length;
                    if (insertAt < maxCount) {
                        latest.splice(insertAt, 0, candidate);
                        if (latest.length > maxCount) latest.pop();
                    }
                }
            }
        },

        // 从全部记录中汇总最近的 N 条快照。
        _collectLatestSnapshots(itemsByKey, limit = CONFIG.RECENT_SNAPSHOT_COUNT) {
            const latest = [];
            this._insertSnapshots(latest, Object.keys(itemsByKey), itemsByKey, limit);
            return latest;
        },

        // 只把新变更记录的快照并入最近快照列表，供增量更新使用。
        _mergeSnapshotsIntoLatest(latest, itemsByKey, newKeys, limit) {
            this._insertSnapshots(latest, newKeys, itemsByKey, limit);
        },

        // ── 最近快照热池 ──
        // 结构：{ player: [...], official: [...] }，两桶各自按 ts 降序、各限 N 条
        // （N = RECENT_SNAPSHOT_COUNT），因此候选总量恒为 2N，与本地历史条数无关。
        //   player  桶：播放页 / 直播页自动写入的快照（自动获取那一批）；
        //   official桶：官方历史页同步进来的快照（视频页同步加载那一批）。
        // 因为容量恒定，全量重建和增量并入的单条代价都只是 O(池容量)，
        // 与本地总记录数无关，所以打开面板时不会因为数据总量大而卡顿。
        _emptyHotPool() {
            return { player: [], official: [] };
        },

        // 全量汇总两桶热池（后台分批构建结束时使用）。
        _collectHotSnapshots(itemsByKey, perSourceLimit = CONFIG.RECENT_SNAPSHOT_COUNT) {
            const hot = this._emptyHotPool();
            const keys = Object.keys(itemsByKey);
            this._insertSnapshots(hot.player, keys, itemsByKey, perSourceLimit, 'player');
            this._insertSnapshots(hot.official, keys, itemsByKey, perSourceLimit, 'official');
            return hot;
        },

        // 增量并入：只处理本次变更的 keys，单次代价 = 池容量 + 该记录快照条数，
        // 与本地总记录数无关。变更记录的旧条目先整条摘掉再重插，
        // 保证同一条快照不会因反复同步在池里重复堆积。
        _mergeSnapshotsIntoHot(hot, itemsByKey, newKeys, perSourceLimit = CONFIG.RECENT_SNAPSHOT_COUNT) {
            if (!hot || !Array.isArray(hot.player) || !Array.isArray(hot.official)) return;
            const touched = new Set(newKeys.map(k => String(k)));
            const keep = list => list.filter(entry => !touched.has(String(entry.bvKey)));
            hot.player = keep(hot.player);
            hot.official = keep(hot.official);
            this._insertSnapshots(hot.player, newKeys, itemsByKey, perSourceLimit, 'player');
            this._insertSnapshots(hot.official, newKeys, itemsByKey, perSourceLimit, 'official');
        },

        // 清理池中已失效的条目：记录被删、或该分钟快照已不在记录里（清理/重置等）。
        _pruneHotPool(hot, itemsByKey, perSourceLimit = CONFIG.RECENT_SNAPSHOT_COUNT) {
            // 桶内本就按 ts 降序，剪枝后截到 N 条：N 调小时旧池会随之收敛
            const cap = Math.max(1, Number(perSourceLimit) || CONFIG.RECENT_SNAPSHOT_COUNT);
            const alive = list => (Array.isArray(list) ? list : []).filter(entry => {
                // 清理旧缓存中缺少来源标记的快照，避免错误归入自动采集来源。
                // 在下一次重建时一次性清出，之后由带 source 的新快照填回。
                if (this._sourceBucket(entry) === 'unknown') return false;
                const it = itemsByKey[entry.bvKey];
                if (!it) return false;
                const mk = minuteKeyOf(entry.ts);
                return (Array.isArray(it.snapshots) ? it.snapshots : [])
                    .some(s => minuteKeyOf(s.ts) === mk);
            }).slice(0, cap);
            return { player: alive(hot && hot.player), official: alive(hot && hot.official) };
        },

        // 来源配额比例（夹在允许区间内，非法值回退 0.5）。
        _quotaRatio() {
            const raw = Number(CONFIG.RECENT_SNAPSHOT_PLAYER_QUOTA);
            if (!Number.isFinite(raw)) return 0.5;
            const min = Number(CONFIG.RECENT_SNAPSHOT_QUOTA_MIN) || 0;
            const max = Number.isFinite(Number(CONFIG.RECENT_SNAPSHOT_QUOTA_MAX))
            ? Number(CONFIG.RECENT_SNAPSHOT_QUOTA_MAX) : 1;
            return Math.max(min, Math.min(max, raw));
        },

        // 从独立的小缓存读取最近快照。该缓存不包含 itemsByKey / sortedKeys，体积只随 N 增长。
        _readRecentCache() {
            if (this._recentCacheLoaded) return this._recentCacheMemory;
            this._recentCacheLoaded = true;
            try {
                const saved = GM_getValue(RECENT_SNAPSHOT_CACHE_KEY, null);
                if (saved && saved.version === 1
                    && saved.hotSnapshots
                    && Array.isArray(saved.hotSnapshots.player)
                    && Array.isArray(saved.hotSnapshots.official)
                    && Array.isArray(saved.latestSnapshots)) {
                    // 缓存可能是旧设置留下的较大池；页面读取时按当前可调数量裁到前 N，
                    // 同一标签页后续渲染直接复用内存，不再反复读取 GM 存储。
                    const count = Math.max(1, Math.min(CONFIG.RECENT_SNAPSHOT_MAX,
                        Math.floor(Number(CONFIG.RECENT_SNAPSHOT_COUNT) || 1)));
                    const byNewest = (a, b) => Number(b?.ts || 0) - Number(a?.ts || 0);
                    this._recentCacheMemory = {
                        ...saved,
                        count,
                        hotSnapshots: {
                            player: saved.hotSnapshots.player.filter(entry => RecordKey.isRecordKey(entry?.bvKey)).sort(byNewest).slice(0, count),
                            official: saved.hotSnapshots.official.filter(entry => RecordKey.isRecordKey(entry?.bvKey)).sort(byNewest).slice(0, count)
                        },
                        latestSnapshots: saved.latestSnapshots.filter(entry => RecordKey.isRecordKey(entry?.bvKey)).sort(byNewest).slice(0, count)
                    };
                }
            } catch (err) {
                console.warn('[Bilibili History] 读取最近快照缓存失败：', err);
            }
            return this._recentCacheMemory;
        },

        // 只把最近快照相关字段写入独立缓存，不复制整份历史索引。
        _makeRecentCache(index) {
            if (!index || !index.hotSnapshots) return null;
            return {
                version: 1,
                indexVersion: HISTORY_VIEW_INDEX_VERSION,
                count: CONFIG.RECENT_SNAPSHOT_COUNT,
                hotSnapshots: index.hotSnapshots,
                latestSnapshots: Array.isArray(index.latestSnapshots) ? index.latestSnapshots : [],
                savedAt: Date.now(),
                building: index.building === true
            };
        },

        // 后台重建期间也定时保存小缓存，让首次安装的最近记录尽早可用；写入做防抖。
        _scheduleRecentCacheSave() {
            if (this._recentCacheSaveTimer) clearTimeout(this._recentCacheSaveTimer);
            this._recentCacheSaveTimer = setTimeout(() => {
                this._recentCacheSaveTimer = null;
                const cache = this._makeRecentCache(this._index);
                if (!cache) return;
                try {
                    GM_setValue(RECENT_SNAPSHOT_CACHE_KEY, cache);
                    this._recentCacheMemory = cache;
                    this._recentCacheLoaded = true;
                } catch (err) {
                    console.warn('[Bilibili History] 保存最近快照缓存失败：', err);
                }
            }, 350);
        },

        // 首屏先显示独立缓存，再延后读取完整索引，避免大索引读取阻塞最近记录的首次绘制。
        _ensureAfterRecentPaint(listDom, variant) {
            if (this._ensureAfterPaintScheduled) return;
            this._ensureAfterPaintScheduled = true;
            setTimeout(() => {
                this._ensureAfterPaintScheduled = false;
                if (!listDom || !listDom.isConnected) return;
                const index = this.ensure();
                if (this._ready && !this._building) {
                    const inputId = variant === 'history-page' ? 'bvh-hp-search' : 'bvh-history-search';
                    const input = document.getElementById(inputId);
                    HistoryListRenderer.renderInto(listDom, input ? input.value : '', variant);
                }
                // 若索引需要后台重建，重建批次会自行刷新已打开的面板。
            }, 50);
        },

        // 面板显示取用：从两桶（各 N 条，合计 2N 候选）里选出 N 条展示。
        // player 先满足 ceil(N * quota) 的最低名额；剩余名额从两桶未选候选中按时间补齐。
        // quota 为 0 时不锁定任何来源，全部名额都按时间从两桶中选取。
        // 选完再按 ts 降序排一次，保证面板呈现仍是"最近的在上"。
        // 同一视频在 RECENT_SNAPSHOT_DEDUP_WINDOW_MS 窗口内的多条快照算同一次观看，只占 1 格；
        // 用窗口而非整分钟，是因为官方 ts 被截断到分钟、播放页是秒级，二者可能差到 59 秒。
        // 热池不足 limit 时用 latestSnapshots 兜底补齐（兼容升级前索引 / 只有官方来源的早期数据）。
        recentDisplaySnapshots(limit = CONFIG.RECENT_SNAPSHOT_COUNT, sourceIndex = null) {
            // 不调用 ensure()：这里必须只读内存或小缓存，不能为了最近 N 条触发整份索引加载。
            const index = sourceIndex || (this._index && this._index.hotSnapshots ? this._index : this._readRecentCache());
            if (!index) return [];
            const maxCount = Math.max(1, Number(limit) || CONFIG.RECENT_SNAPSHOT_COUNT);
            const windowMs = Number(CONFIG.RECENT_SNAPSHOT_DEDUP_WINDOW_MS) || 60 * 1000;
            const picked = [];

            const isSameView = snap => {
                const ts = Number(snap.ts || 0);
                const key = String(snap.bvKey);
                return picked.some(item => String(item.bvKey) === key
                                   && Math.abs(Number(item.ts || 0) - ts) < windowMs);
            };
            const push = snap => {
                if (!snap || !snap.bvKey) return false;
                if (isSameView(snap)) return false;
                picked.push(snap);
                return true;
            };
            const sortByTs = () => picked.sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0));

            const hot = index.hotSnapshots;
            const playerList = hot && Array.isArray(hot.player) ? hot.player : [];
            const pinnedOfficial = this._isOfficialHistoryPage() && Array.isArray(this._pageOfficialSnapshots);
            const officialList = pinnedOfficial
                ? this._pageOfficialSnapshots
                : hot && Array.isArray(hot.official) ? hot.official : [];

            // 先满足 player 的最低名额。去重命中也要前进指针，否则会原地打转。
            const playerQuota = Math.ceil(maxCount * this._quotaRatio());
            let i = 0;
            let playerTaken = 0;
            while (i < playerList.length && playerTaken < playerQuota && picked.length < maxCount) {
                if (push(playerList[i])) playerTaken++;
                i++;
            }

            // 剩余展示位不预留给某个来源，按时间从两桶候选中全局补齐。
            const remaining = playerList.slice(i).concat(officialList)
                .sort((a, b) => Number(b?.ts || 0) - Number(a?.ts || 0));
            for (const snap of remaining) {
                if (picked.length >= maxCount) break;
                push(snap);
            }

            sortByTs();

            // 兜底：热池没攒够（刚升级 / 记录很少）时，用常驻最近快照列表补位
            if (!pinnedOfficial && picked.length < maxCount && Array.isArray(index.latestSnapshots)) {
                for (const snap of index.latestSnapshots) {
                    if (picked.length >= maxCount) break;
                    push(snap);
                }
                sortByTs();
            }
            return picked.slice(0, maxCount);
        },

        // 重建观看次数排序和最近快照列表，并按需安排索引保存。
        // hotHint：后台分批构建已经增量攒好的热池，直接沿用即可。
        _rebuild(itemsByKey, shouldSave = true, hotHint = null) {
            const items = Object.values(itemsByKey);
            items.sort((a, b) => {
                const countDiff = Number(b.watchCount || 0) - Number(a.watchCount || 0);
                return countDiff || Number(b.lastTs || 0) - Number(a.lastTs || 0);
            });

            const latestSnapshots = this._collectLatestSnapshots(itemsByKey, CONFIG.RECENT_SNAPSHOT_COUNT);

            // 热池维护策略：
            //   1. 外部传入 hotHint（后台分批构建的成果）→ 直接沿用；
            //   2. 已有热池且本轮只有少量记录变更 → 剪枝后【只并入脏键】，代价恒定；
            //   3. 其余情况（首次构建 / 索引重建）→ 全量汇总一次。
            let hotSnapshots;
            const prevHot = this._index && this._index.hotSnapshots;
            const prevUsable = prevHot && Array.isArray(prevHot.player) && Array.isArray(prevHot.official);
            if (hotHint && Array.isArray(hotHint.player) && Array.isArray(hotHint.official)) {
                hotSnapshots = hotHint;
            } else if (prevUsable && this._dirtyKeys.size) {
                hotSnapshots = this._pruneHotPool({
                    player: prevHot.player.slice(),
                    official: prevHot.official.slice()
                }, itemsByKey, CONFIG.RECENT_SNAPSHOT_COUNT);
                this._mergeSnapshotsIntoHot(hotSnapshots, itemsByKey, Array.from(this._dirtyKeys), CONFIG.RECENT_SNAPSHOT_COUNT);
            } else {
                hotSnapshots = this._collectHotSnapshots(itemsByKey, CONFIG.RECENT_SNAPSHOT_COUNT);
            }
            this._dirtyKeys.clear();

            this._index = {
                version: HISTORY_VIEW_INDEX_VERSION,
                itemsByKey,
                sortedKeys: items.map(it => it.key),
                latestSnapshots,
                hotSnapshots,
                building: false
            };
            this._ready = true;
            // 卡片角标依赖本页内存索引；索引重建/增量刷新后通知角标重新查询并渲染。
            window.dispatchEvent(new CustomEvent('bvh-history-index-updated'));
            if (shouldSave) this._scheduleSave();
            return this._index;
        },

        // 延迟保存索引，合并短时间内的多次更新，减少存储写入。
        _scheduleSave() {
            if (!this._index) return;
            if (this._saveTimer) clearTimeout(this._saveTimer);
            const doSave = () => {
                const snapshot = this._index;
                if (!snapshot || snapshot.building) return;
                try {
                    GM_setValue(HISTORY_VIEW_INDEX_KEY, snapshot);
                } catch (err) {
                    console.warn('[Bilibili History] 保存排序索引失败，将在下次打开时重建：', err);
                }
                const recentCache = this._makeRecentCache(snapshot);
                if (recentCache) {
                    try {
                        GM_setValue(RECENT_SNAPSHOT_CACHE_KEY, recentCache);
                        this._recentCacheMemory = recentCache;
                        this._recentCacheLoaded = true;
                    } catch (err) {
                        console.warn('[Bilibili History] 保存最近快照缓存失败：', err);
                    }
                }
            };
            this._saveTimer = setTimeout(() => {
                this._saveTimer = null;
                if (typeof window.requestIdleCallback === 'function') {
                    window.requestIdleCallback(doSave, { timeout: 800 });
                } else {
                    doSave();
                }
            }, 400);
        },

        // 合并索引刷新请求，在空闲时重建排序并更新已打开的列表。
        _scheduleRefresh() {
            if (this._refreshTimer) clearTimeout(this._refreshTimer);
            this._refreshTimer = setTimeout(() => {
                this._refreshTimer = null;
                if (!this._index || this._building) return;
                if (this._refreshIdleId && typeof window.cancelIdleCallback === 'function') {
                    window.cancelIdleCallback(this._refreshIdleId);
                }
                const refresh = () => {
                    this._refreshIdleId = null;
                    if (!this._index || this._building) return;
                    this._rebuild(this._index.itemsByKey, true);
                    refreshOpenHistoryLists(true);
                };
                if (typeof window.requestIdleCallback === 'function') {
                    this._refreshIdleId = window.requestIdleCallback(refresh, { timeout: 1800 });
                } else {
                    setTimeout(refresh, 100);
                }
            }, 700);
        },

        // 优先使用内存或持久化索引；索引缺失或版本过期时启动后台重建。
        ensure() {
            if (this._index && this._ready) return this._index;
            if (this._building && this._index) return this._index;

            const saved = GM_getValue(HISTORY_VIEW_INDEX_KEY, null);
            const hotOk = saved && saved.hotSnapshots
            && Array.isArray(saved.hotSnapshots.player) && Array.isArray(saved.hotSnapshots.official);
            if (saved && saved.version === HISTORY_VIEW_INDEX_VERSION
                && hotOk
                && saved.itemsByKey && typeof saved.itemsByKey === 'object'
                && Array.isArray(saved.sortedKeys) && Array.isArray(saved.latestSnapshots)) {
                const staleKeys = Object.keys(saved.itemsByKey).filter(key => !RecordKey.isRecordKey(key));
                if (staleKeys.length) {
                    const itemsByKey = { ...saved.itemsByKey };
                    staleKeys.forEach(key => delete itemsByKey[key]);
                    const validKeys = new Set(Object.keys(itemsByKey));
                    const keepSnapshots = entries => entries.filter(entry => validKeys.has(String(entry?.bvKey || '')));
                    this._index = {
                        ...saved,
                        itemsByKey,
                        sortedKeys: saved.sortedKeys.filter(key => validKeys.has(key)),
                        latestSnapshots: keepSnapshots(saved.latestSnapshots),
                        hotSnapshots: {
                            player: keepSnapshots(saved.hotSnapshots.player),
                            official: keepSnapshots(saved.hotSnapshots.official)
                        }
                    };
                    try {
                        GM_setValue(HISTORY_VIEW_INDEX_KEY, this._index);
                    } catch (err) {
                        console.warn('[Bilibili History] 清理历史索引中的内部键失败：', err);
                    }
                } else {
                    this._index = saved;
                }
                this._index.building = false;
                this._ready = true;
                return this._index;
            }

            this._index = {
                version: HISTORY_VIEW_INDEX_VERSION,
                itemsByKey: {},
                sortedKeys: [],
                latestSnapshots: [],
                hotSnapshots: this._emptyHotPool(),
                building: true
            };
            this._ready = false;
            this._rebuildAsync();
            return this._index;
        },

        // 分批读取本地记录并构建索引，控制单批执行时间，同时接收构建期间的变更。
        _rebuildAsync() {
            if (this._building) return;
            this._building = true;
            const generation = ++this._generation;

            let keys;
            try {
                keys = GM_listValues().filter(k => RecordKey.isRecordKey(k));
            } catch (err) {
                this._building = false;
                console.warn('[Bilibili History] 获取记录键失败：', err);
                return;
            }

            const itemsByKey = {};
            const latestSnapshots = [];
            const hotSnapshots = this._emptyHotPool();
            let cursor = 0;
            const HARD_BATCH = 120;
            const TIME_BUDGET_MS = 8;

            let lastRefreshTs = 0;
            let refreshTimer = null;
            const doRefresh = (preserveScroll = false) => {
                if (generation !== this._generation) return;
                lastRefreshTs = Date.now();
                refreshOpenHistoryLists(preserveScroll);
            };
            const throttledRefresh = (force = false) => {
                if (force) {
                    if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
                    doRefresh(true);
                    return;
                }
                const elapsed = Date.now() - lastRefreshTs;
                if (elapsed >= 200) { doRefresh(true); return; }
                if (refreshTimer) return;
                refreshTimer = setTimeout(() => {
                    refreshTimer = null;
                    doRefresh(true);
                }, 200 - elapsed);
            };

            const processBatch = () => {
                if (generation !== this._generation) return;

                const newKeys = [];
                let processed = 0;
                const startTime = nowHighRes();

                while (cursor < keys.length && processed < HARD_BATCH) {
                    if (processed > 0 && (nowHighRes() - startTime > TIME_BUDGET_MS)) break;
                    const key = keys[cursor++];
                    processed++;
                    try {
                        const items = RecordNormalizer.expandToIndexItems(key, GM_getValue(key));
                        for (const item of items) {
                            itemsByKey[item.key] = item;
                            newKeys.push(item.key);
                        }
                    } catch (err) {
                        // 单条损坏记录不阻断其余历史
                    }
                }

                if (newKeys.length) {
                    this._mergeSnapshotsIntoLatest(latestSnapshots, itemsByKey, newKeys, CONFIG.RECENT_SNAPSHOT_COUNT);
                    this._mergeSnapshotsIntoHot(hotSnapshots, itemsByKey, newKeys, CONFIG.RECENT_SNAPSHOT_COUNT);
                }

                if (cursor < keys.length) {
                    this._index = {
                        version: HISTORY_VIEW_INDEX_VERSION,
                        itemsByKey,
                        sortedKeys: Object.keys(itemsByKey),
                        latestSnapshots,
                        hotSnapshots,
                        building: true
                    };
                    this._ready = false;
                    // 后台分批构建时也通知角标；已有索引项可以先显示，后续批次再刷新。
                    window.dispatchEvent(new CustomEvent('bvh-history-index-updated'));
                    this._scheduleRecentCacheSave();
                    throttledRefresh();
                    runWhenIdle(processBatch, 1000);
                    return;
                }

                for (const [changedKey, change] of this._pendingChanges) {
                    for (const itKey of Object.keys(itemsByKey)) {
                        const it = itemsByKey[itKey];
                        if (itKey === changedKey || it?.collectionKey === changedKey || it?.containerKey === changedKey || it?.bvKey === changedKey) delete itemsByKey[itKey];
                    }
                    if (!change.deleted) {
                        const items = RecordNormalizer.expandToIndexItems(changedKey, change.value);
                        for (const item of items) itemsByKey[item.key] = item;
                    }
                }
                this._pendingChanges.clear();
                this._building = false;
                this._rebuild(itemsByKey, true, hotSnapshots);
                throttledRefresh(true);
            };

            runWhenIdle(processBatch, 500);
        },

        // 把单条记录的新增、修改或删除同步到索引；构建期间则暂存变更。
        updateKey(key, rawValue, deleted = false) {
            if (!RecordKey.isRecordKey(key)) return;
            if (this._building) {
                this._pendingChanges.set(key, { value: rawValue, deleted });
                return;
            }
            if (!this._index) return;
            this._dirtyKeys.add(key);
            // 先删除该 key 对应的全部索引条目（含容器展开的分集条目）。
            const removeMatching = () => {
                const ibk = this._index.itemsByKey;
                for (const itKey of Object.keys(ibk)) {
                    const it = ibk[itKey];
                    if (itKey === key || it?.collectionKey === key || it?.containerKey === key || it?.bvKey === key) delete ibk[itKey];
                }
            };
            removeMatching();
            if (!deleted) {
                const items = RecordNormalizer.expandToIndexItems(key, rawValue);
                for (const item of items) this._index.itemsByKey[item.key] = item;
            }
            this._scheduleRefresh();
        },

        // 清空内存状态和持久化索引，使下一次读取重新构建。
        reset() {
            this._index = null;
            this._ready = false;
            this._building = false;
            this._generation++;
            this._pendingChanges.clear();
            this._dirtyKeys.clear();
            if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
            if (this._refreshTimer) { clearTimeout(this._refreshTimer); this._refreshTimer = null; }
            if (this._recentCacheSaveTimer) { clearTimeout(this._recentCacheSaveTimer); this._recentCacheSaveTimer = null; }
            this._recentCacheMemory = null;
            this._recentCacheLoaded = false;
            this._ensureAfterPaintScheduled = false;
            GM_deleteValue(HISTORY_VIEW_INDEX_KEY);
        }
    };

    // 只刷新当前已经打开的历史列表，并保留用户正在输入的搜索条件。
    // 【模块 M13 · 索引层：刷新已打开的历史列表】
    // 当存储记录发生增删改或跨标签页同步时，通知当前页面中已打开的列表重新读取数据并渲染。
    // 根据参数决定是否尽量保留当前滚动位置，避免同步更新打断用户正在浏览的位置。
    function refreshOpenHistoryLists(preserveScroll = false) {
        const pagePanel = document.getElementById('bvh-history-page-panel');
        if (pagePanel && pagePanel.classList.contains('bvh-hp-show')) {
            const listDom = document.getElementById('bvh-hp-list');
            const searchInput = document.getElementById('bvh-hp-search');
            if (pagePanel.classList.contains('bvh-resizing')) {
                pagePanel.dataset.bvhRefreshPending = 'true';
            } else if (listDom) {
                HistoryListRenderer.renderInto(listDom, searchInput?.value || '', 'history-page', {
                    preserveScrollTop: preserveScroll ? listDom.scrollTop : null
                });
            }
        }
        const legacyPanel = document.getElementById('bvh-history-panel');
        if (legacyPanel && legacyPanel.style.display === 'block') {
            const listDom = document.getElementById('bvh-history-list');
            const searchInput = document.getElementById('bvh-history-search');
            if (legacyPanel.classList.contains('bvh-resizing')) {
                legacyPanel.dataset.bvhRefreshPending = 'true';
            } else if (listDom) {
                HistoryListRenderer.renderInto(listDom, searchInput?.value || '', 'playback', {
                    preserveScrollTop: preserveScroll ? listDom.scrollTop : null
                });
            }
        }
    }
    // ── 记录存取：GM_setValue/GM_getValue 的统一封装，负责索引维护与跨标签页广播 ──
    // 【模块 M14 · 存储层：原始记录存储与一致性维护】
    // 封装记录的读、写、删除、容器/分集合并、快速键索引维护，以及本地与其他标签页之间的变更通知。
    // 本地原始记录是唯一事实来源；键索引和视图索引只用于加速查找，必须能在必要时重建。
    // 涉及番剧 ep→ss、合集 parts[]、旧扁平记录兼容的操作，均应通过这里的统一入口保持一致。
    const RecordStore = {
        _keyIndex: null,

        // 按需建立记录分组索引，避免每次查找都遍历全部存储键。
        _ensureKeyIndex() {
            if (this._keyIndex) return this._keyIndex;
            this._keyIndex = new Map();
            GM_listValues().filter(k => RecordKey.isRecordKey(k)).forEach(k => this._addToIndex(k));
            return this._keyIndex;
        },

        // 把记录键加入对应内容组。
        _addToIndex(key) {
            if (!this._keyIndex || !RecordKey.isRecordKey(key)) return;
            const groupKey = RecordKey.getGroupKey(key);
            if (!groupKey) return;
            if (!this._keyIndex.has(groupKey)) this._keyIndex.set(groupKey, new Set());
            this._keyIndex.get(groupKey).add(key);
        },

        // 从内容组中移除记录键，并清理空分组。
        _removeFromIndex(key) {
            if (!this._keyIndex || !RecordKey.isRecordKey(key)) return;
            const groupKey = RecordKey.getGroupKey(key);
            if (!groupKey) return;
            const keys = this._keyIndex.get(groupKey);
            if (!keys) return;
            keys.delete(key);
            if (keys.size === 0) this._keyIndex.delete(groupKey);
        },

        // 根据存储中的最新状态更新分组索引。
        _refreshIndexKey(key) {
            if (!this._keyIndex || !RecordKey.isRecordKey(key)) return;
            if (GM_getValue(key, null) === null) this._removeFromIndex(key);
            else this._addToIndex(key);
        },

        // 清空内存中的分组索引，后续访问时重新建立。
        clearIndex() {
            // 置空而不是只清空 Map；否则 _ensureKeyIndex 会误以为索引已建立，后续永远漏掉旧记录。
            this._keyIndex = null;
        },

        // 读取同一内容组的记录，归一化后按最近观看时间排序。
        getGroupRecords(groupKey) {
            const keys = this._ensureKeyIndex().get(groupKey);
            if (!keys || keys.size === 0) return [];
            const out = [];
            keys.forEach(k => {
                const rec = RecordNormalizer.normalize(GM_getValue(k));
                if (rec) out.push({ key: k, ...rec });
            });
            out.sort((a, b) => Number(b.lastTs || 0) - Number(a.lastTs || 0));
            return out;
        },

        // 向当前页面发送记录变更事件，通知其他界面刷新相关内容。
        notifyChange(key, source = 'local') {
            if (!RecordKey.isRecordKey(key)) return;
            window.dispatchEvent(new CustomEvent(RECORD_CHANGE_EVENT, {
                detail: {
                    key,
                    bvid: (key.match(/^BV[a-zA-Z0-9]+/) || key.match(/^(?:ss|ep)\d+/i) || [key])[0],
                    source
                }
            }));
        },

        // 本地记录变化后同时触发页面事件和油猴跨标签页通知。
        _notifiedWrites: new WeakSet(),
        _broadcast(key) {
            if (!RecordKey.isRecordKey(key)) return;
            this.notifyChange(key, 'local');
            const pending = StorageRouter._pendingWrites.get(key);
            if (pending) {
                if (this._notifiedWrites.has(pending)) return;
                this._notifiedWrites.add(pending);
                const operationId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
                pending.then(() => this._broadcastCommitted(key, operationId), () => {
                    this.notifyChange(key, 'write-failed');
                }).catch(error => console.warn(`${TAG} 写入完成后的通知失败`, error));
                return;
            }
            if (StorageRouter.isPrimaryMode() && StorageRouter._queue()[key]) return;
            this._broadcastCommitted(key);
        },
        _broadcastCommitted(key, operationId = '') {
            if (!RecordKey.isRecordKey(key)) return;
            this.notifyChange(key, 'committed');
            GM_setValue(RECORD_CHANGE_SIGNAL_KEY, {
                key,
                phase: 'committed',
                operationId: operationId || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
                ts: Date.now(),
                nonce: Math.random().toString(36).slice(2)
            });
        },

        // 读取已备份记录标记，并确保返回值为对象。
        _exportedMap() {
            const value = GM_getValue(EXPORTED_RECORDS_KEY, {});
            return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
        },

        // 记录发生修改后移除旧的已备份标记，避免把未重新备份的数据误认为已备份。
        _clearExportedMark(key) {
            if (!RecordKey.isRecordKey(key)) return;
            const exported = this._exportedMap();
            if (Object.prototype.hasOwnProperty.call(exported, key)) {
                delete exported[key];
                GM_setValue(EXPORTED_RECORDS_KEY, exported);
            }
        },

        // 写入记录后同步维护分组索引、视图索引、备份标记和跨标签通知。
        set(key, value, options) {
            const completion = GM_setValue(key, value, options);
            this._addToIndex(key);
            HistoryViewIndex.updateKey(key, value, false);
            this._clearExportedMark(key);
            this._broadcast(key);
            return completion;
        },

        // 删除记录并同步清理索引、备份标记及跨标签通知。
        // 5.3.0：删除分P键时映射到容器——删对应 part，而非整个容器；parts 清空则删容器。
        delete(key) {
            if (RecordKey.isEpisodeKey(key)) {
                const epKey = String(key).toLowerCase();
                for (const seasonKey of GM_listValues().filter(k => RecordKey.isSeasonKey(k))) {
                    const season = RecordNormalizer.normalize(GM_getValue(seasonKey, null));
                    if (!season || season.type !== 'collection') continue;
                    const before = season.parts.length;
                    const keepPart = part => ![
                        part.bv, part.epKey, part.episodeKey, part.key, part.bvid, part.bvKey
                    ].some(value => String(value || '').trim().toLowerCase() === epKey);
                    if (season.parts.filter(keepPart).length !== before) {
                        return StorageRouter.updateRecord(seasonKey, current => {
                            if (!current || current.type !== 'collection') return current;
                            current.parts = current.parts.filter(keepPart);
                            return current.parts.length || current.legacyAggregate ? RecordNormalizer.normalize(current) : null;
                        });
                    }
                }
            }
            if (RecordKey.isPartKey(key)) {
                const m = String(key).match(/^(BV[a-zA-Z0-9]+)\?p=(\d+)$/i);
                const bv = m[1], p = Number(m[2]);
                const container = RecordNormalizer.normalize(GM_getValue(bv, null));
                if (container && container.type === 'collection') {
                    return StorageRouter.updateRecord(bv, current => {
                        if (!current || current.type !== 'collection') return current;
                        const target = this.findCollectionPart(current, key, p);
                        if (!target) throw new Error('分集身份不明确，未执行删除');
                        current.parts = current.parts.filter(part => part !== target);
                        return current.parts.length || current.legacyAggregate ? RecordNormalizer.normalize(current) : null;
                    });
                }
            }
            const completion = GM_deleteValue(key);
            this._removeFromIndex(key);
            HistoryViewIndex.updateKey(key, null, true);
            this._clearExportedMark(key);
            this._broadcast(key);
            return completion;
        },

        // 5.3.0：直接删除一个原始存储键（不经过容器感知），供迁移/合集修复删除旧扁平键时使用。
        deleteRaw(key, expectedSerializedValue, { hotOnly = false } = {}) {
            const current = GM_getValue(key, null);
            if (current === null) return false;
            // Archive callers pass the serialized snapshot they copied to IndexedDB; avoid
            // deleting a newer hot-tier value if another writer changed it meanwhile.
            if (arguments.length > 1 && JSON.stringify(current) !== expectedSerializedValue) return false;
            if (hotOnly) GMNative.deleteValue(key);
            else GM_deleteValue(key);
            this._removeFromIndex(key);
            HistoryViewIndex.updateKey(key, null, true);
            this._clearExportedMark(key);
            this._broadcast(key);
            return true;
        },

        async readCommitted(key) {
            await StorageRouter.requireCommitted(key);
            if (StorageRouter.isPrimaryMode()) {
                const row = await ColdArchiveStore.getRecord(GMNative.getValue(COLD_PRIMARY_DB_KEY, ''), key);
                return row?.data ?? null;
            }
            return GMNative.getValue(key, null);
        },
        async _verifyCommitted(key, value, completion) {
            await completion;
            const saved = await this.readCommitted(key);
            const normalizedSaved = RecordNormalizer.normalize(saved);
            const normalizedValue = RecordNormalizer.normalize(value);
            if (JSON.stringify(normalizedSaved) === JSON.stringify(normalizedValue)) return saved;
            // 5.15.4：历史页非主存模式下，set() 写完热层会紧接着 _promoteColdRecordToHot 把冷库残留副本
            // 合并进热层（快照取并集、次数取最大），而 await completion 等的是合并后的完成信号，
            // 拿合并前的值做全等比较必然不等。只要“磁盘值再和本次写入合并一次仍等于磁盘值”，
            // 说明本次写入内容确实都在盘上（saved 是 value 的合法超集），按成功处理；
            // 半截写入（内容丢失）合并后不会等于 saved，仍会在这里报错。
            if (normalizedSaved
                && JSON.stringify(RecordNormalizer.normalize(StorageRouter._mergeRecords(key, value, saved))) === JSON.stringify(normalizedSaved)) {
                return saved;
            }
            throw new Error(`记录落盘核验不一致，源记录保留：${key}`);
        },
        setCommitted(key, value) {
            return this._verifyCommitted(key, value, this.set(key, value, { copy: true }));
        },
        updateCommitted(key, update, sources = []) {
            return StorageRouter.updateRecord(key, update, {
                create: true,
                returnValue: true,
                sourceEntries: sources
            });
        },
        async deleteRawCommitted(key, expectedSerializedValue) {
            await StorageRouter.requireCommitted(key);
            const current = await this.readCommitted(key);
            if (current === null) return false;
            if (arguments.length > 1 && JSON.stringify(current) !== expectedSerializedValue) {
                throw new Error(`源记录已变化，保留原键：${key}`);
            }
            // 原值检查放在锁内；不能经普通副本合并处理删除。
            const expected = JSON.stringify(current);
            await StorageRouter.updateRecord(key, latest => {
                if (JSON.stringify(latest) !== expected) throw new Error(`源记录已变化，保留原键：${key}`);
                return null;
            });
            if (await this.readCommitted(key) !== null) throw new Error(`源记录删除未完成：${key}`);
            return true;
        },
        _finishUpsert(key, value, sources, options) {
            const sourceEntries = [...sources];
            // 普通录制只交给 pending tracker；迁移删源或显式等待才额外回读。
            const write = sourceEntries.length || options.awaitCommit
                ? this.setCommitted(key, value)
                : Promise.resolve(this.set(key, value)).then(() => StorageRouter.requireCommitted(key));
            const completion = write.then(async () => {
                for (const [sourceKey, original] of sourceEntries) {
                    if (sourceKey !== key) await this.deleteRawCommitted(sourceKey, original);
                }
                return true;
            });
            completion.catch(error => console.error(`${TAG} 记录归并未完成，未删除的源键保留：${key}`, error));
            options.onCommitted?.(completion);
            return true;
        },
        async upsertRecordCommitted(key, record, options = {}) {
            let completion;
            const accepted = this.upsertRecord(key, record, { ...options, awaitCommit: true, onCommitted: pending => { completion = pending; } });
            if (!accepted) return false;
            if (!completion) throw new Error(`记录写入缺少提交结果：${key}`);
            return await completion;
        },

        // 5.3.0：统一写入入口——把一条记录（可能是分P）合并进合集容器，或作为单视频扁平存储。
        // options 可带：partTitle/partNumber/partTotal/containerTitle/collectionKey/smallCollectionTitle/collectionOrder/isCollection
        // 容器判定：分P(BV?p=N)、明确合集(isCollection/partTotal>1)、或本地已存在同BV容器。
        upsertRecord(key, record, options = {}) {
            if (!record || typeof record !== 'object') return false;
            const episodeKey = String(options.episodeKey || (RecordKey.isEpisodeKey(String(key || '')) ? key : '')).toLowerCase();
            let seasonKey = String(options.seasonKey || (episodeKey && (Number(options.seasonId) || Number(record.seasonId)) ? `ss${Number(options.seasonId) || Number(record.seasonId)}` : '')).toLowerCase();
            // ep 永远是分集身份，不允许落入通用合集分支而生成 ep-key 的 collection 容器。
            // 若当前页面未提供 seasonId，先用已有 ss.parts 中的精确 ep 身份反查所属整季。
            if (episodeKey && RecordKey.isEpisodeKey(episodeKey) && !RecordKey.isSeasonKey(seasonKey)) {
                for (const candidateKey of GM_listValues()) {
                    if (!RecordKey.isSeasonKey(candidateKey)) continue;
                    const candidate = RecordNormalizer.normalize(GM_getValue(candidateKey, null));
                    if (candidate?.type === 'collection' && candidate.parts.some(part =>
                        [part.bv, part.epKey].some(value => String(value || '').trim().toLowerCase() === episodeKey)
                    )) {
                        seasonKey = String(candidateKey).toLowerCase();
                        break;
                    }
                }
            }
            const mergeLegacyEpisodeData = () => {
                const oldEpisode = RecordNormalizer.normalize(GM_getValue(episodeKey, null));
                if (!oldEpisode) return oldEpisode;
                let oldData = oldEpisode;
                if (oldEpisode.type === 'collection' && Array.isArray(oldEpisode.parts)) {
                    oldData = oldEpisode.parts.find(part =>
                        [part.bv, part.epKey].some(value => String(value || '').trim().toLowerCase() === episodeKey)
                    ) || (oldEpisode.parts.length === 1 ? oldEpisode.parts[0] : null);
                }
                if (!oldData) return oldEpisode;
                const snaps = new Map();
                for (const snap of [...(oldData.snapshots || []), ...(record.snapshots || [])]) {
                    if (!snap || typeof snap !== 'object') continue;
                    const sig = `${Number(snap.ts) || 0}|${snap.pos == null ? '' : Number(snap.pos)}|${String(snap.progress || '')}|${snap.completed === true ? 1 : 0}`;
                    const previous = snaps.get(sig);
                    if (!previous || String(snap.watchTimeStr || '').length > String(previous.watchTimeStr || '').length) snaps.set(sig, snap);
                }
                record.snapshots = RecordNormalizer.keepSnapshotsWithinLimit([...snaps.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0)));
                record.watchCount = Math.max(Number(record.watchCount) || 0, Number(oldData.watchCount) || 0, record.snapshots.length);
                if (Number(oldData.lastTs || 0) > Number(record.lastTs || 0)) {
                    record.lastTs = Number(oldData.lastTs) || 0;
                    record.lastProgress = oldData.lastProgress || record.lastProgress || '0%';
                }
                if (!record.title && oldData.title) record.title = oldData.title;
                if (!record.authorName && oldData.authorName) record.authorName = oldData.authorName;
                return oldEpisode;
            };
            if (episodeKey && RecordKey.isEpisodeKey(episodeKey)) {
                const originalEpisode = GM_getValue(episodeKey, null);
                const oldEpisode = mergeLegacyEpisodeData();
                if (RecordKey.isSeasonKey(seasonKey)) {
                    const unsafeLegacyCollection = oldEpisode?.type === 'collection'
                        && Array.isArray(oldEpisode.parts)
                        && oldEpisode.parts.length > 1;
                    if (unsafeLegacyCollection) {
                        reportError('E1102', `${episodeKey}｜存在无法安全识别的旧多分集容器，本次未覆盖`, {
                            where: 'bangumiUpsert',
                            silent: true
                        });
                        console.warn(`${TAG} [番剧分集写入] ${episodeKey} 存在无法安全识别的旧多分集容器，暂不覆盖或删除以避免丢数据。`);
                        return false;
                    }
                    const container = this._mergeEpisodeIntoSeason(seasonKey, episodeKey, record, options);
                    if (!container || container.type !== 'collection' || !Array.isArray(container.parts)) return false;
                    const sources = originalEpisode !== null ? [[episodeKey, JSON.stringify(originalEpisode)]] : [];
                    return this._finishUpsert(seasonKey, container, sources, options);
                }
                // ep 只能作为 ss.parts[] 内的分集身份，绝不再写成独立顶层记录。
                // 如果页面没有提供 seasonId，且本地也找不到该 ep 所属 ss，则停止本次写入；
                // 旧 ep 键原样保留，等待后续有明确归属时迁移，避免丢失观看事实。
                reportError('E1102', `${episodeKey}｜未能确定所属 ss 整季，已跳过写入`, {
                    where: 'bangumiUpsert',
                    silent: true
                });
                console.warn(`${TAG} [番剧分集写入] ${episodeKey} 未能确定所属 ss 整季，跳过写入以避免生成独立 ep 记录或错误归季。`);
                return false;
            }
            const s = String(key || '');
            let bv = s, p = 1;
            const pm = s.match(/^(BV[a-zA-Z0-9]+)\?p=(\d+)$/i);
            if (pm) { bv = pm[1]; p = Number(pm[2]); }
            else if (RecordKey.isPlainBvKey(s)) { bv = s; p = 1; }
            const partTotal = Number(options.partTotal) || Number(record.partTotal) || 0;
            const existingContainer = RecordNormalizer.normalize(GM_getValue(bv, null));
            const hasContainer = !!(existingContainer && existingContainer.type === 'collection');
            const shouldContainer = RecordKey.isPartKey(s) || options.isCollection === true || partTotal > 1 || hasContainer;
            if (!shouldContainer) {
                // 普通视频写入前统一归一化：自动省略空的合集/分集专用字段，不改变观看事实。
                return this._finishUpsert(s, RecordNormalizer.normalize(record) || record, [], options);
            }
            // 首次建容器前，把本地已存在的同BV扁平记录（BV 单视频、BV?p=*）一并并入，避免丢失。
            const sources = new Map();
            let assembled = existingContainer;
            if (!hasContainer) {
                const rawFlat = GM_getValue(bv, null);
                if (rawFlat && typeof rawFlat === 'object' && !Array.isArray(rawFlat) && !rawFlat.type) {
                    assembled = this._mergePartIntoContainer(bv, RecordNormalizer.normalize(rawFlat), { partNumber: 1 }, assembled);
                }
                for (const k of GM_listValues()) {
                    if (k === s || k === bv) continue;
                    if (RecordKey.isPartKey(k)) {
                        const m = k.match(/^(BV[a-zA-Z0-9]+)\?p=(\d+)$/i);
                        if (m && m[1] === bv) {
                            const original = GM_getValue(k, null);
                            const normalized = RecordNormalizer.normalize(original);
                            if (!normalized || normalized.type === 'collection') continue;
                            assembled = this._mergePartIntoContainer(bv, normalized, { partNumber: Number(m[2]) }, assembled);
                            sources.set(k, JSON.stringify(original));
                        }
                    }
                }
            }
            const originalPart = s !== bv ? GM_getValue(s, null) : null;
            if (originalPart !== null) {
                const normalizedPart = RecordNormalizer.normalize(originalPart);
                if (!normalizedPart || normalizedPart.type === 'collection') return false;
                assembled = this._mergePartIntoContainer(bv, normalizedPart, { partNumber: p }, assembled);
                sources.set(s, JSON.stringify(originalPart));
            }
            const container = this._mergePartIntoContainer(bv, record, {
                ...options,
                partNumber: Number(options.partNumber) || p,
                partTotal
            }, assembled);
            if (!container) return false;
            return this._finishUpsert(bv, container, sources, options);
        },

        // 番剧/电视剧统一使用整季 ss 容器，单集 ep 作为 parts[] 中的独立观看实体。
        // 每集独立保留次数、快照、标题；整季统计由索引层聚合，避免不同集的记录混在一起。
        _mergeEpisodeIntoSeason(seasonKey, episodeKey, record, options = {}) {
            const sid = Number(options.seasonId) || Number(String(seasonKey).replace(/^ss/i, '')) || Number(record.seasonId) || 0;
            const old = RecordNormalizer.normalize(GM_getValue(seasonKey, null));
            const container = old && old.type === 'collection'
                ? old
                : {
                    type: 'collection', key: seasonKey, title: '', authorName: record.authorName || '', mediaType: record.mediaType || '番剧',
                    collectionKey: `season:${sid || seasonKey}`, parts: [], schemaVersion: 4,
                    ...(old && !old.type ? { legacyAggregate: { title: old.title || '', watchCount: Number(old.watchCount) || 0, lastTs: Number(old.lastTs) || 0, lastProgress: old.lastProgress || '0%', snapshots: Array.isArray(old.snapshots) ? old.snapshots : [], hasReachedWatchThreshold: old.hasReachedWatchThreshold === true } } : {})
                };
            const seriesTitle = String(options.containerTitle || record.collectionTitle || '').trim();
            // 仅当明确拿到系列级 key 时，才把旧的“第 N 季”容器标题升级为系列标题。
            // 不写入空字段，也不覆盖无法确认系列身份的旧记录；来源按是否真系列名分级。
            if (seriesTitle && (String(options.collectionKey || '').startsWith('series:') || !container.title || container.title === seasonKey)) {
                applyContainerTitle(container, seriesTitle,
                    options.containerTitleVerified === true || record.collectionTitleVerified === true ? 'collection' : 'video');
            }
            container.mediaType = /电视剧|番剧|电影|纪录片/.test(String(record.mediaType || container.mediaType || '番剧')) ? String(record.mediaType || container.mediaType) : '番剧';
            // 整季容器没有“UP 主”这一概念：番剧/国创/电影/电视剧都是版权内容。
            // 旧版本曾从推荐位/评论区误抓路人 UP 写进来，这里判定为坏值，遇到就清空（只清 authorName，不动观看数据）。
            if (container.authorName) container.authorName = '';
            container.collectionKey = String(options.collectionKey || container.collectionKey || `season:${sid || seasonKey}`);

            // 旧版可能把 ss 整季自身的累计记录误写成 p=1 的 part（无 epKey、bv=ss、无标题/总集数）。
            // 这类数据无法证明属于第 1 集，必须原样保存在 legacyAggregate，不能误分配给 ep1。
            const ambiguousSeasonRows = container.parts.filter(item =>
                ![item.bv, item.epKey].some(value => /^ep\d+$/i.test(String(value || '').trim())) &&
                Number(item.p) === 1 &&
                !String(item.title || item.partTitle || '').trim() &&
                !(Number(item.partTotal) > 0) &&
                !(Number(item.collectionOrder) > 0) &&
                String(item.bv || '').toLowerCase() === String(seasonKey).toLowerCase()
            );
            if (ambiguousSeasonRows.length) {
                const oldAggregate = container.legacyAggregate && typeof container.legacyAggregate === 'object'
                    ? { ...container.legacyAggregate }
                    : {};
                const snapMap = new Map();
                for (const snap of [...(oldAggregate.snapshots || []), ...ambiguousSeasonRows.flatMap(item => item.snapshots || [])]) {
                    if (!snap || typeof snap !== 'object') continue;
                    const sig = `${Number(snap.ts) || 0}|${snap.pos == null ? '' : Number(snap.pos)}|${String(snap.progress || '')}|${snap.completed === true ? 1 : 0}`;
                    const previous = snapMap.get(sig);
                    if (!previous || String(snap.watchTimeStr || '').length > String(previous.watchTimeStr || '').length) snapMap.set(sig, snap);
                }
                const aggregateSnapshots = [...snapMap.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0));
                const latestAggregateRow = [...ambiguousSeasonRows].sort((a, b) => Number(b.lastTs || 0) - Number(a.lastTs || 0))[0];
                container.legacyAggregate = {
                    ...oldAggregate,
                    title: oldAggregate.title || container.title || '',
                    watchCount: Math.max(Number(oldAggregate.watchCount) || 0, ...ambiguousSeasonRows.map(item => Number(item.watchCount) || 0), aggregateSnapshots.length),
                    lastTs: Math.max(Number(oldAggregate.lastTs) || 0, ...ambiguousSeasonRows.map(item => Number(item.lastTs) || 0)),
                    lastProgress: Number(latestAggregateRow?.lastTs || 0) >= Number(oldAggregate.lastTs || 0)
                        ? (latestAggregateRow?.lastProgress || oldAggregate.lastProgress || '0%')
                        : (oldAggregate.lastProgress || '0%'),
                    snapshots: RecordNormalizer.keepSnapshotsWithinLimit(aggregateSnapshots),
                    hasReachedWatchThreshold: oldAggregate.hasReachedWatchThreshold === true || ambiguousSeasonRows.some(item => item.hasReachedWatchThreshold === true)
                };
                container.parts = container.parts.filter(item => !ambiguousSeasonRows.includes(item));
            }

            const title = String(options.partTitle || record.partTitle || record.title || '').trim();
            const titleEpisodeNumber = title.match(/第\s*(\d+)\s*集/);
            // 切换刚发生而页面集列表尚未同步时，不能用旧标题/旧 active 节点推导集号。
            const episodeNumberVerified = options.disallowLegacyPartFallback !== true;
            const explicitP = episodeNumberVerified
                ? (Number(options.partNumber) || Number(record.partNumber) || (titleEpisodeNumber ? Number(titleEpisodeNumber[1]) : 0))
                : (Number(options.verifiedPartNumber) || 0);
            const existingExact = container.parts.find(item =>
                [item.bv, item.epKey].some(value => String(value || '').trim().toLowerCase() === episodeKey)
            );
            // 旧结构按 p 接回只允许使用当前 ep 链接证实的集号；没有证据就新建独立 ep 身份，不能吞并别集。
            const legacyPart = !existingExact && episodeNumberVerified && explicitP > 0
                ? container.parts.find(item =>
                    ![item.bv, item.epKey].some(value => /^ep\d+$/i.test(String(value || '').trim())) &&
                    Number(item.p) === explicitP &&
                    (!String(item.bv || '').trim() ||
                     String(item.bv || '').toLowerCase() === String(seasonKey).toLowerCase() ||
                     String(item.bv || '').toLowerCase() === `ss${sid}`)
                )
                : null;
            let part = existingExact || legacyPart;
            if (!part) {
                part = { p: explicitP || (options.disallowLegacyPartFallback === true ? 0 : container.parts.length + 1), bv: episodeKey, epKey: episodeKey, seasonId: sid, sectionTitle: String(options.sectionTitle || record.sectionTitle || '').trim(), title: '', partTotal: Number(options.partTotal) || 0, lastTs: 0, lastProgress: '0%', watchCount: 0, snapshots: [], hasReachedWatchThreshold: false, officialHistorySeen: false };
                container.parts.push(part);
            }
            const p = explicitP || Number(part.p) || (options.disallowLegacyPartFallback === true ? 0 : container.parts.length);
            // 如果之前已经生成了 epKey 分集，同时还残留一条旧的 ss-bv 同 p 分集，
            // 把旧分集的快照/观看信息并入标准分集后再移除旧项，避免重复或丢数据。
            const duplicateLegacyParts = container.parts.filter(item =>
                options.disallowLegacyPartFallback !== true &&
                item !== part &&
                ![item.bv, item.epKey].some(value => /^ep\d+$/i.test(String(value || '').trim())) &&
                Number(item.p) === p &&
                (!String(item.bv || '').trim() ||
                 String(item.bv || '').toLowerCase() === String(seasonKey).toLowerCase() ||
                 String(item.bv || '').toLowerCase() === `ss${sid}`)
            );
            for (const legacy of duplicateLegacyParts) {
                const snapMap = new Map();
                for (const snap of [...(part.snapshots || []), ...(legacy.snapshots || [])]) {
                    if (!snap || typeof snap !== 'object') continue;
                    const sig = `${Number(snap.ts) || 0}|${snap.pos == null ? '' : Number(snap.pos)}|${String(snap.progress || '')}|${snap.completed === true ? 1 : 0}`;
                    const previous = snapMap.get(sig);
                    if (!previous || String(snap.watchTimeStr || '').length > String(previous.watchTimeStr || '').length) snapMap.set(sig, snap);
                }
                part.snapshots = [...snapMap.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0));
                part.watchCount = Math.max(Number(part.watchCount) || 0, Number(legacy.watchCount) || 0, part.snapshots.length);
                if (Number(legacy.lastTs || 0) > Number(part.lastTs || 0)) {
                    part.lastTs = Number(legacy.lastTs);
                    part.lastProgress = legacy.lastProgress || part.lastProgress || '0%';
                }
                if (!part.title && legacy.title) part.title = legacy.title;
                part.partTotal = Math.max(Number(part.partTotal) || 0, Number(legacy.partTotal) || 0);
                part.hasReachedWatchThreshold = part.hasReachedWatchThreshold === true || legacy.hasReachedWatchThreshold === true;
                part.officialHistorySeen = part.officialHistorySeen === true || legacy.officialHistorySeen === true;
                container.parts = container.parts.filter(item => item !== legacy);
            }
            part.p = p;
            part.bv = episodeKey;
            part.epKey = episodeKey;
            if (sid) part.seasonId = sid;
            if (title) part.title = title;
            if (options.sectionTitle || record.sectionTitle) part.sectionTitle = String(options.sectionTitle || record.sectionTitle).trim();
            const smallCollectionTitle = String(options.smallCollectionTitle || record.smallCollectionTitle || '').trim();
            if (smallCollectionTitle) part.smallCollectionTitle = smallCollectionTitle;
            if (options.seasonTitleVerified === true && smallCollectionTitle) part.seasonTitleVerified = true;
            part.partTotal = Math.max(Number(part.partTotal) || 0, Number(options.partTotal) || 0);
            const snapshots = new Map();
            [...(part.snapshots || []), ...(record.snapshots || [])].forEach(snap => {
                if (!snap || typeof snap !== 'object') return;
                const sig = `${Number(snap.ts) || 0}|${snap.pos == null ? '' : Number(snap.pos)}|${String(snap.progress || '')}|${snap.completed === true ? 1 : 0}`;
                const previous = snapshots.get(sig);
                if (!previous || String(snap.watchTimeStr || '').length > String(previous.watchTimeStr || '').length) snapshots.set(sig, snap);
            });
            part.snapshots = RecordNormalizer.keepSnapshotsWithinLimit([...snapshots.values()].sort((a,b) => Number(a.ts || 0) - Number(b.ts || 0)));
            part.watchCount = Math.max(Number(part.watchCount) || 0, Number(record.watchCount) || 0, part.snapshots.length);
            if (Number(record.lastTs || 0) >= Number(part.lastTs || 0)) {
                part.lastTs = Number(record.lastTs) || Number(part.lastTs) || 0;
                part.lastProgress = record.lastProgress || part.lastProgress || '0%';
            }
            part.hasReachedWatchThreshold = part.hasReachedWatchThreshold === true || record.hasReachedWatchThreshold === true;
            part.officialHistorySeen = part.officialHistorySeen === true || record.officialHistorySeen === true;
            container.parts.sort((a,b) => (Number(a.p) || 0) - (Number(b.p) || 0));
            return RecordNormalizer.normalize(container);
        },

        // 5.3.0：把一条扁平记录合并进容器对应分集（p）。
        // 分集标题取选集(options.partTitle)/已有；合集标题只接受明确识别的合集标题，不能用分集标题回填。
        _mergePartIntoContainer(containerKey, record, options = {}, assembled = null) {
            const existing = assembled || RecordNormalizer.normalize(GM_getValue(containerKey, null));
            const container = existing && existing.type === 'collection'
                ? existing
                : { type: 'collection', key: containerKey, title: '', authorName: '', mediaType: '视频', parts: [], schemaVersion: 4 };
            const p = Math.max(1, Number(options.partNumber) || 1);
            // 合集标题走来源锁（applyContainerTitle）：只有采集到“真合集名”（播放页合集框 title 属性、
            // 合集页扫描）才允许改写已有标题；分集名/视频名/官方历史标题只能在容器还没有标题时先填上。
            if (options.containerTitle) {
                applyContainerTitle(container, options.containerTitle,
                    options.containerTitleVerified === true ? 'collection' : (options.containerTitleSource || 'video'));
            } else if (!container.title && record.collectionTitle) {
                applyContainerTitle(container, record.collectionTitle, record.collectionTitleVerified === true ? 'collection' : 'video');
            }
            if (!container.authorName && record.authorName) container.authorName = String(record.authorName).trim();
            if (record.mediaType && record.mediaType !== '视频') container.mediaType = record.mediaType;
            // 稳定归属键（collectionKey）：优先播放页传入的指纹；已有非空值不被空值覆盖；缺省可从记录继承。
            if (options.collectionKey) container.collectionKey = String(options.collectionKey);
            else if (!container.collectionKey && record.collectionKey) container.collectionKey = String(record.collectionKey);

            const incomingTitle = String(options.partTitle || record.partTitle || '').trim();
            const suppliedPartKey = String(options.partKey || record.bv || record.bvid || '').trim();
            let completePartKey = '';
            if (/^BV[a-zA-Z0-9]+(?:\?p=\d+)?$/i.test(suppliedPartKey)) {
                const suppliedMatch = suppliedPartKey.match(/^(BV[a-zA-Z0-9]+)(?:\?p=(\d+))?$/i);
                const suppliedBv = suppliedMatch[1];
                const suppliedPage = Number(suppliedMatch[2]) || 1;
                completePartKey = suppliedPage > 1
                    ? `${suppliedBv}?p=${suppliedPage}`
                    : (suppliedBv.toUpperCase() === String(containerKey).split('?')[0].toUpperCase() && p > 1 ? `${suppliedBv}?p=${p}` : suppliedBv);
            } else if (/^BV[a-zA-Z0-9]+$/i.test(String(containerKey))) {
                completePartKey = `${containerKey}${p > 1 ? `?p=${p}` : ''}`;
            } else {
                completePartKey = suppliedPartKey || String(containerKey);
            }
            const wantedBase = completePartKey.split('?')[0].toLowerCase();
            const wantedPage = Number((completePartKey.match(/[?&]p=(\d+)/i) || [])[1]) || 1;
            // 优先按完整分集身份匹配。仅同 BV 多P 容器才允许用 p 作为身份兜底；
            // 跨 BV 合集不能因为顺序号相同就把另一个视频的快照覆盖掉。
            const existingPart = container.parts.find(pp => String(pp.bv || '').trim().toLowerCase() === completePartKey.toLowerCase())
                || container.parts.find(pp => {
                    const oldKey = String(pp.bv || '').trim();
                    if (!oldKey) return Number(pp.p) === p; // 无身份的旧分集允许按序号接回
                    const oldBase = oldKey.split('?')[0].toLowerCase();
                    const oldPage = Number((oldKey.match(/[?&]p=(\d+)/i) || [])[1]) || 1;
                    const sameVideo = oldBase === wantedBase;
                    const sameContainerBv = /^BV[a-z0-9]+$/i.test(String(containerKey))
                        && oldBase === String(containerKey).toLowerCase()
                        && wantedBase === String(containerKey).toLowerCase();
                    return Number(pp.p) === p && sameVideo && (oldPage === wantedPage || sameContainerBv);
                });
            if (existingPart) {
                existingPart.bv = completePartKey;
                const snapMap = new Map();
                for (const s of [...(existingPart.snapshots || []), ...(record.snapshots || [])]) {
                    if (!s || typeof s !== 'object') continue;
                    const sig = `${Number(s.ts) || 0}|${s.pos == null ? '' : Number(s.pos)}|${String(s.progress || '')}|${s.completed === true ? 1 : 0}`;
                    const old = snapMap.get(sig);
                    if (!old || String(s.watchTimeStr || '').length > String(old.watchTimeStr || '').length) snapMap.set(sig, s);
                }
                existingPart.snapshots = RecordNormalizer.keepSnapshotsWithinLimit([...snapMap.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0)));
                existingPart.watchCount = Math.max(Number(existingPart.watchCount) || 0, Number(record.watchCount) || 0, existingPart.snapshots.length);
                if (incomingTitle) existingPart.title = incomingTitle;
                if (Number(record.lastTs || 0) > Number(existingPart.lastTs || 0)) {
                    existingPart.lastTs = Number(record.lastTs);
                    existingPart.lastProgress = record.lastProgress || existingPart.lastProgress;
                }
                existingPart.partTotal = Math.max(Number(existingPart.partTotal) || 0, Number(options.partTotal) || 0);
                if (record.hasReachedWatchThreshold === true) existingPart.hasReachedWatchThreshold = true;
                if (record.officialHistorySeen === true) existingPart.officialHistorySeen = true;
                if (options.smallCollectionTitle) existingPart.smallCollectionTitle = String(options.smallCollectionTitle).trim();
                if (Number.isFinite(Number(options.collectionOrder)) && Number(options.collectionOrder) >= 0) existingPart.collectionOrder = Math.floor(Number(options.collectionOrder));
            } else {
                const snapshots = (Array.isArray(record.snapshots) ? record.snapshots : [])
                    .filter(s => s && typeof s === 'object')
                    .map(s => ({ ...s }));
                const part = {
                    p, bv: completePartKey,
                    title: incomingTitle || '',
                    partTotal: Number(options.partTotal) || Number(record.partTotal) || 0,
                    smallCollectionTitle: String(options.smallCollectionTitle || record.smallCollectionTitle || '').trim(),
                    collectionOrder: Number.isFinite(Number(options.collectionOrder)) ? Math.floor(Number(options.collectionOrder)) : (Number.isFinite(Number(record.collectionOrder)) ? Math.floor(Number(record.collectionOrder)) : 0),
                    lastTs: Number(record.lastTs) || 0,
                    lastProgress: record.lastProgress || '0%',
                    watchCount: Math.max(1, Number(record.watchCount) || 0, snapshots.length),
                    snapshots: RecordNormalizer.keepSnapshotsWithinLimit(snapshots),
                    hasReachedWatchThreshold: record.hasReachedWatchThreshold === true,
                    officialHistorySeen: record.officialHistorySeen === true,
                    emptyRecord: false
                };
                container.parts.push(part);
            }
            container.parts.sort((a, b) => a.p - b.p);
            return RecordNormalizer.normalize(container);
        },

        // 从指定合集容器中精确读取一个分集；containerKey 是真实 GM 存储键，partKey 是展示层分集身份。
        // 跨 BV 合集不能只按 p 猜测，避免同序号分集修改到错误的视频。
        readCollectionPart(containerKey, partKey, partNumber = 0) {
            const storageKey = String(containerKey || '').trim();
            const wantedKey = String(partKey || '').trim().toLowerCase();
            if (!storageKey || !wantedKey) return null;
            const container = RecordNormalizer.normalize(GM_getValue(storageKey, null));
            const part = this.findCollectionPart(container, wantedKey, partNumber);
            return part ? { container, part, storageKey } : null;
        },

        findCollectionPart(container, partKey, partNumber = 0) {
            if (!container || container.type !== 'collection' || !Array.isArray(container.parts)) return null;
            const wantedKey = String(partKey || '').trim().toLowerCase();
            if (!wantedKey) return null;
            const wantedEpisode = /^ep\d+$/i.test(wantedKey) ? wantedKey : '';
            const wantedBvMatch = wantedKey.match(/^(BV[a-zA-Z0-9]+)(?:\?p=(\d+))?$/i);
            const wantedBv = wantedBvMatch ? wantedBvMatch[1].toLowerCase() : '';
            const wantedP = wantedBvMatch ? Number(wantedBvMatch[2]) || Number(partNumber) || 1 : Number(partNumber) || 0;
            const identityOf = part => [part.bv, part.epKey, part.episodeKey, part.key, part.bvid, part.bvKey]
                .map(value => String(value || '').trim().toLowerCase()).filter(Boolean);
            const matches = container.parts.filter(part => {
                const identities = identityOf(part);
                if (identities.includes(wantedKey)) return true;
                if (wantedEpisode) return identities.some(value => value === wantedEpisode);
                if (!wantedBv) return false;
                return identities.some(value => {
                    const match = value.match(/^(BV[a-zA-Z0-9]+)(?:\?p=(\d+))?$/i);
                    if (!match || match[1].toLowerCase() !== wantedBv) return false;
                    const storedP = Number(match[2]) || Number(part.p) || 1;
                    return storedP === wantedP;
                });
            });
            return matches.length === 1 ? matches[0] : null;
        },
        // 播放页读取 ep 历史的只读入口：只按真实 ep 身份精确匹配，不按 p 猜集、不迁移、不写入。
        // 悬浮窗渲染和暂停前读取都必须是纯读取；按集数回填旧 ss part 只能留在明确的写入/修复流程。
        readEpisodeExact(key) {
            const episodeKey = String(key || '').trim().toLowerCase();
            if (!RecordKey.isEpisodeKey(episodeKey)) return null;

            const asFlat = (part, container = null) => ({
                key: episodeKey,
                ...part,
                bv: episodeKey,
                title: part.title || part.partTitle || '',
                collectionTitle: part.collectionTitle || container?.title || container?.collectionTitle || '',
                collectionKey: part.collectionKey || container?.collectionKey || '',
                mediaType: part.mediaType || container?.mediaType || '番剧',
                authorName: part.authorName || container?.authorName || '',
                snapshots: [...(Array.isArray(part.snapshots) ? part.snapshots : [])]
            });
            const matchesEpisode = part => part && [
                part.bv, part.epKey, part.episodeKey, part.key, part.bvid, part.bvKey
            ].some(value => String(value || '').trim().toLowerCase() === episodeKey);

            try {
                const direct = RecordNormalizer.normalize(GM_getValue(episodeKey, null));
                if (direct && direct.type !== 'collection') {
                    return { key: episodeKey, bv: episodeKey, p: Number(direct.p) || 0, container: null, part: direct, flat: asFlat(direct) };
                }
                if (direct?.type === 'collection' && Array.isArray(direct.parts)) {
                    const part = direct.parts.find(matchesEpisode);
                    if (part) return { key: episodeKey, bv: episodeKey, p: Number(part.p) || 0, container: direct, part, flat: asFlat(part, direct) };
                }

                // 只扫描 ss 原始容器，并且要求分集内部的身份字段精确命中当前 ep。
                for (const seasonKey of GM_listValues().filter(RecordKey.isSeasonKey)) {
                    let container = null;
                    try { container = RecordNormalizer.normalize(GM_getValue(seasonKey, null)); } catch (_) { continue; }
                    if (!container || container.type !== 'collection' || !Array.isArray(container.parts)) continue;
                    const part = container.parts.find(matchesEpisode);
                    if (!part) continue;
                    return { key: episodeKey, bv: episodeKey, p: Number(part.p) || 0, container, part, flat: asFlat(part, container), seasonKey };
                }
            } catch (error) {
                console.warn(`${TAG} [精确分集读取] 读取失败：${episodeKey}`, error);
            }
            return null;
        },

        // 5.3.0：官方历史同步读取本地记录的统一入口。
        // 分P键(BV?p=N)→ 读同BV容器的对应 part，构造扁平记录供同步逻辑处理；
        // 纯BV键→ 若已是容器取 p1 part，否则返回扁平单视频记录。
        // 返回 { key, bv, p, container, part, flat }；flat 为 null 表示本地无该记录（走首次创建）。
        readSyncRecord(key) {
            const s = String(key || '');
            if (RecordKey.isEpisodeKey(s)) {
                const epKey = s.toLowerCase();
                const seasonKeys = GM_listValues().filter(k => RecordKey.isSeasonKey(k));
                let preferredSeasonKey = '';
                try {
                    const currentSeasonId = typeof PageData !== 'undefined' && PageData.resolveBangumiSeasonId
                        ? Number(PageData.resolveBangumiSeasonId()) || 0
                        : 0;
                    if (currentSeasonId) preferredSeasonKey = `ss${currentSeasonId}`;
                } catch (_) {}

                // 由当前页面真实 ep 链接读取集数；p 在番剧容器里只表示集数序号，不拼接为 ?p=N。
                let episodeNumber = 0;
                try {
                    const panels = Array.from(document.querySelectorAll('.SectionPanel_panel__rImmk'));
                    for (const panel of panels) {
                        const heading = String(panel.querySelector('.SectionHeader_titleWrap__n0F38 h3')?.textContent || '').trim();
                        if (/预告|预览|预热视频|PV/i.test(heading)) continue;
                        const links = Array.from(panel.querySelectorAll('a[href*="/bangumi/play/ep"]'));
                        const link = links.find(a => {
                            const match = String(a.getAttribute('href') || '').match(/\/bangumi\/play\/(ep\d+)/i);
                            return match && match[1].toLowerCase() === epKey;
                        });
                        if (!link) continue;
                        const numberText = [
                            link.querySelector('.EpisodeVirtualList_numberTitle__6SOS6')?.textContent,
                            link.getAttribute('title'),
                            link.textContent
                        ].filter(Boolean).join(' ');
                        const numMatch = numberText.match(/第\s*(\d+)\s*集/);
                        if (numMatch) episodeNumber = Number(numMatch[1]) || 0;
                        if (!episodeNumber) {
                            const parentText = String(link.closest('[class*="EpisodeVirtualList"]')?.textContent || '');
                            const parentMatch = parentText.match(/第\s*(\d+)\s*集/);
                            if (parentMatch) episodeNumber = Number(parentMatch[1]) || 0;
                        }
                        break;
                    }
                } catch (_) {}

                const orderedSeasonKeys = preferredSeasonKey && seasonKeys.includes(preferredSeasonKey)
                    ? [preferredSeasonKey, ...seasonKeys.filter(k => k !== preferredSeasonKey)]
                    : seasonKeys;
                for (const seasonKey of orderedSeasonKeys) {
                    const container = RecordNormalizer.normalize(GM_getValue(seasonKey, null));
                    if (!container || container.type !== 'collection') continue;
                    let part = container.parts.find(item =>
                    [item.bv, item.epKey].some(value => String(value || '').trim().toLowerCase() === epKey)
                );
                    // 旧版没有 epKey、bv 错存为 ss 的分集，只有当前页面能把 ep 与集数对应时才按 p 接回旧数据。
                    if (!part && episodeNumber > 0 && preferredSeasonKey && seasonKey === preferredSeasonKey) {
                        part = container.parts.find(item =>
                            !/^ep\d+$/i.test(String(item.bv || item.epKey || '')) &&
                            Number(item.p) === episodeNumber &&
                            !(Number(item.p) === 1 &&
                              !String(item.title || item.partTitle || '').trim() &&
                              !(Number(item.partTotal) > 0) &&
                              !(Number(item.collectionOrder) > 0) &&
                              String(item.bv || '').toLowerCase() === seasonKey.toLowerCase()) &&
                            (!String(item.bv || '').trim() ||
                             String(item.bv || '').toLowerCase() === seasonKey.toLowerCase())
                        );
                    }
                    if (part) {
                        const isLegacyIdentity = String(part.bv || part.epKey || '').toLowerCase() !== epKey;
                        if (isLegacyIdentity && episodeNumber > 0) {
                            // 现在有真实页面证据证明“这个 ep = 这一集”，立即原位修复身份字段。
                            // 不重建 part、不清空观看数据；p 仍是集数序号而不是 ?p 参数。
                            part.bv = epKey;
                            part.epKey = epKey;
                            part.p = Number(part.p) || episodeNumber;
                            const sid = Number(String(seasonKey).replace(/^ss/i, '')) || 0;
                            if (sid) part.seasonId = sid;
                            this.set(seasonKey, RecordNormalizer.normalize(container) || container);
                            const savedContainer = RecordNormalizer.normalize(GM_getValue(seasonKey, null)) || container;
                            part = savedContainer.parts.find(item => String(item.bv || item.epKey || '').toLowerCase() === epKey) || part;
                            return {
                                key: s, bv: epKey, p: Number(part.p) || episodeNumber || 1, container: savedContainer, part,
                                flat: {
                                    key: epKey, ...part, bv: epKey,
                                    title: part.title || '',
                                    mediaType: savedContainer.mediaType || '番剧',
                                    authorName: savedContainer.authorName || '',
                                    snapshots: [...(part.snapshots || [])]
                                }
                            };
                        }
                        return {
                            key: s, bv: epKey, p: Number(part.p) || episodeNumber || 1, container, part,
                            flat: {
                                key: epKey, ...part, bv: epKey,
                                title: part.title || '',
                                mediaType: container.mediaType || '番剧',
                                authorName: container.authorName || '',
                                snapshots: [...(part.snapshots || [])]
                            }
                        };
                    }
                }
            }
            const isPart = RecordKey.isPartKey(s);
            let bv = s, p = 1;
            if (isPart) {
                const m = s.match(/^(BV[a-zA-Z0-9]+)\?p=(\d+)$/i);
                bv = m[1]; p = Number(m[2]);
            }
            const container = RecordNormalizer.normalize(GM_getValue(bv, null));
            if (container && container.type === 'collection') {
                const part = container.parts.find(pp => String(pp.bv || '').toLowerCase() === s.toLowerCase() || String(pp.epKey || '').toLowerCase() === s.toLowerCase())
                    || container.parts.find(pp => pp.p === p) || null;
                const flat = part ? { key: isPart ? s : s, ...part, snapshots: [...(part.snapshots || [])] } : null;
                return { key: s, bv, p, container, part, flat };
            }
            if (isPart) return { key: s, bv, p, container: null, part: null, flat: null };
            const rec = RecordNormalizer.normalize(GM_getValue(s, null));
            if (rec && !rec.type) return { key: s, bv, p, container: null, part: null, flat: { ...rec, snapshots: [...(rec.snapshots || [])] } };
            return { key: s, bv, p, container: rec, part: null, flat: null };
        },

        // 整季（ss 键）自身的观看事实：官方历史里部分番剧/国创卡片只给 /bangumi/play/ssNNN，
        // 没有 ep 身份，无法归属到具体分集。这类事实只能落在整季聚合 legacyAggregate 里，
        // 不能写进 parts——否则要么占用“第 1 集”，要么造出一条假分集。
        readSeasonAggregate(seasonKey) {
            const key = String(seasonKey || '').toLowerCase();
            if (!RecordKey.isSeasonKey(key)) return null;
            const container = RecordNormalizer.normalize(GM_getValue(key, null));
            if (!container || container.type !== 'collection') return null;
            const aggregate = container.legacyAggregate && typeof container.legacyAggregate === 'object'
                ? container.legacyAggregate
                : null;
            const snapshots = [
                ...(Array.isArray(aggregate?.snapshots) ? aggregate.snapshots : []),
                ...(Array.isArray(container.parts) ? container.parts.flatMap(part => part?.snapshots || []) : [])
            ].filter(snap => snap && typeof snap === 'object');
            return {
                key,
                container,
                aggregate,
                snapshots,
                watchCount: Number(aggregate?.watchCount) || 0,
                lastTs: Number(aggregate?.lastTs) || 0,
                lastProgress: aggregate?.lastProgress || '0%'
            };
        },

        // 把一条“整季级”观看事实并进 container.legacyAggregate。
        // 返回 { changed, container, key }：changed=false 表示这条事实在整季里已经有了，调用方应计为跳过。
        upsertSeasonAggregate(seasonKey, record = {}) {
            const key = String(seasonKey || '').toLowerCase();
            if (!RecordKey.isSeasonKey(key)) return null;
            const old = RecordNormalizer.normalize(GM_getValue(key, null));
            // 没有本地季容器就不写：单独造一个只有 legacyAggregate、没有任何分集的季节，
            // 在历史列表里既说不出是哪一集，也容易被当成新番剧，宁可不记也不写脏数据。
            if (!old || old.type !== 'collection') return { changed: false, container: null, key, reason: 'missingSeason' };
            const container = old;
            const aggregate = container.legacyAggregate && typeof container.legacyAggregate === 'object'
                ? { ...container.legacyAggregate }
                : {};
            const sigOf = snap => `${Number(snap.ts) || 0}|${snap.pos == null ? '' : Number(snap.pos)}|${String(snap.progress || '')}|${snap.completed === true ? 1 : 0}`;
            const existing = Array.isArray(aggregate.snapshots) ? aggregate.snapshots : [];
            const seen = new Set(existing.map(sigOf));
            const incoming = (Array.isArray(record.snapshots) ? record.snapshots : []).filter(snap => snap && typeof snap === 'object');
            const additions = incoming.filter(snap => !seen.has(sigOf(snap)));
            const thresholdChanged = record.hasReachedWatchThreshold === true && aggregate.hasReachedWatchThreshold !== true;
            const mediaTypeIncoming = String(record.mediaType || '');
            const mediaTypeChanged = !!mediaTypeIncoming
                && /电视剧|番剧|电影|纪录片/.test(mediaTypeIncoming)
                && mediaTypeIncoming !== String(container.mediaType || '');
            if (!additions.length && !thresholdChanged && !mediaTypeChanged) {
                return { changed: false, container: null, key, reason: 'noChange' };
            }
            const merged = new Map();
            for (const snap of [...existing, ...additions]) {
                const sig = sigOf(snap);
                const previous = merged.get(sig);
                if (!previous || String(snap.watchTimeStr || '').length > String(previous.watchTimeStr || '').length) merged.set(sig, snap);
            }
            aggregate.snapshots = RecordNormalizer.keepSnapshotsWithinLimit(
                [...merged.values()].sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0))
            );
            aggregate.watchCount = Math.max(Number(aggregate.watchCount) || 0, Number(record.watchCount) || 0, aggregate.snapshots.length);
            if (Number(record.lastTs || 0) >= Number(aggregate.lastTs || 0)) {
                aggregate.lastTs = Number(record.lastTs) || Number(aggregate.lastTs) || 0;
                aggregate.lastProgress = record.lastProgress || aggregate.lastProgress || '0%';
            }
            aggregate.hasReachedWatchThreshold = aggregate.hasReachedWatchThreshold === true || record.hasReachedWatchThreshold === true;
            if (!String(aggregate.title || '').trim()) aggregate.title = String(container.title || record.title || '').trim();
            container.legacyAggregate = aggregate;
            if (mediaTypeChanged) container.mediaType = mediaTypeIncoming;
            // 整季时间只在确实更晚时前移，避免把整季进度写回旧时间。
            return { changed: true, container: RecordNormalizer.normalize(container) || container, key };
        },

        // 注：写入整季聚合统一用 `upsertSeasonAggregate` 先算计划、再 `setCommitted` 落盘，
        // 不做“算一次、写一次”的二次覆盖，避免两次读取之间被别的标签页插队。

        // 监听其他标签页发来的记录变更，读取最新数据并更新当前标签的索引。
        initRemoteListener() {
            if (typeof GM_addValueChangeListener !== 'function') return;
            GM_addValueChangeListener(COLD_PRIMARY_MODE_KEY, (_key, _oldValue, enabled, remote) => {
                if (!remote || enabled !== true || !StorageRouter._isDatabaseOrigin()) return;
                StorageRouter.initialize().then(() => {
                    this.clearIndex();
                    HistoryViewIndex._rebuildAsync();
                    refreshOpenHistoryLists(true);
                }).catch(error => console.warn(`${TAG} 主存模式同步失败，待处理记录保留`, error));
            });
            GM_addValueChangeListener(RECORD_CHANGE_SIGNAL_KEY, (_key, _oldValue, newValue, remote) => {
                if (!remote || !newValue || !RecordKey.isRecordKey(newValue.key)) return;
                if (newValue.phase && newValue.phase !== 'committed') return;
                StorageRouter.refreshKey(newValue.key, newValue.phase === 'committed').then(value => {
                    this._refreshIndexKey(newValue.key);
                    HistoryViewIndex.updateKey(newValue.key, value, value === null);
                    this.notifyChange(newValue.key, 'remote');
                }).catch(error => console.warn(`${TAG} 跨标签页记录刷新失败：${newValue.key}`, error));
            });
        }
    };

    // ── 子模块 S1 · 事务与发布（StorageOperations）：跨标签页锁、提交广播、回读核验 ──
    // 锁顺序固定：维护锁 → 排序后的记录锁。底层事务不加锁，避免重入死锁。
    const StorageOperations = {
        _tail: Promise.resolve(),
        _warned: false,
        get crossTabSafe() { return typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'; },
        run(keys, action, exclusive = false) {
            const ids = [...new Set(keys)].sort();
            if (this.crossTabSafe) {
                const lockNext = index => index === ids.length ? action()
                    : navigator.locks.request(`bvh-record:${ids[index]}`, () => lockNext(index + 1));
                return navigator.locks.request('bvh-record-maintenance', { mode: exclusive ? 'exclusive' : 'shared' }, () => lockNext(0));
            }
            if (!this._warned) {
                this._warned = true;
                console.warn(`${TAG} 浏览器不支持 Web Locks，写入仅在本页串行；跨标签并发未保证。`);
            }
            const result = this._tail.catch(() => {}).then(action);
            this._tail = result.catch(() => {});
            return result;
        },
        async publish(key, operationId = '') {
            // 主存远端刷新使用已提交数据；待处理队列仍由原有恢复入口处理。
            if (StorageRouter.isPrimaryMode()) await StorageRouter.refreshKey(key, true);
            RecordStore._refreshIndexKey(key);
            HistoryViewIndex.updateKey(key, StorageRouter.getValue(key, null), StorageRouter.getValue(key, null) === null);
            RecordStore._clearExportedMark(key);
            RecordStore._broadcastCommitted(key, operationId);
        },
        async verifyRows(id, expected) {
            for (const [key, row] of expected) {
                const saved = await ColdArchiveStore.getRecord(id, key);
                if (!saved || JSON.stringify(saved.data) !== JSON.stringify(row.data)) throw new Error(`冷库回读核验失败：${key}`);
            }
        }
    };

    // ── 子模块 S2 · 冷库读写（ColdArchiveStore）：库发现、单条读写、合并与失效标记 ──
    // IndexedDB 冷层：自动发现已有库；不支持数据库枚举时使用 GM 目录。
    const ColdArchiveStore = {
        DB_PREFIX: 'bvh_cold_',
        DB_VERSION: 1,
        RECORDS_STORE: 'records',
        META_STORE: 'metadata',
        _directory() {
            const saved = GM_getValue(COLD_DIRECTORY_KEY, []);
            return Array.isArray(saved) ? saved.filter(item => item && typeof item.id === 'string' && item.name?.startsWith(this.DB_PREFIX)) : [];
        },
        async reconcileDirectory() {
            const known = new Map(this._directory().map(meta => [meta.id, meta]));
            const reconciled = new Map(known);
            const validated = new Set();
            const primaryId = GMNative.getValue(COLD_PRIMARY_DB_KEY, '');
            const markUnavailable = (id, meta, error, databaseMissing = false) => {
                const reason = error?.message || String(error || '冷库不可用');
                if (id !== primaryId && (Number(meta?.count) || 0) <= 0 && databaseMissing) {
                    reconciled.delete(id);
                    return;
                }
                reconciled.set(id, { ...meta, unavailable: true, unavailableReason: reason, databaseMissing });
            };
            const readMetadata = async (id, name) => {
                const db = await this._open({ id, name });
                try {
                    const dbMeta = await new Promise((resolve, reject) => {
                        const request = db.transaction(this.META_STORE, 'readonly').objectStore(this.META_STORE).get('database');
                        request.onsuccess = () => resolve(request.result || null);
                        request.onerror = () => reject(request.error || new Error('读取库元信息失败'));
                    });
                    if (!dbMeta) return null;
                    if (dbMeta.id !== id || dbMeta.name !== name || !name.startsWith(this.DB_PREFIX)) {
                        throw new Error('数据库元信息与数据库名称不匹配');
                    }
                    return dbMeta;
                } finally { db.close(); }
            };

            if (typeof indexedDB.databases === 'function') {
                try {
                    const databases = await indexedDB.databases();
                    const databaseNames = new Set(databases.map(info => String(info?.name || '')));
                    for (const [id, meta] of known) {
                        if (databaseNames.has(meta.name)) continue;
                        validated.add(id);
                        markUnavailable(id, meta, new Error('冷库目录存在，但数据库已丢失'), true);
                    }
                    for (const info of databases) {
                        const name = String(info?.name || '');
                        if (!name.startsWith(this.DB_PREFIX)) continue;
                        const id = name.slice(this.DB_PREFIX.length);
                        if (!id) continue;
                        try {
                            const dbMeta = await readMetadata(id, name);
                            if (dbMeta) reconciled.set(id, { ...dbMeta, unavailable: false, unavailableReason: '', metadataMissing: false, databaseMissing: false });
                            else reconciled.set(id, {
                                ...(known.get(id) || { id, name, createdAt: 0, archivedAt: 0, count: 0, minTs: 0, maxTs: 0 }),
                                unavailable: false,
                                unavailableReason: '',
                                databaseMissing: false,
                                metadataMissing: true
                            });
                            validated.add(id);
                        } catch (error) {
                            markUnavailable(id, known.get(id) || { id, name }, error);
                            console.warn(`${TAG} 无法自动识别冷库 ${name}`, error);
                        }
                    }
                } catch (error) {
                    console.warn(`${TAG} IndexedDB 数据库枚举不可用，使用已登记冷库目录`, error);
                }
            }

            for (const [id, meta] of known) {
                if (validated.has(id)) continue;
                try {
                    const dbMeta = await readMetadata(id, meta.name);
                    if (dbMeta) reconciled.set(id, { ...meta, ...dbMeta, unavailable: false, unavailableReason: '', metadataMissing: false, databaseMissing: false });
                    else reconciled.set(id, { ...meta, unavailable: false, unavailableReason: '', metadataMissing: true, databaseMissing: false });
                } catch (error) {
                    markUnavailable(id, meta, error);
                    console.warn(`${TAG} 无法校验冷库目录项 ${meta.name}`, error);
                }
            }
            this._saveDirectory([...reconciled.values()]);
            return this.list();
        },
        async deleteEmptyDatabases() {
            return StorageOperations.run([], () => this._deleteEmptyDatabases(), true);
        },
        async _deleteEmptyDatabases() {
            await this.reconcileDirectory();
            const removed = [];
            for (const meta of this._directory()) {
                // 主库存储连接仍在使用，空主库也必须保留。
                if (meta.id === GMNative.getValue(COLD_PRIMARY_DB_KEY, '') || meta.id === StorageRouter._activeId) continue;
                if (meta.unavailable) continue;
                const db = await this._open(meta);
                let count;
                try {
                    count = await new Promise((resolve, reject) => {
                        const request = db.transaction(this.RECORDS_STORE, 'readonly').objectStore(this.RECORDS_STORE).count();
                        request.onsuccess = () => resolve(Number(request.result) || 0);
                        request.onerror = () => reject(request.error || new Error('检查冷库记录数失败'));
                    });
                } finally { db.close(); }
                if (count !== 0) continue;
                await new Promise((resolve, reject) => {
                    const request = indexedDB.deleteDatabase(meta.name);
                    request.onsuccess = resolve;
                    request.onerror = () => reject(request.error || new Error(`删除空冷库失败：${meta.name}`));
                    request.onblocked = () => reject(new Error(`冷库 ${meta.name} 正被其他页面使用；关闭其他 B 站页面后重试`));
                });
                removed.push(meta.id);
                this._saveDirectory(this._directory().filter(item => item.id !== meta.id));
            }
            if (removed.length) {
                const settings = GM_getValue(COLD_ARCHIVE_SETTINGS_KEY, {}) || {};
                if (removed.includes(settings.targetId)) {
                    const next = this.list()[0];
                    GM_setValue(COLD_ARCHIVE_SETTINGS_KEY, { ...settings, targetId: next?.id || '' });
                    CONFIG.COLD_ARCHIVE_TARGET_ID = next?.id || '';
                }
            }
            return { removed, remaining: this.list() };
        },
        async removeMissingDatabaseRegistration(id) {
            if (location.hostname !== 'www.bilibili.com' || location.protocol !== 'https:') {
                throw new Error('请到 B 站历史页面移除旧库登记');
            }
            await this.reconcileDirectory();
            const meta = this.getMeta(id);
            if (!meta) throw new Error('旧冷库登记不存在，可能已被自动清理');
            if (meta.id === GMNative.getValue(COLD_PRIMARY_DB_KEY, '') || meta.id === StorageRouter._activeId) {
                throw new Error('主存库或正在使用的冷库不能移除');
            }
            if (!meta.unavailable || meta.databaseMissing !== true) {
                throw new Error('只能移除已确认不存在的旧冷库登记；实际存在但结构异常的数据库需先导出或修复');
            }
            if (typeof indexedDB.databases !== 'function') {
                throw new Error('当前浏览器不能可靠枚举数据库，无法确认旧库已不存在，因此不移除登记');
            }
            const databases = await indexedDB.databases();
            if (databases.some(info => String(info?.name || '') === meta.name)) {
                throw new Error('数据库实体仍然存在，已停止移除；请先刷新数据库信息');
            }
            const current = this.getMeta(id);
            if (id === GMNative.getValue(COLD_PRIMARY_DB_KEY, '') || id === StorageRouter._activeId) {
                throw new Error('该冷库已成为主存库或活动库，已停止移除');
            }
            if (!current || current.name !== meta.name || !current.unavailable || !current.databaseMissing) {
                throw new Error('冷库登记状态已变化，请刷新数据库信息后重试');
            }
            this._saveDirectory(this._directory().filter(item => item.id !== id));
            const settings = GM_getValue(COLD_ARCHIVE_SETTINGS_KEY, {}) || {};
            if (settings.targetId === id || CONFIG.COLD_ARCHIVE_TARGET_ID === id) {
                const next = this.list().find(item => !item.unavailable);
                GM_setValue(COLD_ARCHIVE_SETTINGS_KEY, { ...settings, targetId: next?.id || '', updatedAt: Date.now() });
                CONFIG.COLD_ARCHIVE_TARGET_ID = next?.id || '';
            }
            return meta;
        },
        _saveDirectory(items) {
            GM_setValue(COLD_DIRECTORY_KEY, items);
        },
        _makeId() {
            const random = typeof crypto?.randomUUID === 'function'
                ? crypto.randomUUID().replace(/-/g, '')
                : `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
            return `${Date.now().toString(36)}_${random}`;
        },
        async _open(meta, create = false) {
            if (!window.indexedDB) throw new Error('当前浏览器不支持 IndexedDB');
            return new Promise((resolve, reject) => {
                const request = indexedDB.open(meta.name, this.DB_VERSION);
                let upgradeFailed = false;
                request.onupgradeneeded = () => {
                    // 目录中的库如果已被浏览器清除，不能在查询/归档时悄悄重建一个空库。
                    if (!create) {
                        upgradeFailed = true;
                        request.transaction.abort();
                        return;
                    }
                    const db = request.result;
                    if (!db.objectStoreNames.contains(this.RECORDS_STORE)) {
                        const store = db.createObjectStore(this.RECORDS_STORE, { keyPath: 'key' });
                        store.createIndex('lastTs', 'lastTs', { unique: false });
                    }
                    if (!db.objectStoreNames.contains(this.META_STORE)) db.createObjectStore(this.META_STORE, { keyPath: 'key' });
                };
                request.onsuccess = () => {
                    const db = request.result;
                    if (!db.objectStoreNames.contains(this.RECORDS_STORE) || !db.objectStoreNames.contains(this.META_STORE)) {
                        db.close();
                        reject(new Error('冷库结构缺失，请检查浏览器的站点数据'));
                        return;
                    }
                    db.onversionchange = () => db.close();
                    resolve(db);
                };
                request.onerror = () => reject(upgradeFailed
                    ? new Error('冷库目录存在，但数据库已丢失；请先从备份导入新冷库')
                    : (request.error || new Error(create ? '创建冷库失败' : '冷库无法打开，请检查浏览器的站点数据')));
                request.onblocked = () => reject(new Error('冷库正在被其他标签页占用，请关闭其他历史页后重试'));
            });
        },
        async create() {
            const id = this._makeId();
            const meta = { id, name: `${this.DB_PREFIX}${id}`, createdAt: Date.now(), archivedAt: 0, count: 0, minTs: 0, maxTs: 0 };
            if (this._directory().some(item => item.name === meta.name)) throw new Error('数据库名冲突，请重新创建冷库');
            const db = await this._open(meta, true);
            try {
                await new Promise((resolve, reject) => {
                    const tx = db.transaction(this.META_STORE, 'readwrite');
                    tx.objectStore(this.META_STORE).put({ key: 'database', ...meta });
                    tx.oncomplete = resolve;
                    tx.onerror = () => reject(tx.error || new Error('写入冷库元数据失败'));
                    tx.onabort = () => reject(tx.error || new Error('写入冷库元数据已中止'));
                });
            } finally { db.close(); }
            const directory = this._directory();
            directory.push(meta);
            this._saveDirectory(directory);
            return meta;
        },
        list() {
            return this._directory().sort((a, b) => Number(b.archivedAt || b.createdAt) - Number(a.archivedAt || a.createdAt));
        },
        getMeta(id) {
            return this._directory().find(item => item.id === id) || null;
        },
        _recordTimestampRange(data) {
            let minTs = 0, maxTs = 0;
            const collect = value => {
                if (!value || typeof value !== 'object') return;
                const add = raw => {
                    const ts = Number(raw);
                    if (!Number.isFinite(ts) || ts <= 0) return;
                    if (!minTs || ts < minTs) minTs = ts;
                    if (ts > maxTs) maxTs = ts;
                };
                (Array.isArray(value.snapshots) ? value.snapshots : []).forEach(snapshot => add(snapshot?.ts));
                add(value.lastTs);
            };
            if (data?.type === 'collection') {
                collect(data.legacyAggregate);
                (data.parts || []).forEach(collect);
            } else collect(data);
            return { minTs, maxTs };
        },
        async putRecords(id, records, options = {}) {
            return StorageOperations.run(records.map(row => row.key), () => this._putRecords(id, records, options));
        },
        async _putRecords(id, records, { skipExisting = false, mergeExisting = false, preferIncomingTitle = false } = {}) {
            const meta = this.getMeta(id);
            if (!meta) throw new Error('所选冷库不存在');
            const db = await this._open(meta);
            try {
                // Records and their directory metadata must commit together. A retry after
                // a failed GM directory write can then reconcile from the committed DB.
                const result = await new Promise((resolve, reject) => {
                    const tx = db.transaction([this.RECORDS_STORE, this.META_STORE], 'readwrite');
                    const store = tx.objectStore(this.RECORDS_STORE);
                    const insertedKeys = [];
                    const existingKeys = [];
                    const writtenRecords = new Map();
                    let pendingMerges = 0;
                    let metadataStarted = false;
                    let updated;
                    const writeValue = (record, existing = null) => {
                        const data = mergeExisting && existing
                            ? StorageRouter._mergeRecords(record.key, existing.data, record.data)
                            : RecordNormalizer.normalize(record.data);
                        if (preferIncomingTitle && existing && typeof record.data.title === 'string' && record.data.title.trim()) {
                            // 合集容器按 titleSource 等级比较（video < official < collection）；
                            // 扁平记录沿用“player 标题 > official”的旧优先级。低等级永远压不掉高等级标题。
                            const titlePriority = value => {
                                if (!value || !String(value?.title || '').trim()) return 0;
                                if (value.type === 'collection') return CONTAINER_TITLE_RANK[value.titleSource] || CONTAINER_TITLE_RANK.official;
                                return value.titleSource === 'official' ? 1 : 2;
                            };
                            if (titlePriority(record.data) >= titlePriority(existing.data)
                                && Number(record.data.lastTs) > Number(existing.data.lastTs)) {
                                data.title = record.data.title;
                                if (CONTAINER_TITLE_SOURCES.includes(record.data.titleSource)) data.titleSource = record.data.titleSource;
                                else delete data.titleSource;
                            }
                        }
                        const range = this._recordTimestampRange(data);
                        const value = { key: record.key, data, lastTs: range.maxTs };
                        const request = store.put(value);
                        request.onsuccess = () => {
                            writtenRecords.set(record.key, value);
                            if (mergeExisting && existing) existingKeys.push(record.key);
                            else insertedKeys.push(record.key);
                            pendingMerges--;
                            startMetadataWhenReady();
                        };
                        request.onerror = () => { pendingMerges--; };
                    };
                    const startMetadataWhenReady = () => {
                        if (!mergeExisting || pendingMerges !== 0 || metadataStarted) return;
                        metadataStarted = true;
                        rebuildMetadata();
                    };
                    const rebuildMetadata = () => {
                        let count = 0, minTs = 0, maxTs = 0;
                        const cursorRequest = store.openCursor();
                        cursorRequest.onsuccess = () => {
                            const cursor = cursorRequest.result;
                            if (!cursor) {
                                updated = { ...meta, count, minTs, maxTs, archivedAt: Date.now() };
                                tx.objectStore(this.META_STORE).put({ ...updated, key: 'database' });
                                return;
                            }
                            count++;
                            const range = this._recordTimestampRange(cursor.value.data);
                            if (range.minTs && (!minTs || range.minTs < minTs)) minTs = range.minTs;
                            if (range.maxTs > maxTs) maxTs = range.maxTs;
                            cursor.continue();
                        };
                        cursorRequest.onerror = () => { tx.abort(); };
                    };
                    tx.oncomplete = () => resolve({ insertedKeys, existingKeys, meta: updated, writtenRecords });
                    tx.onabort = () => reject(tx.error || new Error('冷库写入已中止'));
                    tx.onerror = () => reject(tx.error || new Error('写入冷库事务失败'));
                    for (const record of records) {
                        if (!record || !RecordKey.isRecordKey(record.key) || !record.data) continue;
                        if (mergeExisting) {
                            pendingMerges++;
                            const getRequest = store.get(record.key);
                            getRequest.onsuccess = () => writeValue(record, getRequest.result || null);
                            getRequest.onerror = () => { pendingMerges--; tx.abort(); };
                            continue;
                        }
                        const value = { key: record.key, data: record.data, lastTs: Number(record.lastTs) || 0 };
                        const request = skipExisting ? store.add(value) : store.put(value);
                        request.onsuccess = () => insertedKeys.push(record.key);
                        if (skipExisting) request.onerror = event => {
                            if (request.error?.name !== 'ConstraintError') return;
                            existingKeys.push(record.key);
                            event.preventDefault();
                            event.stopPropagation();
                        };
                    }
                    if (mergeExisting) {
                        startMetadataWhenReady();
                        return;
                    }
                    // Rebuild metadata from committed rows, including existing duplicate keys.
                    // This repairs a stale GM directory after an earlier interrupted run.
                    let count = 0, minTs = 0, maxTs = 0;
                    const cursorRequest = store.openCursor();
                    cursorRequest.onsuccess = () => {
                        const cursor = cursorRequest.result;
                        if (!cursor) {
                            updated = { ...meta, count, minTs, maxTs, archivedAt: Date.now() };
                            tx.objectStore(this.META_STORE).put({ ...updated, key: 'database' });
                            return;
                        }
                        count++;
                        const range = this._recordTimestampRange(cursor.value.data);
                        if (range.minTs && (!minTs || range.minTs < minTs)) minTs = range.minTs;
                        if (range.maxTs > maxTs) maxTs = range.maxTs;
                        cursor.continue();
                    };
                });
                // If GM_setValue fails, callers retain hot records. The IDB metadata is
                // already durable and a subsequent attempt can safely reconcile it.
                this._saveDirectory(this._directory().map(item => item.id === id ? result.meta : item));
                return {
                    inserted: result.insertedKeys.length,
                    insertedKeys: result.insertedKeys,
                    existingKeys: result.existingKeys,
                    writtenRecords: result.writtenRecords
                };
            } finally {
                db.close();
            }
        },
        async count(id) {
            const meta = this.getMeta(id);
            if (!meta) return 0;
            const db = await this._open(meta);
            try {
                return await new Promise((resolve, reject) => {
                    const request = db.transaction(this.RECORDS_STORE, 'readonly').objectStore(this.RECORDS_STORE).count();
                    request.onsuccess = () => resolve(request.result || 0);
                    request.onerror = () => reject(request.error || new Error('读取冷库数量失败'));
                });
            } finally { db.close(); }
        },
        async readRecords(id) {
            const meta = this.getMeta(id);
            if (!meta) throw new Error('冷库目录已变更，请刷新设置后重试');
            const db = await this._open(meta);
            try {
                return await new Promise((resolve, reject) => {
                    const records = [];
                    const request = db.transaction(this.RECORDS_STORE, 'readonly').objectStore(this.RECORDS_STORE).openCursor();
                    request.onsuccess = () => {
                        const cursor = request.result;
                        if (!cursor) { resolve(records); return; }
                        records.push(cursor.value);
                        cursor.continue();
                    };
                    request.onerror = () => reject(request.error || new Error('读取冷库失败'));
                });
            } finally { db.close(); }
        },
        // 逐行扫描一个冷库，边读边把行交给 onRow，不在内存里攒整库副本。
        // readRecords 会把整个库读成一个数组，冷库上万条时峰值很高；这里只做"按条件筛候选"
        // 这类只需要个别字段的事，攒候选由调用方自己决定。
        // 有上限也有超时：一个库扫不完总比整个功能卡死好，返回 stopped 说明是超时、超上限
        // 还是库本身不可用，调用方据此提示用户。
        async scanRecords(id, { onRow = null, limitRows = 20000, timeoutMs = 8000 } = {}) {
            const meta = this.getMeta(id);
            if (!meta) return { scanned: 0, stopped: 'missing' };
            const db = await this._open(meta);
            const deadline = Date.now() + Math.max(500, Number(timeoutMs) || 8000);
            let scanned = 0;
            let stopped = '';
            try {
                await new Promise((resolve, reject) => {
                    const request = db.transaction(this.RECORDS_STORE, 'readonly').objectStore(this.RECORDS_STORE).openCursor();
                    request.onsuccess = () => {
                        const cursor = request.result;
                        if (!cursor) { resolve(); return; }
                        scanned += 1;
                        if (scanned > limitRows) { stopped = 'limit'; resolve(); return; }
                        if (Date.now() > deadline) { stopped = 'timeout'; resolve(); return; }
                        try { onRow?.(cursor.value); } catch (_) { /* 单行出错不该中断整轮扫描 */ }
                        cursor.continue();
                    };
                    request.onerror = () => reject(request.error || new Error('读取冷库失败'));
                });
            } catch (error) {
                stopped = String(error?.message || error || '读取冷库失败');
            } finally { db.close(); }
            return { scanned, stopped };
        },
        async getRecord(id, key) {
            const meta = this.getMeta(id);
            if (!meta) throw new Error('所选冷库不存在');
            const db = await this._open(meta);
            try {
                return await new Promise((resolve, reject) => {
                    const request = db.transaction(this.RECORDS_STORE, 'readonly').objectStore(this.RECORDS_STORE).get(key);
                    request.onsuccess = () => resolve(request.result || null);
                    request.onerror = () => reject(request.error || new Error('读取冷库记录失败'));
                });
            } finally { db.close(); }
        },
        // 这条记录可能同时躺在多个冷库里；逐个点读，返回 { ids, data（多库合并后） }。
        // 每库只开一次连接、一次批量 get，不遍历整库——用于“归档记录就地纠错”。
        async locateRecords(keys) {
            const wanted = [...new Set((Array.isArray(keys) ? keys : [keys])
                .filter(key => typeof key === 'string' && key))];
            const located = new Map();
            if (!wanted.length) return located;
            for (const meta of this.list()) {
                if (!meta || meta.unavailable) continue;
                let db = null;
                try {
                    db = await this._open(meta);
                    const rows = await Promise.all(wanted.map(key => new Promise((resolve, reject) => {
                        const request = db.transaction(this.RECORDS_STORE, 'readonly').objectStore(this.RECORDS_STORE).get(key);
                        request.onsuccess = () => resolve({ key, row: request.result || null });
                        request.onerror = () => reject(request.error || new Error('读取冷库记录失败'));
                    })));
                    for (const { key, row } of rows) {
                        if (!row || !row.data) continue;
                        const normalized = RecordNormalizer.normalize(row.data);
                        if (!normalized) continue;
                        const entry = located.get(key) || { ids: [], data: null };
                        if (!entry.ids.includes(meta.id)) entry.ids.push(meta.id);
                        entry.data = entry.data ? StorageRouter._mergeRecords(key, entry.data, normalized) : normalized;
                        located.set(key, entry);
                    }
                } catch (error) {
                    console.warn(`${TAG} 冷库点读失败，跳过该库：${meta.id}`, error);
                } finally {
                    if (db) { try { db.close(); } catch (_) {} }
                }
            }
            return located;
        },
        // 归档记录就地纠正合集标题：只改标题与缺省的归属元数据，不搬回热层、不动观看事实。
        // 调用方必须确认 incoming 是“真合集名”（collectionTitleVerified）；低等级来源绝不进这里。
        async applyCollectionTitleToArchived(key, incoming = {}) {
            const title = String(incoming.title || '').trim();
            if (!title) return { changed: false, reason: 'noTitle' };
            const entry = (await this.locateRecords([key])).get(key);
            if (!entry || !entry.data) return { changed: false, reason: 'missing' };

            const rewrite = value => {
                const current = StorageRouter._clone(value);
                if (!current) return null;
                if (current.type === 'collection') {
                    const changedTitle = applyContainerTitle(current, title, incoming.titleSource || 'collection');
                    let changed = changedTitle;
                    if (!current.collectionKey && incoming.collectionKey) { current.collectionKey = incoming.collectionKey; changed = true; }
                    if (!current.authorName && incoming.authorName) { current.authorName = incoming.authorName; changed = true; }
                    // 容器里的分集标题同样做一次自检：被写成合集名的那几条改成自己的小合集名/第N集。
                    if (repairCollectionPartTitles(current)) changed = true;
                    return changed ? current : null;
                }
                const currentTitle = String(current.collectionTitle || '').trim();
                // 已经是确认过的合集名、但名字不同：不自动推翻，留给人工体检判断。
                if (current.collectionTitleVerified === true && currentTitle && currentTitle !== title) return null;
                let changed = false;
                if (currentTitle !== title) { current.collectionTitle = title; changed = true; }
                if (current.collectionTitleVerified !== true) { current.collectionTitleVerified = true; changed = true; }
                if (!current.collectionKey && incoming.collectionKey) { current.collectionKey = incoming.collectionKey; changed = true; }
                if (!current.authorName && incoming.authorName) { current.authorName = incoming.authorName; changed = true; }
                return changed ? current : null;
            };

            // 先按合并后的当前值试算，没变化就不写盘（避免每次打开视频页都碰一遍冷库）。
            if (!rewrite(entry.data)) return { changed: false, reason: 'noChange' };
            await this.updateMergedRecord(entry.ids, key, latest => {
                const next = rewrite(latest);
                return next || latest;
            });
            return { changed: true, ids: entry.ids.slice() };
        },
        // 只读收集冷库里所有合集容器（不写盘）。分组与纠偏由 reconcileCollectionTitlesNow 统一做：
        // 容器可能一半在冷库、一半在热层，必须在两层合并后按 collectionKey 才能凑成同一组。
        async collectCollectionContainers(limitRows = 8000, onProgress, timeoutMs = 8000) {
            if (!StorageRouter._isDatabaseOrigin()) return { containers: [], reason: 'origin', scanned: 0, databases: 0 };
            const timeout = (promise) => {
                let timer = 0;
                const guard = new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error(`等待 ${timeoutMs}ms 无响应`)), timeoutMs);
                });
                return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
            };
            const containers = [];
            const seen = new Set();
            let scanned = 0;
            const metaList = this.list().filter(meta => meta && !meta.unavailable);
            onProgress?.({ phase: 'start', total: metaList.length, scanned: 0 });
            if (!metaList.length) onProgress?.({ phase: 'empty', total: 0, scanned: 0 });
            let dbIndex = 0;
            for (const meta of metaList) {
                dbIndex++;
                onProgress?.({ phase: 'read', index: dbIndex, total: metaList.length, scanned });
                let rows = [];
                try {
                    // 某个库的 IDB 请求不回调（被别的标签页占用/库已失效）时不能把整趟拖死，超时就跳过。
                    rows = await timeout(this.readRecords(meta.id));
                } catch (error) {
                    console.warn(`${TAG} 冷库容器标题对齐：跳过不可读库 ${meta.id}`, error);
                    continue;
                }
                for (const row of rows) {
                    scanned++;
                    if (scanned > limitRows) return { containers, reason: 'tooLarge', scanned, databases: metaList.length };
                    // 每 300 条让出一次主线程：否则几千条归一化会把转圈动画冻住，看起来像卡死。
                    if (scanned % 300 === 0) {
                        await new Promise(resolve => setTimeout(resolve, 0));
                        onProgress?.({ phase: 'read', index: dbIndex, total: metaList.length, scanned });
                    }
                    const normalized = RecordNormalizer.normalize(row.data);
                    if (!normalized || normalized.type !== 'collection') continue;
                    const groupKey = String(normalized.collectionKey || '').trim();
                    if (!groupKey) continue;
                    // 老记录可能同时有 title（被视频名覆盖）与 collectionTitle（真合集名），把后者带出来做候选。
                    const rawAlt = typeof row.data?.collectionTitle === 'string' ? row.data.collectionTitle.trim() : '';
                    // 同一个键在多个库各有一份：只留一份，避免同容器被判成两条。
                    const dedupe = `${groupKey}\u0000${row.key}`;
                    if (seen.has(dedupe)) continue;
                    seen.add(dedupe);
                    containers.push({
                        ...normalized,
                        key: row.key,
                        collectionKey: groupKey,
                        ...(rawAlt && rawAlt !== String(normalized.title || '').trim() ? { altTitle: rawAlt } : {})
                    });
                }
            }
            return { containers, reason: '', scanned, databases: metaList.length };
        },
        // 冷库侧按键写回标题（跨层编排用；容器级的等级规则仍在 applyCollectionTitleToArchived 里）。
        async applyTitleToArchivedContainer(key, title) {
            try {
                return await this.applyCollectionTitleToArchived(key, { title, titleSource: 'official' });
            } catch (error) {
                console.warn(`${TAG} 冷库容器标题对齐未完成，保留原值：${key}`, error);
                return { changed: false };
            }
        },
        async updateRecord(id, key, update) {
            const meta = this.getMeta(id);
            if (!meta) throw new Error('所选冷库不存在');
            const db = await this._open(meta);
            try {
                return await new Promise((resolve, reject) => {
                    const tx = db.transaction(this.RECORDS_STORE, 'readwrite');
                    const store = tx.objectStore(this.RECORDS_STORE);
                    const request = store.get(key);
                    let changed = false;
                    request.onsuccess = () => {
                        if (!request.result) return;
                        const next = update(request.result.data);
                        if (!next) return;
                        const data = RecordNormalizer.normalize(next);
                        if (!data) return;
                        store.put({ key, data, lastTs: this._recordTimestampRange(data).maxTs });
                        changed = true;
                    };
                    tx.oncomplete = () => resolve(changed);
                    tx.onerror = () => reject(tx.error || new Error('更新冷库记录失败'));
                    tx.onabort = () => reject(tx.error || new Error('更新冷库记录已中止'));
                });
            } finally { db.close(); }
        },
        async deleteRecord(id, key, update = null) {
            return StorageOperations.run([key], () => this._deleteRecord(id, key, update));
        },
        async _deleteRecord(id, key, update = null, expectedData = undefined) {
            const meta = this.getMeta(id);
            if (!meta) throw new Error('所选冷库不存在');
            const db = await this._open(meta);
            try {
                const changed = await new Promise((resolve, reject) => {
                    const tx = db.transaction([this.RECORDS_STORE, this.META_STORE], 'readwrite');
                    const store = tx.objectStore(this.RECORDS_STORE);
                    const request = store.get(key);
                    let removed = false;
                    request.onsuccess = () => {
                        if (!request.result) return;
                        if (expectedData !== undefined && JSON.stringify(request.result.data) !== expectedData) return;
                        if (update) {
                            const next = update(request.result.data);
                            if (next) {
                                const data = RecordNormalizer.normalize(next);
                                store.put({ key, data, lastTs: this._recordTimestampRange(data).maxTs });
                                removed = true;
                                return;
                            }
                        }
                        store.delete(key);
                        removed = true;
                        const countRequest = store.count();
                        countRequest.onsuccess = () => {
                            const updated = { ...meta, count: countRequest.result, archivedAt: Date.now() };
                            tx.objectStore(this.META_STORE).put({ ...updated, key: 'database' });
                        };
                    };
                    tx.oncomplete = () => resolve(removed);
                    tx.onerror = () => reject(tx.error || new Error('删除冷库记录失败'));
                    tx.onabort = () => reject(tx.error || new Error('删除冷库记录已中止'));
                });
                if (changed) await this.reconcileDirectory();
                return changed;
            } finally { db.close(); }
        },
        // silent：批量任务（如补齐封面）逐条写入时不要每写一条就刷新列表，
        // 否则几百条下来页面一直在重渲染，滚动位置也会来回跳。调用方负责最后刷新一次。
        async updateMergedRecord(ids, key, update, { silent = false } = {}) {
            return StorageOperations.run([key], async () => {
                try { return await this._updateMergedRecord(ids, key, update); }
                finally { if (!silent) refreshOpenHistoryLists(true); }
            });
        },
        async _updateMergedRecord(ids, key, update) {
            const sourceIds = [...new Set((Array.isArray(ids) ? ids : [ids]).filter(Boolean))];
            if (!sourceIds.length) throw new Error('冷库来源不存在');
            let merged = null;
            for (const id of sourceIds) {
                const row = await this.getRecord(id, key);
                if (row?.data) merged = merged ? StorageRouter._mergeRecords(key, merged, row.data) : row.data;
            }
            if (!merged) return false;
            const next = update(RecordNormalizer.normalize(merged));
            if (!next) {
                await this._deleteMergedRecord(sourceIds, key);
                return true;
            }
            const data = RecordNormalizer.normalize(next);
            const failed = [];
            for (const id of sourceIds) {
                try {
                    await this._putRecords(id, [{ key, data, lastTs: this._recordTimestampRange(data).maxTs }]);
                    await StorageOperations.verifyRows(id, new Map([[key, { data }]]));
                } catch (error) { failed.push(`${id}：${error.message}`); }
            }
            RecordStore._clearExportedMark(key);
            if (failed.length) throw new Error(`冷库修改未全部完成；失败库：${failed.join('；')}`);
            await StorageOperations.publish(key);
            return true;
        },
        async deleteMergedRecord(ids, key) {
            return StorageOperations.run([key], async () => {
                try { return await this._deleteMergedRecord(ids, key); }
                finally { refreshOpenHistoryLists(true); }
            });
        },
        async _deleteMergedRecord(ids, key, notify = true) {
            const sourceIds = [...new Set((Array.isArray(ids) ? ids : [ids]).filter(Boolean))];
            let changed = false;
            const failed = [];
            for (const id of sourceIds) {
                try {
                    changed = await this._deleteRecord(id, key) || changed;
                    if (await this.getRecord(id, key)) throw new Error('删除后记录仍存在');
                } catch (error) { failed.push(`${id}：${error.message}`); }
            }
            RecordStore._clearExportedMark(key);
            if (failed.length) throw new Error(`冷库删除未全部完成；失败库：${failed.join('；')}`);
            if (changed && notify) await StorageOperations.publish(key);
            return changed;
        },
        async search(query, hotKeys = new Set()) {
            const recordsByKey = new Map();
            const sourceDatabases = StorageRouter.isPrimaryMode()
                ? [this.getMeta(GMNative.getValue(COLD_PRIMARY_DB_KEY, ''))].filter(Boolean)
                : this.list().filter(meta => !meta.unavailable);
            for (const meta of sourceDatabases) {
                const db = await this._open(meta);
                try {
                    await new Promise((resolve, reject) => {
                        const request = db.transaction(this.RECORDS_STORE, 'readonly').objectStore(this.RECORDS_STORE).openCursor();
                        request.onsuccess = () => {
                            const cursor = request.result;
                            if (!cursor) { resolve(); return; }
                            const row = cursor.value;
                            if (row && RecordKey.isRecordKey(row.key)) {
                                const previous = recordsByKey.get(row.key);
                                recordsByKey.set(row.key, {
                                    data: previous ? StorageRouter._mergeRecords(row.key, previous.data, row.data) : row.data,
                                    databaseIds: [...(previous?.databaseIds || []), meta.id]
                                });
                            }
                            cursor.continue();
                        };
                        request.onerror = () => reject(request.error || new Error('搜索冷库失败'));
                    });
                } finally { db.close(); }
            }
            const results = [];
            const seenItems = new Set(hotKeys);
            for (const [key, record] of recordsByKey) {
                for (const item of RecordNormalizer.expandToIndexItems(key, record.data)) {
                    if (seenItems.has(item.key)) continue;
                    seenItems.add(item.key);
                    results.push({ ...item, _coldDatabaseId: record.databaseIds[0], _coldDatabaseIds: record.databaseIds });
                }
            }
            const index = { itemsByKey: Object.fromEntries(results.map(item => [item.key, item])), sortedKeys: results.map(item => item.key) };
            const matcher = HistoryListRenderer._buildRecordMatcher(query, index);
            const matchedCount = results.reduce((count, item) => count + (matcher(item) ? 1 : 0), 0);
            return { index, matcher, matchedCount };
        },
        async importFile(id, file) {
            const raw = JSON.parse(await file.text());
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('JSON 顶层必须是对象');
            const source = raw.format === 'bvh-cold-backup' && raw.records && typeof raw.records === 'object'
                ? raw.records
                : raw.format === 'bvh-history-backup' && raw.records && typeof raw.records === 'object'
                    ? raw.records : raw;
            const incoming = new Map();
            Object.keys(source).forEach(sourceKey => {
                const entry = source[sourceKey];
                const key = RecordKey.isRecordKey(sourceKey) ? sourceKey : (RecordKey.isRecordKey(entry?.key) ? entry.key : null);
                if (!key) return;
                const rawData = entry && typeof entry === 'object' && Object.prototype.hasOwnProperty.call(entry, 'data') ? entry.data : entry;
                const data = RecordNormalizer.normalize(rawData);
                if (!data) return;
                incoming.set(key, incoming.has(key) ? StorageRouter._mergeRecords(key, incoming.get(key), data) : data);
            });
            return StorageOperations.run([...incoming.keys()], async () => {
                const records = [...incoming].map(([key, data]) => ({ key, data, lastTs: this._recordTimestampRange(data).maxTs }));
                const result = await this._putRecords(id, records, { mergeExisting: true });
                await StorageOperations.verifyRows(id, result.writtenRecords);
                for (const key of incoming.keys()) await StorageOperations.publish(key);
                return { read: incoming.size, inserted: result.inserted, merged: result.existingKeys.length, keys: [...incoming.keys()] };
            });
        },
        readHold() {
            const raw = GM_getValue(COLD_HOLD_KEY, null);
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
            const hold = {};
            for (const [key, entry] of Object.entries(raw)) {
                const at = Number(entry?.at);
                if (!RecordKey.isRecordKey(key) || !Number.isFinite(at) || at <= 0) continue;
                hold[key] = { at, coldId: typeof entry.coldId === 'string' ? entry.coldId : '' };
            }
            return hold;
        },
        writeHold(hold) {
            const entries = Object.entries(hold || {});
            if (!entries.length) { GM_deleteValue(COLD_HOLD_KEY); return; }
            GM_setValue(COLD_HOLD_KEY, Object.fromEntries(entries));
        },
        // 归档后热层的延迟删除：到期时把热层当前值再归档一次（宽限期内可能又看了同一条），
        // 回读校验通过才删热层，避免把宽限期里新增的观看丢掉。
        async releaseHeldRecords({ retainDays = CONFIG.COLD_HOT_RETAIN_DAY, targetId = null } = {}) {
            const days = Math.max(0, Number(retainDays) || 0);
            const fallbackMeta = this.getMeta(targetId || CONFIG.COLD_ARCHIVE_TARGET_ID);
            const hold = this.readHold();
            const now = Date.now();
            const due = Object.keys(hold).filter(key => now - hold[key].at >= days * 86400000);
            let released = 0;
            let kept = 0;
            for (const key of due) {
                // 每条按它当初归档进的那个库校验；库没了就退回默认目标库。
                const meta = this.getMeta(hold[key].coldId) || fallbackMeta;
                if (!meta) { kept++; continue; }
                const raw = GM_getValue(key, null);
                if (raw === null || raw === undefined) { delete hold[key]; continue; }
                const data = RecordNormalizer.normalize(raw);
                if (!data) { delete hold[key]; continue; }
                try {
                    const item = { key, data, lastTs: this._recordTimestampRange(data).maxTs };
                    const writeResult = await this._putRecords(meta.id, [item], { mergeExisting: true, preferIncomingTitle: true });
                    const expected = writeResult.writtenRecords.get(key);
                    const row = await this.getRecord(meta.id, key);
                    if (!row || !expected || JSON.stringify(row.data) !== JSON.stringify(expected.data)) throw new Error('冷库回读校验失败，热层记录已保留');
                    if (RecordStore.deleteRaw(key, JSON.stringify(raw), { hotOnly: true })) { released++; delete hold[key]; } else { kept++; }
                } catch (error) {
                    kept++;
                    reportError('E4002', `热层延迟删除失败：${key}｜${error?.message || String(error)}`, { where: 'releaseHold', silent: true });
                }
            }
            this.writeHold(hold);
            return { released, kept };
        },
        async archiveOldRecords({ ageDays = CONFIG.COLD_ARCHIVE_AGE_DAY, targetId = null, retainDays = CONFIG.COLD_HOT_RETAIN_DAY } = {}) {
            if (StorageRouter.isPrimaryMode() || !(Number(ageDays) > 0)) throw new Error('年龄为 0 时请保存设置并确认启用主存模式');
            await Promise.all([...StorageRouter._pendingWrites.values()]);
            const keys = GM_listValues().filter(RecordKey.isRecordKey);
            return StorageOperations.run(keys, () => this._archiveOldRecords({ ageDays, targetId, keys, retainDays }));
        },
        async _archiveOldRecords({ ageDays, targetId, keys, retainDays }) {
            if (StorageRouter.isPrimaryMode() || !(Number(ageDays) > 0)) throw new Error('年龄为 0 时请保存设置并确认启用主存模式');
            await ColdArchiveApi.ensureDefault();
            const id = targetId || CONFIG.COLD_ARCHIVE_TARGET_ID;
            if (!this.getMeta(id)) throw new Error('归档目标冷库不存在');
            // 先处理到期的延迟删除，再判断有没有新的待归档记录。
            const released = await this.releaseHeldRecords({ targetId: id, retainDays });
            // 已在等延迟删除的键不要再归档一遍，否则每次归档都会把到期时间往后推，永远等不到删除。
            const hold = this.readHold();
            const cutoff = Date.now() - Math.max(1, Number(ageDays) || CONFIG.COLD_ARCHIVE_AGE_DAY) * 86400000;
            const directory = this._directory();
            const keysInOtherDatabases = new Set();
            const unavailableDatabases = [];
            for (const dbMeta of directory) {
                if (dbMeta.id === id) continue;
                if (dbMeta.unavailable) {
                    unavailableDatabases.push(dbMeta.name);
                    continue;
                }
                try {
                    for (const row of await this.readRecords(dbMeta.id)) keysInOtherDatabases.add(row.key);
                } catch (error) {
                    unavailableDatabases.push(dbMeta.name);
                    console.warn(`${TAG} 归档时跳过不可用冷库 ${dbMeta.name}`, error);
                }
            }
            const candidates = keys.map(key => {
                const raw = GM_getValue(key, null);
                const data = RecordNormalizer.normalize(raw);
                if (!data) return null;
                const range = this._recordTimestampRange(data);
                return range.maxTs > 0 && range.maxTs < cutoff && !keysInOtherDatabases.has(key) && !hold[key]
                    ? { key, data, lastTs: range.maxTs, original: JSON.stringify(raw) } : null;
            }).filter(Boolean);
            if (!candidates.length) {
                GM_setValue(COLD_ARCHIVE_RUN_KEY, Date.now());
                return { archived: 0, held: 0, released, targetId: id, unavailableDatabases };
            }
            const writeResult = await this._putRecords(id, candidates, { mergeExisting: true, preferIncomingTitle: true });
            const expectedByKey = writeResult.writtenRecords;
            // A same-key row may have appeared after the initial cold-tier scan. Keep the
            // existing row rather than overwriting it, then use the read-back below to
            // accept an identical copy or reject a conflicting one before touching hot data.
            // Confirm every candidate is readable from the cold tier before deleting any hot-tier row.
            const db = await ColdArchiveStore._open(ColdArchiveStore.getMeta(id));
            try {
                const verified = await new Promise((resolve, reject) => {
                    const store = db.transaction(ColdArchiveStore.RECORDS_STORE, 'readonly').objectStore(ColdArchiveStore.RECORDS_STORE);
                    const readRecords = records => {
                        const output = [];
                        let index = 0;
                        const next = () => {
                            if (index >= records.length) { resolve(output); return; }
                            const request = store.get(records[index].key);
                            request.onsuccess = () => { output.push(request.result); index++; next(); };
                            request.onerror = () => reject(request.error || new Error('冷库校验失败'));
                        };
                        next();
                    };
                    readRecords(candidates);
                });
                if (verified.some((row, index) => !row || row.key !== candidates[index].key
                    || JSON.stringify(row.data) !== JSON.stringify(expectedByKey.get(candidates[index].key)?.data))) {
                    throw new Error('冷库回读校验失败，热层记录已保留');
                }
            } finally { db.close(); }
            // 写入期间若热层有新观看，不能删除这些比冷库副本更新的记录。
            // 5.13.0 起热层不再即时删除：先登记“已归档、待延迟删除”，到期后再核验一次再删。
            const now = Date.now();
            let held = 0;
            candidates.forEach(record => {
                hold[record.key] = { at: now, coldId: id };
                held++;
            });
            this.writeHold(hold);
            GM_setValue(COLD_ARCHIVE_RUN_KEY, Date.now());
            return { archived: 0, held, released, targetId: id, unavailableDatabases };
        },
    };

    // ── 子模块 S3 · 冷热路由（StorageRouter）：同步读取、主存模式、队列回放 ──
    // 记录存储路由：GM 热层与冷库合并；DB 主存模式用内存索引适配同步调用。
    const StorageRouter = {
        _cache: new Map(),
        _ready: false,
        _degraded: false,
        _activeId: '',
        _pendingWrites: new Map(),
        isPrimaryMode() {
            const enabled = GMNative.getValue(COLD_PRIMARY_MODE_KEY, false) === true;
            CONFIG.COLD_PRIMARY_MODE = enabled;
            if (enabled) CONFIG.COLD_ARCHIVE_AGE_DAY = 0;
            return enabled;
        },
        _isDatabaseOrigin() { return location.hostname === 'www.bilibili.com'; },
        _clone(value) {
            if (value === undefined || value === null) return value;
            return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
        },
        _mergeMetadata(left, right) {
            const hasText = value => typeof value === 'string' && value.trim().length > 0;
            const titlePriority = record => !hasText(record.title) ? 0 : record.titleSource === 'official' ? 1 : 2;
            // player 与无来源的已有标题同级；标题优先级相同时保留 left，来源跟随标题。
            const titleOwner = titlePriority(right) > titlePriority(left) ? right : left;
            const newer = (Number(right.lastTs) || 0) > (Number(left.lastTs) || 0) ? right : left;
            const older = newer === right ? left : right;
            const nonempty = field => hasText(newer[field]) ? newer[field] : hasText(older[field]) ? older[field] : newer[field];
            const mediaType = nonempty('mediaType');
            return {
                title: titleOwner.title,
                titleSource: titleOwner.titleSource,
                authorName: nonempty('authorName'),
                mediaSubtitle: nonempty('mediaSubtitle'),
                mediaType: mediaType === '视频' && hasText(older.mediaType) && older.mediaType !== '视频' ? older.mediaType : mediaType,
                mediaTags: [...new Set([...(left.mediaTags || []), ...(right.mediaTags || [])])]
            };
        },
        _mergeRecords(key, leftRaw, rightRaw) {
            const left = RecordNormalizer.normalize(leftRaw);
            const right = RecordNormalizer.normalize(rightRaw);
            if (!left) return right;
            if (!right) return left;
            if (left.type === 'collection' || right.type === 'collection') {
                const toContainer = value => value.type === 'collection' ? value : ({
                    type: 'collection', key, title: value.collectionTitle || value.title || '',
                    authorName: value.authorName || '', mediaType: value.mediaType || '视频',
                    parts: [{ ...value, p: Number(value.partNumber) || 1, bv: key, title: value.partTitle || value.title || '' }]
                });
                return RecordNormalizer.normalize(mergeContainers(toContainer(left), toContainer(right)));
            }
            const leftTs = Number(left.lastTs) || 0;
            const rightTs = Number(right.lastTs) || 0;
            const newer = rightTs > leftTs ? right : left;
            const older = newer === right ? left : right;
            const snapshots = RecordNormalizer.keepSnapshotsWithinLimit([...(left.snapshots || []), ...(right.snapshots || [])]);
            return RecordNormalizer.normalize({
                ...older, ...newer, ...this._mergeMetadata(left, right), snapshots,
                watchCount: Math.max(Number(left.watchCount) || 0, Number(right.watchCount) || 0),
                hasReachedWatchThreshold: left.hasReachedWatchThreshold === true || right.hasReachedWatchThreshold === true,
                officialHistorySeen: left.officialHistorySeen === true || right.officialHistorySeen === true
            });
        },
        // 仅用于正在运行的普通写入；副本导入仍按原合并规则，故障队列恢复也不走这里。
        _replaySetDelta(key, baselineRaw, incomingRaw, currentRaw) {
            const baseline = RecordNormalizer.normalize(baselineRaw);
            const incoming = RecordNormalizer.normalize(incomingRaw);
            const current = RecordNormalizer.normalize(currentRaw);
            if (!baseline) return this._mergeRecords(key, current, incoming);
            if (!current) throw new Error('记录已被其他操作删除，旧写入未覆盖删除结果');
            if (!incoming || baseline.type !== incoming.type || current.type !== incoming.type) {
                throw new Error('记录结构已变化，旧写入已保留待处理');
            }
            const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
            const applyEntity = (before, next, latest) => {
                const result = this._clone(latest);
                for (const field of Object.keys(next)) {
                    if (['snapshots', 'watchCount', 'lastTs', 'lastProgress', 'parts', 'legacyAggregate', 'title', 'titleSource'].includes(field)) continue;
                    if (!same(next[field], before[field]) && same(latest[field], before[field])) result[field] = this._clone(next[field]);
                }
                if (same(latest.title, before.title) && same(latest.titleSource, before.titleSource)
                    && containerTitleRank(next) >= containerTitleRank(latest)) {
                    result.title = next.title;
                    if (Object.prototype.hasOwnProperty.call(next, 'titleSource')) result.titleSource = next.titleSource;
                    else delete result.titleSource;
                }
                const oldSnapshots = new Set((before.snapshots || []).map(snapshot => JSON.stringify(snapshot)));
                const additions = (next.snapshots || []).filter(snapshot => !oldSnapshots.has(JSON.stringify(snapshot)));
                if (Array.isArray(latest.snapshots) || additions.length) {
                    const retained = (latest.snapshots || []).filter(snapshot => !oldSnapshots.has(JSON.stringify(snapshot))
                        || !additions.some(nextSnapshot => nextSnapshot.ts === snapshot.ts && nextSnapshot.source === snapshot.source));
                    result.snapshots = RecordNormalizer.keepSnapshotsWithinLimit([...additions, ...retained]);
                }
                const delta = (Number(next.watchCount) || 0) - (Number(before.watchCount) || 0);
                result.watchCount = Math.max(0, (Number(latest.watchCount) || 0) + Math.max(0, delta));
                if (delta < 0 && Number(latest.watchCount) === Number(before.watchCount)) result.watchCount = next.watchCount;
                const unchangedLatestState = same([latest.lastTs, latest.lastProgress], [before.lastTs, before.lastProgress]);
                if ((unchangedLatestState && Number(next.lastTs) >= Number(latest.lastTs))
                    || (Number(next.lastTs) > Number(before.lastTs) && Number(next.lastTs) > Number(latest.lastTs))) {
                    result.lastTs = next.lastTs;
                    result.lastProgress = next.lastProgress;
                }
                return result;
            };
            const result = applyEntity(baseline, incoming, current);
            if (current.type === 'collection') {
                const identity = part => [part.epKey, part.episodeKey, part.key, part.bv, part.bvid, part.bvKey]
                    .map(value => String(value || '').trim().toLowerCase()).find(value => /^ep\d+$/.test(value))
                    || collectionPartIdentity(part.bv || part.bvid || key, part);
                const beforeParts = new Map(baseline.parts.map(part => [identity(part), part]));
                const currentParts = new Map(current.parts.map(part => [identity(part), part]));
                const incomingIds = incoming.parts.map(identity);
                if (beforeParts.has('') || currentParts.has('') || incomingIds.includes('')
                    || new Set(incomingIds).size !== incomingIds.length
                    || beforeParts.size !== baseline.parts.length || currentParts.size !== current.parts.length) {
                    throw new Error('合集身份存在歧义，未重放旧写入');
                }
                for (const part of incoming.parts) {
                    const id = identity(part);
                    if (!id) throw new Error('分集身份缺失，未重放旧写入');
                    const before = beforeParts.get(id);
                    const latest = currentParts.get(id);
                    if (before && !latest) continue; // 当前删除优先，旧完整容器不能补回已删分集。
                    if (before) currentParts.set(id, applyEntity(before, part, latest));
                    else if (!latest) currentParts.set(id, part);
                    else currentParts.set(id, this._mergeRecords(id, latest, part));
                }
                result.parts = [...currentParts.values()];
                if (baseline.legacyAggregate && incoming.legacyAggregate && current.legacyAggregate) {
                    result.legacyAggregate = applyEntity(baseline.legacyAggregate, incoming.legacyAggregate, current.legacyAggregate);
                } else if (!baseline.legacyAggregate && incoming.legacyAggregate && !current.legacyAggregate) {
                    result.legacyAggregate = incoming.legacyAggregate;
                }
            }
            return RecordNormalizer.normalize(result);
        },
        _countMap(key, raw) {
            const data = RecordNormalizer.normalize(raw);
            const counts = new Map();
            if (!data) return counts;
            if (data.type === 'collection') {
                for (const part of data.parts || []) {
                    const rawIdentity = [part.epKey, part.episodeKey, part.key, part.bv, part.bvid, part.bvKey]
                        .map(value => String(value || '').trim()).find(value => /^ep\d+$/i.test(value))
                        || collectionPartIdentity(part.bv || part.bvid || key, part);
                    if (rawIdentity) counts.set(String(rawIdentity).toLowerCase(), Number(part.watchCount) || 0);
                }
            } else counts.set(String(key).toLowerCase(), Number(data.watchCount) || 0);
            return counts;
        },
        _mergeQueuedRecord(key, existingRaw, operation) {
            const existing = RecordNormalizer.normalize(existingRaw);
            let merged = existing
                ? this._mergeRecords(key, existing, operation.data)
                : RecordNormalizer.normalize(operation.data);
            if (!merged || !existing || operation.countMode !== 'delta') return merged;
            const deltaByIdentity = operation.countDeltas || {};
            if (merged.type === 'collection' && existing.type === 'collection') {
                const incomingParts = operation.data?.type === 'collection' ? operation.data.parts || [] : [];
                for (const incomingPart of incomingParts) {
                    const identity = collectionPartIdentity(incomingPart.bv || incomingPart.bvid || key, incomingPart);
                    const oldPart = existing.parts.find(part => collectionPartIdentity(part.bv || part.bvid || key, part) === identity);
                    const nextPart = merged.parts.find(part => collectionPartIdentity(part.bv || part.bvid || key, part) === identity);
                    if (!oldPart || !nextPart) continue;
                    const delta = Number(deltaByIdentity[identity]) || 0;
                    if (delta > 0 && Number(incomingPart.lastTs) > Number(oldPart.lastTs)) {
                        nextPart.watchCount = Math.max(Number(nextPart.watchCount) || 0, (Number(oldPart.watchCount) || 0) + delta);
                    }
                }
            } else if (merged.type !== 'collection' && existing.type !== 'collection') {
                const delta = Number(deltaByIdentity[String(key).toLowerCase()]) || 0;
                if (delta > 0 && Number(operation.data?.lastTs) > Number(existing.lastTs)) {
                    merged.watchCount = Math.max(Number(merged.watchCount) || 0, (Number(existing.watchCount) || 0) + delta);
                }
            }
            return RecordNormalizer.normalize(merged);
        },
        _queue() {
            const value = GMNative.getValue(COLD_WRITE_QUEUE_KEY, {});
            return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
        },
        _queueOperation(key, operation) {
            const queue = this._queue();
            const previous = queue[key];
            if (operation.type === 'set' && previous?.type === 'set') {
                if (operation.countMode === 'delta') {
                    const before = this._countMap(key, previous.data);
                    const after = this._countMap(key, operation.data);
                    const deltas = { ...(previous.countDeltas || {}) };
                    for (const [identity, count] of after) {
                        const difference = Math.max(0, count - (before.get(identity) || 0));
                        if (difference) deltas[identity] = (Number(deltas[identity]) || 0) + difference;
                    }
                    operation.countDeltas = deltas;
                }
                operation = { ...operation, data: this._mergeRecords(key, previous.data, operation.data) };
            } else if (operation.type === 'set' && operation.countMode === 'delta') {
                operation.countDeltas = Object.fromEntries(this._countMap(key, operation.data));
            }
            queue[key] = { ...operation, queuedAt: Date.now() };
            GMNative.setValue(COLD_WRITE_QUEUE_KEY, queue);
            return queue[key];
        },
        _ackQueueOperation(key, operation) {
            const queue = this._queue();
            if (JSON.stringify(queue[key]) !== JSON.stringify(operation)) return;
            delete queue[key];
            if (Object.keys(queue).length) GMNative.setValue(COLD_WRITE_QUEUE_KEY, queue);
            else GMNative.deleteValue(COLD_WRITE_QUEUE_KEY);
        },
        async _promoteColdRecordToHot(key) {
            // 等待维护锁期间其他页面可能完成迁移，必须重新分流，不能删除主库。
            if (this.isPrimaryMode()) {
                const hot = GMNative.getValue(key, null);
                if (hot === null) return;
                const id = GMNative.getValue(COLD_PRIMARY_DB_KEY, '');
                const current = await ColdArchiveStore.getRecord(id, key);
                const data = this._mergeRecords(key, current?.data, hot);
                await this._writePrimary(key, data, null, id);
                if (this._ready) this._cache.set(key, data);
                if (JSON.stringify(GMNative.getValue(key, null)) === JSON.stringify(hot)) GMNative.deleteValue(key);
                return;
            }
            for (const meta of ColdArchiveStore.list()) {
                if (meta.unavailable) continue;
                const cold = await ColdArchiveStore.getRecord(meta.id, key);
                if (!cold) continue;
                const hot = GMNative.getValue(key, null);
                if (hot === null) return;
                const merged = this._mergeRecords(key, hot, cold.data);
                GMNative.setValue(key, merged);
                if (JSON.stringify(GMNative.getValue(key, null)) !== JSON.stringify(merged)) {
                    throw new Error(`热层回读核验失败：${key}`);
                }
                await ColdArchiveStore._deleteRecord(meta.id, key, null, JSON.stringify(cold.data));
                HistoryViewIndex.updateKey(key, merged, false);
                RecordStore._clearExportedMark(key);
            }
        },
        _trackWrite(key, action, lockKeys = []) {
            const prior = this._pendingWrites.get(key) || Promise.resolve();
            const pending = prior.catch(() => {}).then(() => StorageOperations.run([key, ...lockKeys], action)).then(result => {
                const value = this.getValue(key, null);
                RecordStore._refreshIndexKey(key);
                HistoryViewIndex.updateKey(key, value, value === null);
                return result;
            })
                .finally(() => { if (this._pendingWrites.get(key) === pending) this._pendingWrites.delete(key); });
            this._pendingWrites.set(key, pending);
            // 观察错误，但不把供调用者等待的 Promise 变成成功。
            pending.catch(error => console.error(`${TAG} 记录未完成持久化：${key}`, error));
            return pending;
        },
        whenSettled(key) { return this._pendingWrites.get(key) || Promise.resolve(); },
        async requireCommitted(key) {
            await this.whenSettled(key);
            if (this.isPrimaryMode() && this._queue()[key]) throw new Error(`记录尚在待处理队列，未完成落盘：${key}`);
        },
        async _writePrimary(key, data, queuedOperation, id = GMNative.getValue(COLD_PRIMARY_DB_KEY, '')) {
            if (data === null) {
                await ColdArchiveStore._deleteRecord(id, key);
                if (await ColdArchiveStore.getRecord(id, key)) throw new Error('DB 删除核验失败');
            } else {
                await ColdArchiveStore._putRecords(id, [{ key, data, lastTs: ColdArchiveStore._recordTimestampRange(data).maxTs }]);
                const saved = await ColdArchiveStore.getRecord(id, key);
                if (!saved || JSON.stringify(saved.data) !== JSON.stringify(data)) throw new Error('DB 回读核验失败');
            }
            if (queuedOperation) this._ackQueueOperation(key, queuedOperation);
        },
        // 主动编辑在锁内应用到最新值；不能借用副本合并的“次数取最大”等规则。
        updateRecord(key, update, { create = false, returnValue = false, sourceEntries = [] } = {}) {
            if (!RecordKey.isRecordKey(key)) return Promise.reject(new Error('记录键无效'));
            const lockKeys = sourceEntries.map(source => source.key).filter(sourceKey => sourceKey !== key);
            const completion = this._trackWrite(key, async () => {
                const primary = this.isPrimaryMode();
                if (primary && (!this._isDatabaseOrigin() || !this._ready || this._degraded)) {
                    throw new Error('DB 主存尚未就绪，未执行修改');
                }
                const id = primary ? GMNative.getValue(COLD_PRIMARY_DB_KEY, '') : '';
                const sources = [];
                for (const source of sourceEntries) {
                    const current = GMNative.getValue(source.key, null);
                    if (JSON.stringify(current) !== source.serialized) {
                        throw new Error(`整理来源已变化，保留原键：${source.key}`);
                    }
                }
                if (!primary && this._isDatabaseOrigin()) {
                    for (const meta of ColdArchiveStore.list().filter(item => !item.unavailable)) {
                        const row = await ColdArchiveStore.getRecord(meta.id, key);
                        if (row) sources.push({ id: meta.id, data: row.data });
                    }
                }
                let raw = primary ? (await ColdArchiveStore.getRecord(id, key))?.data : GMNative.getValue(key, null);
                for (const source of sources) raw = this._mergeRecords(key, raw, source.data);
                if (!raw && !create) return returnValue ? null : false;
                const data = RecordNormalizer.normalize(update(this._clone(raw)));
                if (primary) {
                    const operation = this._queueOperation(key, data ? { type: 'set', data } : { type: 'delete' });
                    await this._writePrimary(key, data, operation, id);
                    // 尚有后续本页乐观写入时保留它，否则刷新为本次已提交值。
                    if (this._pendingWrites.get(key) === completion) {
                        if (data) this._cache.set(key, data); else this._cache.delete(key);
                    }
                } else {
                    if (data) GMNative.setValue(key, data); else GMNative.deleteValue(key);
                    if (JSON.stringify(GMNative.getValue(key, null)) !== JSON.stringify(data)) throw new Error('GM 修改回读核验失败');
                    for (const source of sources) {
                        await ColdArchiveStore._deleteRecord(source.id, key, null, JSON.stringify(source.data));
                    }
                }
                for (const source of sourceEntries) {
                    if (source.key === key) continue;
                    RecordStore.deleteRaw(source.key, source.serialized);
                }
                RecordStore._refreshIndexKey(key);
                HistoryViewIndex.updateKey(key, this.getValue(key, null), this.getValue(key, null) === null);
                RecordStore._clearExportedMark(key);
                RecordStore._broadcastCommitted(key);
                return returnValue ? data : true;
            }, lockKeys);
            return completion;
        },
        getValue(key, fallback) {
            if (!RecordKey.isRecordKey(key) || !this.isPrimaryMode()) return GMNative.getValue(key, fallback);
            if (this._degraded) {
                const pending = this._queue()[key];
                if (pending?.type === 'delete') return fallback;
                if (pending?.type === 'set') return this._clone(pending.data);
                return fallback;
            }
            if (this._isDatabaseOrigin() && this._ready && !this._degraded) {
                return this._cache.has(key) ? this._clone(this._cache.get(key)) : fallback;
            }
            const pending = this._queue()[key];
            return pending?.type === 'set' ? this._clone(pending.data) : fallback;
        },
        setValue(key, value, { copy = false } = {}) {
            if (!RecordKey.isRecordKey(key)) return GMNative.setValue(key, value);
            if (!this.isPrimaryMode()) {
                const result = GMNative.setValue(key, value);
                if (this._isDatabaseOrigin() && ColdArchiveStore.list().length) {
                    return this._trackWrite(key, () => this._promoteColdRecordToHot(key));
                }
                return result;
            }
            if (this._degraded) {
                this._queueOperation(key, { type: 'set', data: this._clone(value), countMode: 'delta' });
                return;
            }
            if (this._isDatabaseOrigin() && this._ready && !this._degraded) {
                const baseline = this._clone(this._cache.get(key));
                const data = this._clone(value);
                this._cache.set(key, data);
                const queuedOperation = this._queueOperation(key, { type: 'set', data });
                return this._trackWrite(key, async () => {
                    const id = GMNative.getValue(COLD_PRIMARY_DB_KEY, '');
                    const current = (await ColdArchiveStore.getRecord(id, key))?.data;
                    const next = JSON.stringify(current) === JSON.stringify(baseline)
                        ? RecordNormalizer.normalize(data)
                        : copy ? this._mergeRecords(key, current, data) : this._replaySetDelta(key, baseline, data, current);
                    await this._writePrimary(key, next, queuedOperation, id);
                    if (JSON.stringify(this._cache.get(key)) === JSON.stringify(data)) this._cache.set(key, next);
                });
            }
            this._queueOperation(key, { type: 'set', data: this._clone(value), countMode: 'delta' });
        },
        deleteValue(key) {
            if (!RecordKey.isRecordKey(key)) return GMNative.deleteValue(key);
            if (!this.isPrimaryMode()) {
                const result = GMNative.deleteValue(key);
                if (this._isDatabaseOrigin() && ColdArchiveStore.list().length) {
                    return this._trackWrite(key, async () => {
                        if (this.isPrimaryMode()) throw new Error('存储模式已切换，未删除主库记录，请刷新后重试');
                        // 删除后又发生观看时，保留新热层及其待合并冷库副本。
                        if (GMNative.getValue(key, null) !== null) return;
                        await ColdArchiveStore._deleteMergedRecord(ColdArchiveStore.list().map(meta => meta.id), key, false);
                    });
                }
                return result;
            }
            if (this._degraded) {
                this._queueOperation(key, { type: 'delete' });
                return;
            }
            if (this._isDatabaseOrigin() && this._ready && !this._degraded) {
                this._cache.delete(key);
                const queuedOperation = this._queueOperation(key, { type: 'delete' });
                return this._trackWrite(key, async () => {
                    await this._writePrimary(key, null, queuedOperation);
                });
            }
            this._queueOperation(key, { type: 'delete' });
        },
        listValues() {
            const keys = GMNative.listValues();
            if (!this.isPrimaryMode()) return keys;
            const nonRecordKeys = keys.filter(key => !RecordKey.isRecordKey(key));
            if (this._isDatabaseOrigin() && this._ready && !this._degraded) {
                return [...new Set([...nonRecordKeys, ...this._cache.keys()])];
            }
            const queue = this._queue();
            return [...new Set([...nonRecordKeys, ...Object.entries(queue).filter(([, op]) => op?.type === 'set').map(([key]) => key)])];
        },
        async _readMergedRecords() {
            const merged = new Map();
            for (const meta of ColdArchiveStore.list()) {
                for (const row of await ColdArchiveStore.readRecords(meta.id)) {
                    merged.set(row.key, merged.has(row.key) ? this._mergeRecords(row.key, merged.get(row.key), row.data) : RecordNormalizer.normalize(row.data));
                }
            }
            const rawGM = new Map();
            for (const key of GMNative.listValues().filter(RecordKey.isRecordKey)) {
                const raw = GMNative.getValue(key, null);
                if (raw === null) continue;
                rawGM.set(key, raw);
                merged.set(key, merged.has(key) ? this._mergeRecords(key, merged.get(key), raw) : RecordNormalizer.normalize(raw));
            }
            return { merged, rawGM };
        },
        async readAllRecordsForBackup() {
            if (!this._isDatabaseOrigin()) throw new Error('请到 B 站历史页面导出完整备份');
            await ColdArchiveStore.reconcileDirectory();
            await Promise.all([...this._pendingWrites.values()]);
            if (this.isPrimaryMode()) {
                const primaryId = GMNative.getValue(COLD_PRIMARY_DB_KEY, '');
                if (!primaryId || !ColdArchiveStore.getMeta(primaryId)) throw new Error('DB 主存库不可用，无法生成完整备份');
                const records = new Map((await ColdArchiveStore.readRecords(primaryId))
                    .map(row => [row.key, RecordNormalizer.normalize(row.data)]));
                for (const [key, operation] of Object.entries(this._queue())) {
                    if (!RecordKey.isRecordKey(key)) continue;
                    if (operation?.type === 'delete') records.delete(key);
                    else if (operation?.type === 'set' && operation.data) {
                        records.set(key, this._mergeQueuedRecord(key, records.get(key), operation));
                    }
                }
                return records;
            }
            const { merged } = await this._readMergedRecords();
            for (const [key, operation] of Object.entries(this._queue())) {
                if (!RecordKey.isRecordKey(key)) continue;
                if (operation?.type === 'delete') merged.delete(key);
                else if (operation?.type === 'set' && operation.data) {
                    merged.set(key, this._mergeQueuedRecord(key, merged.get(key), operation));
                }
            }
            return merged;
        },
        // 只读油猴热层，原样归一化、不与冷库合并：给“只导出油猴存储”用。
        // 与 CSV 的“导出热层 CSV”同源，这样两种导出看到的是同一份热层数据。
        async readHotRecordsForBackup() {
            if (!this._isDatabaseOrigin()) throw new Error('请到 B 站历史页面导出完整备份');
            await Promise.all([...this._pendingWrites.values()]);
            const records = new Map();
            for (const key of GMNative.listValues()) {
                if (!RecordKey.isRecordKey(key)) continue;
                const normalized = RecordNormalizer.normalize(GMNative.getValue(key, null));
                if (normalized) records.set(key, normalized);
            }
            return records;
        },
        async _migrateToPrimary(activate) {
            if (!this._isDatabaseOrigin()) throw new Error('请到 B 站历史页面启用主存模式');
            await ColdArchiveStore.reconcileDirectory();
            let targetId = GMNative.getValue(COLD_PRIMARY_DB_KEY, '') || CONFIG.COLD_ARCHIVE_TARGET_ID;
            if (!targetId || !ColdArchiveStore.getMeta(targetId)) targetId = ColdArchiveStore.list()[0]?.id || (await ColdArchiveStore.create()).id;
            const { merged, rawGM } = await this._readMergedRecords();
            const originalQueue = this._queue();
            const queueSnapshot = JSON.stringify(originalQueue);
            // 删除意图不能在激活前应用到任何源库。此种迁移使用空目标库，失败仍保留全部源副本。
            if (activate && Object.values(originalQueue).some(operation => operation?.type === 'delete')) {
                targetId = (await ColdArchiveStore.create()).id;
            }
            for (const [key, operation] of Object.entries(originalQueue)) {
                if (!RecordKey.isRecordKey(key)) continue;
                if (operation?.type === 'delete') merged.delete(key);
                else if (operation?.type === 'set' && operation.data) {
                    merged.set(key, this._mergeQueuedRecord(key, merged.get(key), operation));
                }
            }
            const rows = [...merged.entries()].filter(([, data]) => data).map(([key, data]) => ({
                key, data, lastTs: ColdArchiveStore._recordTimestampRange(data).maxTs
            }));
            for (let offset = 0; offset < rows.length; offset += 100) {
                await ColdArchiveStore._putRecords(targetId, rows.slice(offset, offset + 100));
            }
            const persisted = new Map((await ColdArchiveStore.readRecords(targetId)).map(row => [row.key, row.data]));
            for (const [key, data] of merged) {
                if (!persisted.has(key) || JSON.stringify(persisted.get(key)) !== JSON.stringify(data)) {
                    throw new Error(`DB 主存迁移核验失败：${key}；原 GM/冷库记录均已保留`);
                }
            }
            if (activate) {
                const currentKeys = GMNative.listValues().filter(RecordKey.isRecordKey);
                if (currentKeys.length !== rawGM.size || currentKeys.some(key =>
                    !rawGM.has(key) || JSON.stringify(GMNative.getValue(key, null)) !== JSON.stringify(rawGM.get(key)))) {
                    throw new Error('迁移期间本地记录已变化，原模式与记录保留，请重新保存设置');
                }
                GMNative.setValue(COLD_PRIMARY_DB_KEY, targetId);
                const settings = GMNative.getValue(COLD_ARCHIVE_SETTINGS_KEY, {}) || {};
                // 先留一份“迁移前的归档设置”，否则退出主存模式时无从知道该恢复成多少天。
                GMNative.setValue(COLD_PRIMARY_PREV_KEY, {
                    ageDays: Math.max(1, Number(settings.ageDays) || 30),
                    targetId: settings.targetId || '',
                    savedAt: Date.now()
                });
                GMNative.setValue(COLD_ARCHIVE_SETTINGS_KEY, { ...settings, ageDays: 0, targetId, updatedAt: Date.now() });
                GMNative.setValue(COLD_PRIMARY_MODE_KEY, true);
                CONFIG.COLD_PRIMARY_MODE = true;
                CONFIG.COLD_ARCHIVE_AGE_DAY = 0;
            }
            this._activeId = targetId;
            CONFIG.COLD_ARCHIVE_TARGET_ID = targetId;
            this._cache = merged;
            this._ready = true;
            this._degraded = false;
            for (const [key, raw] of rawGM) {
                try {
                    if (JSON.stringify(GMNative.getValue(key, null)) === JSON.stringify(raw)) GMNative.deleteValue(key);
                } catch (error) { console.warn(`${TAG} GM 源记录待下次启动清理：${key}`, error); }
            }
            try {
                const pendingQueue = this._queue();
                if (JSON.stringify(pendingQueue) === queueSnapshot) GMNative.deleteValue(COLD_WRITE_QUEUE_KEY);
                else {
                    for (const [key, operation] of Object.entries(pendingQueue)) {
                        if (!RecordKey.isRecordKey(key) || JSON.stringify(operation) === JSON.stringify(originalQueue[key])) continue;
                        if (operation?.type === 'delete') this.deleteValue(key);
                        else if (operation?.type === 'set' && operation.data) this.setValue(key, operation.data);
                    }
                }
            } catch (error) { console.warn(`${TAG} 跨域写入队列待下次启动清理`, error); }
            // 旧库可能被其他标签页继续写入，不能在迁移完成后整库清空。
            // 保留旧库恢复副本；主存完整备份仅使用指定权威主库。
            return { count: merged.size, targetId };
        },
        // 退出前的只读盘点：只看不写，任何一条读不全就返回 ok=false。
        // identical = GM 残留但内容与冷库逐字节相同的键（可以安全清掉）；
        // keepOnly   = 只存在于 GM 的键（切回后就是热层记录，原样保留）；
        // conflict   = 同键但内容不同（此时切回会在热层/冷库各留一份不一致的副本，必须拒绝）。
        async preparePrimaryExit() {
            if (!this._isDatabaseOrigin()) return { ok: false, reason: '请到 B 站历史页面执行这个操作' };
            if (!this.isPrimaryMode()) return { ok: false, reason: '当前不在 DB 主存模式，不需要退出' };
            await ColdArchiveStore.reconcileDirectory();
            await Promise.all([...this._pendingWrites.values()]);
            const queued = Object.keys(this._queue()).filter(key => RecordKey.isRecordKey(key));
            if (queued.length) {
                return { ok: false, reason: `还有 ${queued.length} 条写入没完成落盘（${queued.slice(0, 3).join('、')}${queued.length > 3 ? '…' : ''}），请稍后重试` };
            }
            const primaryId = GMNative.getValue(COLD_PRIMARY_DB_KEY, '');
            const meta = primaryId && ColdArchiveStore.getMeta(primaryId);
            if (!meta) return { ok: false, reason: '找不到当前主库，无法把它登记为归档库' };
            const rows = await ColdArchiveStore.readRecords(primaryId);
            const cold = new Map(rows.map(row => [row.key, row.data]));
            const identical = [];
            const keepOnly = [];
            const conflict = [];
            for (const key of GMNative.listValues().filter(RecordKey.isRecordKey)) {
                const raw = GMNative.getValue(key, null);
                if (raw === null) continue;
                if (!cold.has(key)) { keepOnly.push(key); continue; }
                if (JSON.stringify(cold.get(key)) === JSON.stringify(raw)) identical.push(key);
                else conflict.push(key);
            }
            return { ok: true, primaryId, dbName: meta.name, count: cold.size, identical, keepOnly, conflict };
        },

        // 启用主存前的预估：只读汇总，用来在确认框里写清“要搬多少条”。
        async previewPrimaryEnable() {
            if (!this._isDatabaseOrigin()) return { ok: false, reason: '请到 B 站历史页面执行这个操作' };
            await ColdArchiveStore.reconcileDirectory();
            const { merged, rawGM } = await this._readMergedRecords();
            const queued = Object.keys(this._queue()).filter(key => RecordKey.isRecordKey(key));
            const databases = ColdArchiveStore.list().filter(meta => !meta.unavailable).length;
            return { ok: true, total: merged.size, gmCount: rawGM.size, coldCount: databases, queued: queued.length };
        },

        // 退出 DB 主存模式：不搬运任何记录，把当前主库直接当成一份普通冷库，
        // 热层清空后由 GM 重新开始记录。全程只改开关，不动记录内容。
        async disablePrimaryMode() {
            const prep = await this.preparePrimaryExit();
            if (!prep.ok) throw new Error(prep.reason);
            if (prep.conflict.length) {
                throw new Error(`GM 里有 ${prep.conflict.length} 条记录与冷库同名但内容不同（${prep.conflict.slice(0, 3).join('、')}${prep.conflict.length > 3 ? '…' : ''}），` +
                    '为免产生两份不一致的副本，本次不执行。请先导出完整备份，再手动处理这些记录');
            }
            // 盘点与真正落盘之间可能被其他标签页改动，写入前再核一次。
            const again = await this.preparePrimaryExit();
            if (!again.ok) throw new Error(again.reason);
            if (again.conflict.length) throw new Error(`复核时发现 ${again.conflict.length} 条同键不同内容，本次不执行`);
            const settings = GMNative.getValue(COLD_ARCHIVE_SETTINGS_KEY, {}) || {};
            const prev = GMNative.getValue(COLD_PRIMARY_PREV_KEY, null) || {};
            const restoreAge = Math.max(1, Number(prev.ageDays) || 30);
            const targetId = again.primaryId;
            // 先写设置、最后才关主存标志：中途失败仍然是主存模式，不会留下“模式已关但库没登记”的半态。
            GMNative.setValue(COLD_ARCHIVE_SETTINGS_KEY, {
                ...settings,
                ageDays: restoreAge,
                targetId,
                enabled: settings.enabled === true,
                updatedAt: Date.now()
            });
            GMNative.setValue(COLD_PRIMARY_MODE_KEY, false);
            GMNative.deleteValue(COLD_PRIMARY_DB_KEY);
            GMNative.deleteValue(COLD_PRIMARY_PREV_KEY);
            // 只清掉“与冷库逐字节相同”的残留副本：宁可多留一份热层记录，也不按猜测删。
            let cleared = 0;
            for (const key of again.identical) {
                try {
                    GMNative.deleteValue(key);
                    if (GMNative.getValue(key, null) === null) cleared++;
                } catch (error) { console.warn(`${TAG} GM 残留副本待下次启动清理：${key}`, error); }
            }
            CONFIG.COLD_PRIMARY_MODE = false;
            CONFIG.COLD_ARCHIVE_AGE_DAY = restoreAge;
            CONFIG.COLD_ARCHIVE_TARGET_ID = targetId;
            this._activeId = '';
            this._ready = false;
            this._degraded = false;
            this._cache = new Map();
            // 索引必须丢掉重算：主存模式的索引来自数据库，切回后热层是空的，
            // 沿用旧索引会让历史面板继续显示已经不在热层里的记录。
            HistoryViewIndex._index = null;
            HistoryViewIndex._ready = false;
            RecordStore._keyIndex = null;
            refreshOpenHistoryLists();
            HistoryListRenderer._scheduleStorageLabelUpdate();
            return {
                ok: true,
                count: again.count,
                cleared,
                kept: again.keepOnly.length,
                ageDays: restoreAge,
                dbName: again.dbName
            };
        },

        _migrationState: 'idle',
        _migrationPromise: null,
        async enablePrimaryMode() {
            if (this._migrationPromise) return this._migrationPromise;
            if (this.isPrimaryMode()) return { count: this._cache.size, targetId: this._activeId };
            this._migrationState = 'running';
            this._migrationPromise = Promise.all([...this._pendingWrites.values()])
                .then(() => StorageOperations.run([], async () => {
                    // 等锁期间可能已由另一个标签页完成迁移，不能再次汇总旧恢复副本。
                    if (this.isPrimaryMode()) {
                        await this._initialize();
                        return { count: this._cache.size, targetId: this._activeId };
                    }
                    return this._migrateToPrimary(true);
                }, true)).then(result => {
                this._migrationState = 'succeeded';
                return result;
            }, error => {
                this._migrationState = 'failed';
                throw error;
            }).finally(() => { this._migrationPromise = null; });
            return this._migrationPromise;
        },
        _initializationPromise: null,
        async initialize() {
            if (!this.isPrimaryMode()) return;
            if (!this._isDatabaseOrigin()) return;
            if (this._initializationPromise) return this._initializationPromise;
            this._initializationPromise = Promise.all([...this._pendingWrites.values()])
                .then(() => StorageOperations.run([], () => this._initialize(), true))
                .finally(() => { this._initializationPromise = null; });
            return this._initializationPromise;
        },
        async _initialize() {
            try {
                const primaryId = GMNative.getValue(COLD_PRIMARY_DB_KEY, '');
                const meta = primaryId && ColdArchiveStore.getMeta(primaryId);
                if (!meta) throw new Error('DB 主存库目录缺失；旧库副本不会自动恢复为有效数据');
                const rows = await ColdArchiveStore.readRecords(primaryId);
                const records = new Map(rows.map(row => [row.key, RecordNormalizer.normalize(row.data)]));
                const queue = this._queue();
                const queueSnapshot = JSON.stringify(queue);
                const updates = [];
                for (const [key, operation] of Object.entries(queue)) {
                    if (!RecordKey.isRecordKey(key)) continue;
                    if (operation?.type === 'delete') {
                        records.delete(key);
                        updates.push({ key, type: 'delete' });
                    } else if (operation?.type === 'set' && operation.data) {
                        const data = this._mergeQueuedRecord(key, records.get(key), operation);
                        records.set(key, data);
                        updates.push({ key, type: 'set', data, lastTs: ColdArchiveStore._recordTimestampRange(data).maxTs });
                    }
                }
                if (updates.length) {
                    const db = await ColdArchiveStore._open(meta);
                    try {
                        await new Promise((resolve, reject) => {
                            const tx = db.transaction(ColdArchiveStore.RECORDS_STORE, 'readwrite');
                            const store = tx.objectStore(ColdArchiveStore.RECORDS_STORE);
                            updates.forEach(update => update.type === 'delete' ? store.delete(update.key) : store.put({
                                key: update.key, data: update.data, lastTs: update.lastTs
                            }));
                            tx.oncomplete = resolve;
                            tx.onerror = () => reject(tx.error || new Error('应用跨域待处理操作失败'));
                            tx.onabort = () => reject(tx.error || new Error('应用跨域待处理操作已中止'));
                        });
                    } finally { db.close(); }
                    const persisted = new Map((await ColdArchiveStore.readRecords(primaryId)).map(row => [row.key, row.data]));
                    for (const update of updates) {
                        if (update.type === 'delete' ? persisted.has(update.key) : JSON.stringify(persisted.get(update.key)) !== JSON.stringify(update.data)) {
                            throw new Error(`应用跨域待处理操作核验失败：${update.key}`);
                        }
                    }
                }
                this._activeId = primaryId;
                // 读库期间本页可能已产生新乐观写入，它们正在等待维护锁，不能用旧快照盖掉。
                for (const key of this._pendingWrites.keys()) {
                    if (this._cache.has(key)) records.set(key, this._cache.get(key));
                    else records.delete(key);
                }
                this._cache = records;
                this._ready = true;
                this._degraded = false;
                const currentQueue = this._queue();
                if (JSON.stringify(currentQueue) === queueSnapshot && !Object.keys(queue).some(key => this._pendingWrites.has(key))) {
                    GMNative.deleteValue(COLD_WRITE_QUEUE_KEY);
                }
            } catch (error) {
                this._degraded = true;
                this._ready = false;
                console.error(`${TAG} DB 主存暂不可用；仍保留 GM 数据并进入待恢复状态：`, error);
                throw error;
            }
        },
        async refreshKey(key, committed = false) {
            if (!this.isPrimaryMode() || !this._isDatabaseOrigin() || !this._activeId) return this.getValue(key, null);
            if (committed && this._pendingWrites.has(key)) return this.getValue(key, null);
            const row = await ColdArchiveStore.getRecord(this._activeId, key);
            if (this._pendingWrites.has(key)) return this.getValue(key, null);
            const queued = committed ? null : this._queue()[key];
            if (queued?.type === 'delete') { this._cache.delete(key); return null; }
            const value = queued?.type === 'set' ? this._mergeQueuedRecord(key, row?.data, queued) : row?.data;
            if (value) this._cache.set(key, value); else this._cache.delete(key);
            return value || null;
        }
    };

    // ── 子模块 S4 · 冷库目录管理（ColdArchiveApi）：扫描、登记、归档那些按钮的实现 ──
    // 冷库目录的管理与迁移操作只在 history 页面提供。
    const ColdArchiveApi = {
        _ensurePromise: null,
        async ensureDefault() {
            if (this._ensurePromise) return this._ensurePromise;
            const choose = async () => {
                await ColdArchiveStore.reconcileDirectory();
                if (StorageRouter.isPrimaryMode()) {
                    const primaryId = GMNative.getValue(COLD_PRIMARY_DB_KEY, '');
                    const primary = primaryId && ColdArchiveStore.getMeta(primaryId);
                    if (!primary) throw new Error('DB 主存库不可用，不能自动创建替代库');
                    const db = await ColdArchiveStore._open(primary);
                    db.close();
                    CONFIG.COLD_ARCHIVE_TARGET_ID = primary.id;
                    return primary;
                }
                const settings = GMNative.getValue(COLD_ARCHIVE_SETTINGS_KEY, {}) || {};
                let meta = ColdArchiveStore.getMeta(CONFIG.COLD_ARCHIVE_TARGET_ID) || ColdArchiveStore.getMeta(settings.targetId);
                const candidates = [...(meta ? [meta] : []), ...ColdArchiveStore.list().filter(item => item.id !== meta?.id)];
                let selected = null;
                for (const candidate of candidates) {
                    try {
                        const db = await ColdArchiveStore._open(candidate);
                        db.close();
                        selected = candidate;
                        break;
                    } catch (error) { console.warn(`${TAG} 跳过不可用冷库 ${candidate.name}`, error); }
                }
                meta = selected || await ColdArchiveStore.create();
                CONFIG.COLD_ARCHIVE_TARGET_ID = meta.id;
                GMNative.setValue(COLD_ARCHIVE_SETTINGS_KEY, { ...settings, targetId: meta.id, updatedAt: Date.now() });
                return meta;
            };
            const current = Promise.resolve(typeof navigator !== 'undefined' && navigator.locks?.request
                ? navigator.locks.request('bvh-cold-default-database', choose)
                : choose());
            let wrapped;
            wrapped = current.finally(() => { if (this._ensurePromise === wrapped) this._ensurePromise = null; });
            this._ensurePromise = wrapped;
            return wrapped;
        },
        async archiveNow(ageDays = CONFIG.COLD_ARCHIVE_AGE_DAY, retainDays = CONFIG.COLD_HOT_RETAIN_DAY) {
            if (!(Number(ageDays) > 0)) throw new Error('年龄为 0 时请保存设置并确认启用主存模式');
            const meta = await this.ensureDefault();
            const result = await ColdArchiveStore.archiveOldRecords({ ageDays, targetId: meta.id, retainDays });
            const skipped = result.unavailableDatabases?.length
                ? `\n另有 ${result.unavailableDatabases.length} 个失联冷库已跳过（${reportError('E3003', '冷库无法打开，本次归档跳过，源记录仍在热层', { where: 'archiveNow', silent: true })}）；完整导出仍会提示处理。`
                : '';
            const releasedNote = result.released?.released
                ? `其中 ${result.released.released} 条热层副本已过保留期并删除`
                : '';
            const keptNote = result.released?.kept
                ? `\n另有 ${result.released.kept} 条热层副本还没到保留期或校验未通过，暂时保留。`
                : '';
            alert(`归档完成：${result.held} 条记录已写入冷库，热层副本先保留 ${retainDays} 天${releasedNote ? `（${releasedNote}）` : ''}。${skipped}${keptNote}`);
            refreshOpenHistoryLists(true);
            HistoryListRenderer._scheduleStorageLabelUpdate();
            return result;
        },
        async importFile(file) {
            if (!file || typeof file.text !== 'function') throw new Error('未选择有效的 JSON 文件');
            try {
                const meta = await this.ensureDefault();
                const result = await ColdArchiveStore.importFile(meta.id, file);
                if (StorageRouter.isPrimaryMode()) {
                    await StorageRouter.initialize();
                    result.keys.forEach(key => RecordStore._refreshIndexKey(key));
                    if (HistoryViewIndex._index) HistoryViewIndex._rebuild(HistoryViewIndex._index.itemsByKey, true);
                    result.keys.forEach(key => RecordStore._broadcast(key));
                }
                alert(`冷库导入完成：读取 ${result.read} 条，新增 ${result.inserted} 条，合并 ${result.merged} 条。\n本次只写入冷库，未合并到当前记录。`);
                return result;
            } catch (error) {
                throw new Error(`冷库导入失败：${reportError('E4001', error.message, { where: 'ColdArchiveApi.importFile' })}`);
            }
        }
    };

    // ── 备份默认目录：记住用户选定的保存目录，之后每次导出直接写进去 ──
    // 目录句柄不能序列化成字符串，只能存进 IndexedDB；这里单独开一个小库，
    // 绝不与冷库共用库版本，避免升版时把现有冷库判成失联。
    const BackupDirStore = {
        DB_NAME: 'bvh-backup-dir-v1',
        STORE: 'handles',
        KEY: 'default',
        _db: null,
        _open() {
            if (this._db) return Promise.resolve(this._db);
            return new Promise((resolve, reject) => {
                let request;
                try { request = indexedDB.open(this.DB_NAME, 1); } catch (error) { reject(error); return; }
                request.onupgradeneeded = () => {
                    const db = request.result;
                    if (!db.objectStoreNames.contains(this.STORE)) db.createObjectStore(this.STORE, { keyPath: 'id' });
                };
                request.onsuccess = () => { this._db = request.result; resolve(this._db); };
                request.onerror = () => reject(request.error || new Error('无法打开默认目录库'));
            });
        },
        // 读取已记住的目录句柄；库打不开或没设置过都返回 null，调用方照常降级。
        async read() {
            try {
                const db = await this._open();
                return await new Promise((resolve, reject) => {
                    const tx = db.transaction(this.STORE, 'readonly');
                    const request = tx.objectStore(this.STORE).get(this.KEY);
                    request.onsuccess = () => resolve(request.result?.handle || null);
                    request.onerror = () => reject(request.error || new Error('读取默认目录失败'));
                });
            } catch (error) {
                console.warn(`${TAG} 读取默认保存目录失败`, error);
                return null;
            }
        },
        async write(handle) {
            const db = await this._open();
            await new Promise((resolve, reject) => {
                const tx = db.transaction(this.STORE, 'readwrite');
                // 目录名单独存一份：Firefox 等不支持句柄的浏览器也能显示“上次设的是哪个目录”。
                tx.objectStore(this.STORE).put({ id: this.KEY, handle, name: String(handle?.name || ''), ts: Date.now() });
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error || new Error('保存默认目录失败'));
            });
            return true;
        },
        async clear() {
            const db = await this._open();
            await new Promise((resolve, reject) => {
                const tx = db.transaction(this.STORE, 'readwrite');
                tx.objectStore(this.STORE).delete(this.KEY);
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error || new Error('清除默认目录失败'));
            });
            return true;
        }
    };

    // 根据当前过期天数设置更新清理按钮文字。
    function updateCleanupButtonLabels() {
        // 历史页面板上的清理/清空按钮已移除（这两个操作只在设置页保留），
        // 这里只同步仍可能存在的同名入口（例如旧面板遗留的 bvh-clean-expire）的文案。
        const label = `清理已确认备份的过期记录（${CONFIG.EXPIRE_DAY}天）`;
        ['hp-clean', 'bvh-clean-expire'].forEach(id => {
            const button = document.getElementById(id);
            if (button) button.textContent = label;
        });
    }

    // ── 存储业务 API：清理 / 导出 / 导入 / 归并 / 次数重置等按钮背后的具体实现 ──
    // 【模块 M15 · 运维层：面向界面的记录管理操作】
    // 提供清理短观看记录、清理过期记录、调整观看次数、删除记录、导入/导出、
    // 番剧身份修复、旧结构迁移和存储容量提醒等管理功能。
    // 这些操作会调用 RecordStore 维护原始数据，并让索引/列表跟随更新；此处注释不代表额外改变行为。
    const StorageApi = {
        // 最近一次已生成但尚未确认保存的备份（只在本次会话有效，用于设置页的确认闸门）。
        _pendingBackup: null,
        // 按油猴设置清理未达到观看阈值且满足保留期限的短观看记录。
        // ── 清理：短观看 / 过期记录 ──
        cleanShortWatchRecords() {
            const keepMs = CONFIG.SHORT_WATCH_EXPIRE_DAY * 24 * 3600 * 1000;
            const nowTs = TimeTool.now();
            let deletedRecords = 0;
            let deletedSnapshots = 0;

            // 清理单个"观看实体"（扁平记录 或 容器 part）里过期的短观看快照。
            // 返回 null=无可清理；否则 {changed, empty, thresholdChanged}（empty=快照全删光）。
            const cleanEntity = rec => {
                if (!rec || typeof rec !== 'object' || !Array.isArray(rec.snapshots)) return null;
                const oldLength = rec.snapshots.length;
                if (oldLength === 0) return null;
                let hasReachedThreshold = rec.hasReachedWatchThreshold === true;
                let allValidAndShort = true;
                for (const snap of rec.snapshots) {
                    const pos = snap && snap.pos;
                    if (pos === null || pos === undefined || pos === '' || !Number.isFinite(Number(pos)) || Number(pos) < 0) { allValidAndShort = false; continue; }
                    if (Number(pos) >= CONFIG.SHORT_WATCH_MAX_POS_SEC) { hasReachedThreshold = true; allValidAndShort = false; }
                }
                let thresholdChanged = false;
                if (hasReachedThreshold && rec.hasReachedWatchThreshold !== true) { rec.hasReachedWatchThreshold = true; thresholdChanged = true; }
                if (hasReachedThreshold || !allValidAndShort) return { changed: false, empty: false, thresholdChanged };
                const filtered = rec.snapshots.filter(snap => {
                    const ts = snap && snap.ts;
                    const validTimestamp = ts !== null && ts !== undefined && ts !== '' && Number.isFinite(Number(ts)) && Number(ts) > 0;
                    const isDue = validTimestamp && (CONFIG.SHORT_WATCH_EXPIRE_DAY === 0 || nowTs - Number(ts) >= keepMs);
                    if (isDue) { deletedSnapshots++; return false; }
                    return true;
                });
                rec.snapshots = filtered;
                if (filtered.length === 0) return { changed: true, empty: true, thresholdChanged };
                if (filtered.length !== oldLength) {
                    const latest = filtered.reduce((a, b) => (Number(a.ts || 0) >= Number(b.ts || 0) ? a : b));
                    rec.lastTs = Number(latest.ts || rec.lastTs || 0);
                    rec.lastProgress = latest.progress || rec.lastProgress || '0%';
                }
                return { changed: filtered.length !== oldLength, empty: false, thresholdChanged };
            };

            GM_listValues().forEach(key => {
                const rec = RecordNormalizer.normalize(GM_getValue(key));
                if (!rec) return;
                if (rec.type === 'collection') {
                    // 容器：逐 part 清理，快照清空的 part 移除；容器 parts 全空则删容器。
                    let containerChanged = false;
                    rec.parts = rec.parts.filter(part => {
                        const res = cleanEntity(part);
                        if (!res) return true;
                        if (res.changed && res.empty) { deletedRecords++; return false; }
                        if (res.changed || res.thresholdChanged) containerChanged = true;
                        return true;
                    });
                    if (rec.parts.length === 0) { RecordStore.delete(key); deletedRecords++; }
                    else if (containerChanged) RecordStore.set(key, RecordNormalizer.normalize(rec));
                    return;
                }
                const res = cleanEntity(rec);
                if (!res) return;
                if (res.changed && res.empty) { RecordStore.delete(key); deletedRecords++; }
                else if (res.changed || res.thresholdChanged) RecordStore.set(key, RecordNormalizer.normalize(rec));
            });
            return { deletedRecords, deletedSnapshots };
        },

        // 只处理已导出备份且符合过期条件的记录，并在删除前向用户确认。
        // 扫描当前可清理的“已确认备份”记录，分三类：
        // expiredExported（明确超过过期天数）、unknownTimeExported（缺少有效时间戳）、unconfirmedExpired（已过期但不在备份里，不动）。
        // 单独抽出来是为了让设置页的确认面板能先拿到真实条数，再把同一份结果交给 cleanExpireRecords 执行。
        _collectExpireCandidates() {
            const exportedMap = RecordStore._exportedMap();
            const nowTs = TimeTool.now();
            const expiredExported = [];
            const unknownTimeExported = [];
            const addCandidate = (key, episodeKey, entity) => {
                const ts = Number(entity?.lastTs);
                const candidate = { key, episodeKey, ts: Number.isFinite(ts) && ts > 0 ? ts : 0 };
                if (candidate.ts <= 0) unknownTimeExported.push(candidate);
                else if (nowTs - candidate.ts > CONFIG.EXPIRE_MS) expiredExported.push(candidate);
            };

            // 同时统计“已过期但不在任何已确认备份内”的记录：
            // 范围导出后可能只备份了部分记录，这个数字用来解释为什么有些过期记录不会被删。
            let unconfirmedExpired = 0;
            const expiredAt = ts => Number(ts) > 0 && nowTs - Number(ts) > CONFIG.EXPIRE_MS;

            GM_listValues().filter(RecordKey.isRecordKey).forEach(key => {
                const rec = RecordNormalizer.normalize(GM_getValue(key));
                if (!rec || typeof rec !== 'object') return;
                const isExported = Object.prototype.hasOwnProperty.call(exportedMap, key);

                if (RecordKey.isSeasonKey(key) && rec.type === 'collection') {
                    rec.parts.forEach(part => {
                        const episodeKey = [part.bv, part.epKey, part.episodeKey, part.key, part.bvid, part.bvKey]
                            .map(value => String(value || '').trim().toLowerCase())
                            .find(value => RecordKey.isEpisodeKey(value)) || '';
                        // 缺少 ep 身份的旧分集不能安全地映射到删除入口，留待人工处理。
                        if (!episodeKey) return;
                        if (!isExported) {
                            if (expiredAt(part.lastTs)) unconfirmedExpired++;
                            return;
                        }
                        addCandidate(key, episodeKey, part);
                    });
                    return;
                }

                if (!isExported) {
                    if (expiredAt(rec.lastTs)) unconfirmedExpired++;
                    return;
                }
                addCandidate(key, '', rec);
            });

            return { expiredExported, unknownTimeExported, unconfirmedExpired };
        },

        // 清理过期记录。默认走“先问时间不明 → 再问一次”的原生确认；设置页已经走过三步面板时，
        // 传 { confirmed: true, includeUnknownTime } 就跳过这两次确认，避免同一件事问两遍。
        // 返回值：{ cleared: 删除条数, cancelled?: 用户取消 }，供设置页状态行显示真实结果。
        cleanExpireRecords(options = {}) {
            const plan = options.plan || this._collectExpireCandidates();
            const expiredCount = plan.expiredExported.length;
            const unknownCount = plan.unknownTimeExported.length;
            const unconfirmedExpired = plan.unconfirmedExpired;
            const backupNote = this.hasConfirmedBackup()
                ? ''
                : '\n当前还没有“已确认保存”的备份，因此不会删除任何记录；请先导出并在设置页确认保存。';

            if (expiredCount === 0 && unknownCount === 0) {
                alert(
                    `没有可清理的已备份记录。\n清理条件：已确认保存的备份，并且超过 ${CONFIG.EXPIRE_DAY} 天未更新；时间不明的记录会单独询问。番剧按分集判断。` +
                    (unconfirmedExpired > 0 ? `\n\n另有 ${unconfirmedExpired} 条已过期但不在已确认备份内，不会删除。` : '') +
                    backupNote
                );
                return { cleared: 0 };
            }

            let includeUnknownTime = false;
            if (options.confirmed) {
                includeUnknownTime = options.includeUnknownTime === true;
            } else if (unknownCount > 0) {
                includeUnknownTime = confirm(
                    `⚠ 注意：另发现 ${unknownCount} 条已备份但时间不确定的记录/分集（缺少有效时间戳，无法判断是否超过 ${CONFIG.EXPIRE_DAY} 天）。\n\n` +
                    `点击"确定"：也清理这些时间不明的记录。\n点击"取消"：保留时间不明的记录，只清理明确过期的记录。`
                );
            }
            const selected = includeUnknownTime ? [...plan.expiredExported, ...plan.unknownTimeExported] : plan.expiredExported;
            if (selected.length === 0) {
                alert('没有选择要删除的记录，时间不明的记录已保留。');
                return { cleared: 0 };
            }

            const confirmDelete = options.confirmed ? true : confirm(
                `⚠ 高风险：即将清理 ${selected.length} 条记录/分集（删除后无法恢复）：\n` +
                `- 明确超过 ${CONFIG.EXPIRE_DAY} 天且已确认备份：${expiredCount} 条\n` +
                `- 时间不明且已确认备份：${includeUnknownTime ? unknownCount : 0} 条\n\n` +
                `番剧只删除符合条件的分集；清掉某季最后一集时，该季的旧累计数据也会删除。` +
                `未在已确认备份内的记录不会删除${unconfirmedExpired > 0 ? `（当前有 ${unconfirmedExpired} 条已过期但未备份，将保留）` : ''}。确认继续？`
            );
            if (!confirmDelete) return { cleared: 0, cancelled: true };

            // 执行前重新读一次备份登记：面板停留期间可能有别的页面更新过它。
            const exportedMap = RecordStore._exportedMap();
            const touchedSeasons = new Set();
            selected.forEach(candidate => {
                if (candidate.episodeKey) {
                    RecordStore.delete(candidate.episodeKey);
                    touchedSeasons.add(candidate.key);
                } else {
                    RecordStore.delete(candidate.key);
                }
                delete exportedMap[candidate.key];
                if (candidate.episodeKey) delete exportedMap[candidate.episodeKey];
            });
            touchedSeasons.forEach(seasonKey => {
                const season = RecordNormalizer.normalize(GM_getValue(seasonKey, null));
                if (season?.type === 'collection' && season.parts.length === 0) {
                    RecordStore.deleteRaw(seasonKey);
                    delete exportedMap[seasonKey];
                }
            });
            GM_setValue(EXPORTED_RECORDS_KEY, exportedMap);
            alert(`清理完成，共处理 ${selected.length} 条记录/分集。`);
            refreshOpenHistoryLists(true);
            updateCleanupButtonLabels();
            return { cleared: selected.length };
        },

        // 将单条记录的观看次数调低，保留快照、标题、作者和进度等信息。
        // ── 单条编辑：观看次数、删除单条 ──
        async setWatchCount(key, targetCount, collectionContext = null) {
            if (!RecordKey.isRecordKey(key)) return false;
            const nextCount = Number(targetCount);
            if (!Number.isInteger(nextCount) || nextCount < 0 || nextCount > 10000) {
                alert(`请输入 0 到 ${10000} 之间的整数。`);
                return false;
            }
            const episode = RecordKey.isEpisodeKey(key) ? RecordStore.readEpisodeExact(key) : null;
            const partMatch = String(key).match(/^(BV[a-zA-Z0-9]+)\?p=(\d+)$/i);
            const storageKey = collectionContext?.containerKey || episode?.seasonKey || partMatch?.[1] || key;
            try {
                const changed = await StorageRouter.updateRecord(storageKey, data => {
                    const partKey = collectionContext?.partKey || key;
                    const target = data.type === 'collection'
                        ? RecordStore.findCollectionPart(data, partKey, collectionContext?.partNumber || Number(partMatch?.[2]))
                        : data;
                    if (!target) throw new Error('分集已不存在或身份不明确');
                    target.watchCount = nextCount;
                    return data;
                });
                if (!changed) alert('这条观看记录已不存在。');
                refreshOpenHistoryLists(true);
                return changed;
            } catch (error) {
                alert(`观看次数未完成保存：${error.message}`);
                return false;
            }
        },

        // 删除单条记录，并同步更新索引与备份标记。
        async deleteSingleRecord(key) {
            // 番剧分集保存在 ss 容器的 parts[] 中，先精确定位以取得标题。
            let title;
            if (RecordKey.isEpisodeKey(key)) {
                const episode = RecordStore.readEpisodeExact(key);
                if (!episode?.part) {
                    alert('这条观看记录已不存在。');
                    return false;
                }
                title = episode.part.title || key;
            // 5.3.0：分P键对应容器 part；纯BV键可能本身是容器。
            } else if (RecordKey.isPartKey(key)) {
                const m = String(key).match(/^(BV[a-zA-Z0-9]+)\?p=(\d+)$/i);
                const bv = m[1], p = Number(m[2]);
                const container = RecordNormalizer.normalize(GM_getValue(bv, null));
                const part = container?.parts?.find(pp => pp.p === p);
                if (!part) { alert('这条观看记录已不存在。'); return false; }
                title = part.title || key;
            } else {
                if (GM_getValue(key, null) === null) {
                    alert('这条观看记录已不存在。');
                    return false;
                }
                const rec = RecordNormalizer.normalize(GM_getValue(key));
                title = rec?.title || key;
            }
            if (!confirm(`⚠ 确定删除这条视频记录？\n${title}\n\n删除后无法恢复。`)) return false;
            try {
                await RecordStore.delete(key);
                await StorageRouter.requireCommitted(key);
                refreshOpenHistoryLists(true);
                return true;
            } catch (error) {
                alert(`记录未完成删除：${error.message}`);
                return false;
            }
        },

        // ── 导出：完整备份 / 按范围导出 / CSV ──
        // 备份分三段：prepare 构建内容、save 真正写文件、confirm 登记“可清理”。
        // 只有确认文件确实保存之后才写 EXPORTED_RECORDS_KEY；否则清理会删掉没有备份的数据。
        // 范围筛选只作用在最终合并后的记录集上：payload 格式不变，importRecords 无需改动。

        // 判断一条记录是否落在导出范围内。scope 省略或 kind='all' 表示全量。
        // 时间区间按记录（含合集各分集）的最早/最晚观看时间判断，命中区间即纳入。
        _backupScopeFilter(scope) {
            const kind = String(scope?.kind || 'all');
            const since = Number(scope?.since) > 0 ? Number(scope.since) : 0;
            const until = Number(scope?.until) > 0 ? Number(scope.until) : 0;
            const rangeOf = rec => {
                let min = Number(rec?.lastTs) || 0;
                let max = min;
                if (Array.isArray(rec?.parts)) {
                    rec.parts.forEach(part => {
                        const ts = Number(part?.lastTs) || 0;
                        if (!(ts > 0)) return;
                        min = min > 0 ? Math.min(min, ts) : ts;
                        max = Math.max(max, ts);
                    });
                }
                return { min, max };
            };
            return (key, rec) => {
                // kind='gm' 的数据源本身就只有热层（见 buildFullBackupPayload），这里不再按键筛。
                if (kind !== 'all' && kind !== 'gm') {
                    const isBangumi = RecordKey.isBangumiKey(key) || RecordKey.isEpisodeKey(key) || Number(rec?.seasonId) > 0;
                    const isLive = RecordKey.isLiveKey(key);
                    const isCollection = rec?.type === 'collection' && !RecordKey.isSeasonKey(key);
                    const isVideo = !isBangumi && !isLive && !isCollection;
                    if (kind === 'bangumi' && !isBangumi) return false;
                    if (kind === 'live' && !isLive) return false;
                    if (kind === 'collection' && !isCollection) return false;
                    if (kind === 'video' && !isVideo) return false;
                }
                if (!since && !until) return true;
                const { min, max } = rangeOf(rec);
                if (!(max > 0)) return false;
                if (since && max < since) return false;
                if (until && min > until) return false;
                return true;
            };
        },

        // 只构建备份内容，绝不持久化“已备份”标记。返回值结构与原有调用方保持兼容。
        async buildFullBackupPayload(scope = null) {
            // 只导出油猴存储时读热层原样，不经过冷库合并；其余范围仍是“冷库 + 热层”合并后的全集。
            const allRecords = scope?.kind === 'gm'
                ? await StorageRouter.readHotRecordsForBackup()
                : await StorageRouter.readAllRecordsForBackup();
            const exportedAt = Date.now();
            const nowTs = TimeTool.now();
            const exportedMap = RecordStore._exportedMap();
            const inScope = this._backupScopeFilter(scope);
            const records = {};
            for (const [key, normalized] of allRecords) {
                if (!normalized || !inScope(key, normalized)) continue;
                const ts = Number(normalized.lastTs);
                const isExpired = Number.isFinite(ts) && ts > 0 && nowTs - ts > CONFIG.EXPIRE_MS;
                records[key] = { key, data: normalized, isExpired, exportedAt };
                exportedMap[key] = exportedAt;
            }
            return {
                payload: { format: 'bvh-history-backup', version: 2, exportedAt, scope: scope || null, records },
                exportedMap,
                count: Object.keys(records).length
            };
        },

        // 热层只读收集合集容器：跨层分组时与冷库那一份合并后一起判定。
        collectHotCollectionContainers() {
            const containers = [];
            const keys = new Set();
            for (const key of GM_listValues()) {
                if (!RecordKey.isRecordKey(key)) continue;
                const raw = GM_getValue(key, null);
                const rec = RecordNormalizer.normalize(raw);
                if (!rec || rec.type !== 'collection') continue;
                const groupKey = String(rec.collectionKey || '').trim();
                if (!groupKey) continue;
                const rawAlt = typeof raw?.collectionTitle === 'string' ? raw.collectionTitle.trim() : '';
                containers.push({
                    ...rec,
                    key,
                    collectionKey: groupKey,
                    ...(rawAlt && rawAlt !== String(rec.title || '').trim() ? { altTitle: rawAlt } : {})
                });
                keys.add(key);
            }
            return { containers, keys, count: containers.length };
        },
        // 热层侧按键改标题（只在该键确实存在于热层时调用）。写前试算，没变化不写盘。
        async applyTitleToHotContainer(key, title) {
            const current = RecordNormalizer.normalize(GM_getValue(key, null));
            if (!current || current.type !== 'collection') return false;
            const probe = StorageRouter._clone(current);
            const titleChanged = applyContainerTitle(probe, title, 'official');
            const partsChanged = repairCollectionPartTitles(probe);
            if (!titleChanged && !partsChanged) return false;
            try {
                await RecordStore.updateCommitted(key, latest => {
                    if (!latest || latest.type !== 'collection') return latest;
                    applyContainerTitle(latest, title, 'official');
                    repairCollectionPartTitles(latest);
                    return latest;
                });
                return true;
            } catch (error) {
                console.warn(`${TAG} 热层容器标题对齐未完成，保留原值：${key}`, error);
                return false;
            }
        },
        // 生成待保存的备份：内容、文件名、体积都算好，但不写任何存储键。
        // 文件名单独抽出来，因为系统保存对话框必须在点击瞬间先拿到文件名。
        _backupFileName(scope = null) {
            const stamp = new Date().toISOString().slice(0, 10);
            const scopeSuffix = scope && scope.kind && scope.kind !== 'all' ? `_${scope.kind}` : '';
            return `bvh_history_backup_${stamp}${scopeSuffix}.json`;
        },

        async prepareFullBackup(scope = null) {
            let backup;
            try {
                backup = await this.buildFullBackupPayload(scope);
            } catch (error) {
                throw new Error(reportError('E2006', error.message, { where: 'prepareFullBackup' }));
            }
            if (!backup.count) {
                const reason = scope?.kind === 'gm'
                    ? '油猴存储里没有记录：它们可能已全部归档进冷库，或当前已切到 DB 主存模式'
                    : '所选范围内没有可导出的记录';
                throw new Error(reportError('E1003', reason, { where: 'prepareFullBackup' }));
            }
            const json = JSON.stringify(backup.payload, null, 2);
            const prep = {
                payload: backup.payload,
                exportedMap: backup.exportedMap,
                count: backup.count,
                exportedAt: backup.payload.exportedAt,
                json,
                filename: this._backupFileName(scope),
                bytes: new Blob([json]).size,
                scope: scope || null,
                preparedAt: Date.now()
            };
            StorageApi._pendingBackup = prep;
            return prep;
        },

        // 在脚本沙箱里 window 可能是包装过的对象，直接 window.showSaveFilePicker(...) 会报
        // “Illegal invocation”（原生方法拿到的 this 不是真正的 Window）。
        // 这里按“真实窗口优先”的顺序找函数，始终用正确的接收者调用。
        _nativeWindowMethod(name) {
            const receivers = [];
            try { if (typeof unsafeWindow !== 'undefined' && unsafeWindow) receivers.push(unsafeWindow); } catch (error) { /* 没有 unsafeWindow 就跳过 */ }
            try { if (typeof window !== 'undefined' && window) receivers.push(window); } catch (error) { /* 没有 window 就跳过 */ }
            try { if (typeof globalThis !== 'undefined' && globalThis && globalThis !== receivers[receivers.length - 1]) receivers.push(globalThis); } catch (error) { /* 忽略 */ }
            for (const receiver of receivers) {
                try {
                    const fn = receiver && receiver[name];
                    if (typeof fn === 'function') return { fn, receiver };
                } catch (error) { /* 读属性本身可能抛，换下一个 */ }
            }
            return null;
        },

        _nativeSaveFilePicker() {
            return this._nativeWindowMethod('showSaveFilePicker');
        },

        _nativeDirectoryPicker() {
            return this._nativeWindowMethod('showDirectoryPicker');
        },

        // 打开系统保存对话框。环境本身不提供时抛 NotSupportedError，由调用方降级。
        async _openSavePicker(options) {
            const native = this._nativeSaveFilePicker();
            if (!native) throw Object.assign(new Error('当前环境不提供系统保存对话框'), { name: 'NotSupportedError' });
            try {
                return await native.fn.call(native.receiver, options);
            } catch (error) {
                // 沙箱代理仍可能让原生方法拒绝 this：换成无接收者调用再试一次。
                if (!/Illegal invocation/i.test(String(error && error.message))) throw error;
                return await native.fn(options);
            }
        },

        // 这类错误说明“这个环境用不了系统保存对话框”，属于能力缺失而非保存失败，
        // 只记调试信息、不写进运行日志，避免把降级过程当成错误刷屏。
        _isPickerUnavailable(error) {
            const name = String(error && error.name || '');
            const message = String(error && error.message || '');
            return name === 'NotSupportedError' || /Illegal invocation|not a function|undefined is not/i.test(message);
        },

        // 读一次记住的目录并尝试拿到写权限。requestPermission 必须在点击手势内调用，
        // 否则 Chrome 会静默拒绝，所以只能在 requestBackupTarget / 设置按钮里走这条路。
        async _resolveDefaultBackupDir(requestPermission = false) {
            const handle = await BackupDirStore.read();
            if (!handle) return null;
            if (await this.ensureDirPermission(handle, requestPermission)) return handle;
            return null;
        },

        async ensureDirPermission(handle, request = false) {
            const options = { mode: 'readwrite' };
            try {
                if (typeof handle.queryPermission === 'function') {
                    const state = await handle.queryPermission(options);
                    if (state === 'granted') return true;
                    if (!request) return false;
                } else if (!request) {
                    // 没有查询接口又没授权：当作没权限，交给调用方降级。
                    return false;
                }
                if (typeof handle.requestPermission === 'function') {
                    return (await handle.requestPermission(options)) === 'granted';
                }
                return false;
            } catch (error) {
                console.debug('[BVH] 默认目录权限检查失败：', error && error.message);
                return false;
            }
        },

        // 设定/清除默认保存目录。目录句柄只在 IndexedDB 里留一份，不进任何存储键。
        async pickDefaultBackupDir() {
            const native = this._nativeDirectoryPicker();
            if (!native) throw new Error(reportError('E2011', '当前浏览器不支持选择目录（需要 File System Access API）', { where: 'pickDefaultBackupDir' }));
            let handle;
            try { handle = await native.fn.call(native.receiver, { id: 'bvh-backup-dir' }); }
            catch (error) {
                if (error?.name === 'AbortError') return null;
                throw new Error(reportError('E2011', error?.message || String(error), { where: 'pickDefaultBackupDir' }));
            }
            if (!handle) return null;
            if (!await this.ensureDirPermission(handle, true)) throw new Error(reportError('E2012', handle.name || '', { where: 'pickDefaultBackupDir' }));
            await BackupDirStore.write(handle);
            return handle;
        },

        async clearDefaultBackupDir() {
            await BackupDirStore.clear();
            return true;
        },

        // 给界面用的一句话状态：是否设置了目录、目录名、权限是否仍然有效。
        async readDefaultBackupDirInfo() {
            const handle = await BackupDirStore.read();
            if (!handle) return { configured: false, name: '', granted: false };
            const granted = await this.ensureDirPermission(handle, false);
            return { configured: true, name: String(handle.name || ''), granted };
        },

        // 直接写进已授权的目录：createWritable + close() 完成才算落盘，与系统保存对话框同一判定标准。
        async _writeBackupIntoDir(dirHandle, prep) {
            const fileHandle = await dirHandle.getFileHandle(prep.filename, { create: true });
            const writable = await fileHandle.createWritable();
            await writable.write(new Blob([prep.json], { type: 'application/json;charset=utf-8' }));
            await writable.close();
            return { ok: true, method: 'default_dir', fileName: prep.filename, dirName: String(dirHandle.name || '') };
        },

        // 决定这次保存落到哪里：有默认目录就直接授权并静默写入，没有才弹系统保存对话框。
        // cancelled 只代表用户在对话框里主动取消；拿不到任何目标时返回空目标，由保存档位继续降级。
        async requestBackupTarget(filename) {
            const dir = await this._resolveDefaultBackupDir(true);
            if (dir) return { dir, handle: null, cancelled: false, viaDefaultDir: true };
            const pick = await this.requestBackupHandle(filename);
            return { dir: null, handle: pick.handle, cancelled: pick.cancelled, viaDefaultDir: false };
        },

        // 在用户手势内立即请求系统保存句柄。拿不到就返回 null，由调用方降级为普通下载。
        // cancelled=true 表示用户主动取消，此时不应再走下载兜底。
        async requestBackupHandle(filename) {
            if (location.protocol !== 'https:' || !this._nativeSaveFilePicker()) return { handle: null, cancelled: false };
            try {
                const handle = await this._openSavePicker({
                    suggestedName: filename,
                    types: [{ description: '观看记录 JSON 备份', accept: { 'application/json': ['.json'] } }]
                });
                return { handle, cancelled: false };
            } catch (error) {
                if (error?.name === 'AbortError') return { handle: null, cancelled: true };
                if (this._isPickerUnavailable(error)) console.debug('[BVH] 系统保存对话框不可用，改用下一档：', error && error.message);
                else reportError('E2005', error?.message || String(error), { where: 'requestBackupHandle', silent: true });
                return { handle: null, cancelled: false };
            }
        },

        // 真正保存备份。传入已打开的句柄时直接写入并等待 close() 完成；
        // 否则按能力逐档降级：系统保存对话框 → GM_download → 普通下载。
        // 返回 ok=true 只代表“已确认落盘”，pending=true 代表“文件已交出去但没确认”。
        // options.pickerTried=true 表示调用方刚试过保存对话框，这里不再重复弹第二个。
        async saveBackupVerified(prep, preHandle = null, options = {}) {
            if (!prep) return { ok: false, method: 'none', pending: false, code: 'E2006', message: '没有待保存的备份内容' };
            // 已记住的默认目录：一次授权后静默写入，既不弹对话框也不产生下载条目，
            // 但仍然以 createWritable().close() 完成为唯一成功判据。
            if (options.dir) {
                try { return await this._writeBackupIntoDir(options.dir, prep); }
                catch (error) {
                    reportError('E2010', error?.message || String(error), { where: 'writeBackupIntoDir', silent: true });
                }
            }
            const writeWithHandle = async handle => {
                const writable = await handle.createWritable();
                await writable.write(new Blob([prep.json], { type: 'application/json;charset=utf-8' }));
                // close() resolve 才代表数据真正落盘；此前任何异常都视为未保存。
                await writable.close();
                prep.filename = handle.name || prep.filename;
                return { ok: true, method: 'picker', fileName: prep.filename };
            };
            if (preHandle) {
                try { return await writeWithHandle(preHandle); }
                catch (error) { reportError('E2005', error?.message || String(error), { where: 'saveBackupVerified', silent: true }); }
            }
            if (!preHandle && !options.pickerTried) {
                try {
                    const handle = await this._openSavePicker({
                        suggestedName: prep.filename,
                        types: [{ description: '观看记录 JSON 备份', accept: { 'application/json': ['.json'] } }]
                    });
                    return await writeWithHandle(handle);
                } catch (error) {
                    if (error?.name === 'AbortError') {
                        return { ok: false, method: 'picker', pending: false, code: 'E2003', message: '已取消保存，备份未生成，本次不登记为已备份' };
                    }
                    // 缺少用户手势、权限被拒、无此 API 等情况继续降级。
                    if (this._isPickerUnavailable(error)) console.debug('[BVH] 系统保存对话框不可用，改用下一档：', error && error.message);
                    else reportError('E2005', error?.message || String(error), { where: 'saveBackupVerified', silent: true });
                }
            }
            // GM_download 档：下载完成的 onload 回调才是“已保存”的证据；
            // 浏览器首次会弹一次“允许下载”确认，那就是用户本人对这次保存的授权。
            const gmResult = await this._gmDownloadBackup(prep);
            if (gmResult) return gmResult;
            const blob = new Blob([prep.json], { type: 'application/json;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = prep.filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            return {
                ok: false,
                method: 'download',
                pending: true,
                fileName: prep.filename,
                code: 'E2004',
                message: '文件已生成并交给浏览器下载，但脚本无法确认它是否真的保存成功'
            };
        },

        // GM_download 档：能真正判定保存结果，代价是需要 @grant GM_download。
        // 返回 null 表示这一档不可用或下载失败，调用方继续降级为普通下载；
        // 返回对象则一定是终态（成功、超时或拦截），不再产生第二个文件。
        async _gmDownloadBackup(prep) {
            if (typeof GM_download !== 'function') return null;
            // data: URL 而不是 blob: URL：GM_download 在内置下载器里解析 blob: 不稳定，data: 各管理器都能取到。
            const dataUrl = 'data:application/json;charset=utf-8,' + encodeURIComponent(prep.json);
            return await new Promise(resolve => {
                let settled = false;
                let timer = 0;
                const settle = result => {
                    if (settled) return;
                    settled = true;
                    if (timer) clearTimeout(timer);
                    resolve(result);
                };
                // 用户没点“允许下载”时 onload/onerror 都不会来，必须自己收口，否则设置页会一直卡在忙碌状态。
                timer = setTimeout(() => settle({
                    ok: false, method: 'gm_download', pending: false, code: 'E2007',
                    message: '等待下载结果超时（可能是没有点“允许下载”），无法确认文件是否保存'
                }), 90 * 1000);
                try {
                    GM_download({
                        url: dataUrl,
                        name: prep.filename,
                        saveAs: false,
                        onload: () => settle({ ok: true, method: 'gm_download', fileName: prep.filename }),
                        onerror: error => {
                            reportError('E2008', String(error?.error || error?.details || error?.message || error), { where: 'gmDownloadBackup', silent: true });
                            settle(null);
                        },
                        ontimeout: () => {
                            reportError('E2007', 'GM_download 报告超时', { where: 'gmDownloadBackup', silent: true });
                            settle(null);
                        }
                    });
                } catch (error) {
                    reportError('E2008', error?.message || String(error), { where: 'gmDownloadBackup', silent: true });
                    settle(null);
                }
            });
        },

        // 只有确认保存成功才登记“可清理”。登记前逐键比对当前值：
        // prepare 之后被改动过的记录不能算进这份备份，否则新值会被误标为已备份。
        confirmBackup(prep, method = 'download') {
            if (!prep) return { ok: false, marked: 0, stale: 0 };
            const map = RecordStore._exportedMap();
            let marked = 0;
            let stale = 0;
            Object.values(prep.payload?.records || {}).forEach(item => {
                const key = item?.key;
                if (!key) return;
                const raw = StorageRouter.getValue(key, null);
                const current = raw === null || raw === undefined ? null : RecordNormalizer.normalize(raw);
                if (!current || JSON.stringify(current) !== JSON.stringify(item.data)) { stale++; return; }
                map[key] = prep.exportedAt;
                marked++;
            });
            GM_setValue(EXPORTED_RECORDS_KEY, map);
            GM_setValue(BACKUP_CONFIRM_KEY, {
                ts: Date.now(),
                name: prep.filename,
                count: marked,
                stale,
                method,
                scope: prep.scope || null,
                exportedAt: prep.exportedAt
            });
            StorageApi._pendingBackup = null;
            refreshOpenHistoryLists();
            updateCleanupButtonLabels();
            return { ok: true, marked, stale };
        },

        // 设置页用它确认“本次会话已生成但还没确认保存”的备份。
        confirmPendingBackup(method = 'download') {
            const prep = StorageApi._pendingBackup;
            if (!prep) return { ok: false, marked: 0, stale: 0, reason: '本次会话没有待确认的备份，请重新导出' };
            return this.confirmBackup(prep, method);
        },

        cancelPendingBackup() {
            StorageApi._pendingBackup = null;
            return { ok: true };
        },

        // 是否存在“已确认保存且仍有效”的备份：迁移等破坏性操作的前置条件。
        hasConfirmedBackup() {
            const meta = GM_getValue(BACKUP_CONFIRM_KEY, null);
            return !!meta && Object.keys(RecordStore._exportedMap()).length > 0;
        },

        readConfirmedBackup() {
            return GM_getValue(BACKUP_CONFIRM_KEY, null);
        },

        // 本地完整备份读取 GM、全部 IndexedDB 冷库及待处理队列；任何冷库读取失败都不生成部分文件。
        // 一键导出：构建 → 保存 → 仅当确认成功才登记。返回 true 表示“已登记为已备份”。
        // 历史页与设置页都可能有这个入口：加一道重入锁，按住回车连点也不会生成两份文件。
        async exportAllRecords(scope = null) {
            if (StorageApi._exportingBackup) return false;
            StorageApi._exportingBackup = true;
            try {
                return await this._exportAllRecordsOnce(scope);
            } finally {
                StorageApi._exportingBackup = false;
            }
        },

        async _exportAllRecordsOnce(scope = null) {
            // 目标必须在点击手势里确定：有默认目录就直接拿授权，否则同步弹出系统保存对话框。
            const target = await this.requestBackupTarget(this._backupFileName(scope));
            if (target.cancelled) {
                alert('已取消保存：本次没有生成备份，也没有登记为已备份，不会删除任何记录。');
                return false;
            }
            let prep;
            try {
                prep = await this.prepareFullBackup(scope);
            } catch (error) {
                alert(`完整备份失败，未生成文件，也未删除任何记录。\n${error.message}`);
                return false;
            }
            const save = await this.saveBackupVerified(prep, target.handle, { dir: target.dir, pickerTried: true });
            if (!save.ok) {
                alert(
                    `${save.message}。\n共 ${prep.count} 条记录，文件 ${prep.filename}（${ByteTool.format(prep.bytes)}）。\n\n` +
                    `确认方式：打开设置 → 数据导入导出 → 点击“确认已保存”。未确认前不会登记为已备份，清理也不会删除任何记录。`
                );
                return false;
            }
            const result = this.confirmBackup(prep, save.method);
            alert(
                `备份已保存并登记：${prep.filename}（${ByteTool.format(prep.bytes)}，${result.marked} 条）。\n` +
                (result.stale ? `另有 ${result.stale} 条在生成备份后被改动，未登记为已备份。\n` : '') +
                `源记录仍保留在原存储中；超过 ${CONFIG.EXPIRE_DAY} 天或时间不明的记录显示“可清理”。`
            );
            return true;
        },

        // 归并单集(ep)到整季(ss)：
        //snapshotKey 用"分钟+进度"而非精确 ts——
        // 官方历史卡片只有分钟精度，用精确 ts 永远匹配不上播放页秒级快照，
        // 导致 watchCount 被重复累加。
        async mergeEpIntoSeason(options = {}) {
            const silent = options && options.silent === true;
            const epKeys = GM_listValues().filter(k => RecordKey.isEpisodeKey(k));
            if (!epKeys.length) {
                if (!silent) alert('没有单集(ep)记录需要归并。');
                return { merged: [], skipped: [] };
            }
            if (!silent && !confirm('⚠ 注意：将把单集(ep)记录的快照合并进对应整季(ss)记录，并删除 ep 记录。确认继续？')) {
                return { merged: [], skipped: [], cancelled: true };
            }

            const ssCandidates = GM_listValues()
            .filter(k => RecordKey.isSeasonKey(k))
            .map(k => ({ key: k, rec: RecordNormalizer.normalize(GM_getValue(k)) }));
            const merged = [];
            const skipped = [];

            for (const epKey of epKeys) await (async () => {
                const original = GM_getValue(epKey, null);
                const rawEpRec = RecordNormalizer.normalize(original);
                if (!rawEpRec) {
                    skipped.push(epKey);
                    return;
                }
                // 旧版本可能把 ep 键错误保存成 collection，真实观看事实在 data.parts[]，
                // 必须先提取与 epKey 精确匹配的分集；只有单分集旧容器才允许安全兜底。
                let epRec = rawEpRec;
                if (rawEpRec.type === 'collection' && Array.isArray(rawEpRec.parts)) {
                    // 多分集旧容器不能在只迁移其中一集后整条删除；保留原键并报告跳过，防止误删其他集。
                    if (rawEpRec.parts.length > 1) {
                        skipped.push(epKey);
                        return;
                    }
                    const sourcePart = rawEpRec.parts.find(part =>
                        String(part.bv || part.epKey || '').toLowerCase() === String(epKey).toLowerCase()
                    ) || (rawEpRec.parts.length === 1 ? rawEpRec.parts[0] : null);
                    if (!sourcePart) {
                        skipped.push(epKey);
                        return;
                    }
                    epRec = {
                        ...rawEpRec,
                        ...sourcePart,
                        key: epKey,
                        title: sourcePart.title || rawEpRec.title || '',
                        mediaType: rawEpRec.mediaType || sourcePart.mediaType || '番剧',
                        seasonId: Number(sourcePart.seasonId) || Number(rawEpRec.seasonId) || 0,
                        collectionTitle: rawEpRec.title || rawEpRec.collectionTitle || '',
                        collectionKey: rawEpRec.collectionKey || sourcePart.collectionKey || ''
                    };
                }
                const hasViewingFacts = (Array.isArray(epRec.snapshots) && epRec.snapshots.length > 0)
                    || Number(epRec.watchCount) > 0 || Number(epRec.lastTs) > 0
                    || epRec.officialHistorySeen === true || epRec.hasReachedWatchThreshold === true;
                if (!hasViewingFacts) {
                    skipped.push(epKey);
                    return;
                }

                let target = null;
                if (epRec.seasonId) {
                    target = ssCandidates.find(s => String(s.key).toLowerCase() === `ss${epRec.seasonId}`) || null;
                }
                // 精确 ep 身份已存在于某个 ss.parts[] 时，它比标题猜测更可靠。
                if (!target) {
                    target = ssCandidates.find(s => s.rec?.type === 'collection' && Array.isArray(s.rec.parts)
                        && s.rec.parts.some(part => String(part.bv || part.epKey || '').toLowerCase() === String(epKey).toLowerCase())) || null;
                }
                if (!target) {
                    const seriesTitle = String(epRec.collectionTitle || rawEpRec.title || '').replace(/-.*$/, '').trim();
                    // 标题只作最后兜底，而且必须唯一匹配；相似标题可能对应不同季，不能随便归并到第一条。
                    const titleMatches = ssCandidates.filter(s => {
                        const t = String(s.rec?.title || '').trim();
                        return t && seriesTitle && (seriesTitle === t || seriesTitle.startsWith(t) || t.startsWith(seriesTitle));
                    });
                    if (titleMatches.length === 1) target = titleMatches[0];
                }
                if (!target) {
                    skipped.push(epKey);
                    return;
                }

                const existingTarget = RecordNormalizer.normalize(GM_getValue(target.key));
                // 无论 ss 旧记录是 collection 还是早期扁平格式，都统一经分集归并入口写入 parts[]。
                // _mergeEpisodeIntoSeason 会把旧 ss 自身累计数据保存在 legacyAggregate，避免误分配给某一集。
                const migrated = RecordStore._mergeEpisodeIntoSeason(target.key, epKey, epRec, {
                    seasonId: epRec.seasonId || Number(String(target.key).replace(/^ss/i, '')),
                    partTitle: epRec.partTitle || epRec.title || '',
                    partNumber: Number(epRec.p) || Number(epRec.partNumber)
                        || Number((String(epRec.partTitle || epRec.title || '').match(/第\s*(\d+)\s*集/) || [])[1])
                        || (Array.isArray(existingTarget?.parts) ? existingTarget.parts.length + 1 : 1),
                    containerTitle: existingTarget?.title || epRec.collectionTitle || ''
                });
                if (!migrated || migrated.type !== 'collection' || !Array.isArray(migrated.parts)) {
                    // 无法形成标准 ss 容器时不删除源 ep，保证观看事实仍可恢复。
                    skipped.push(epKey);
                    return;
                }
                try {
                    await RecordStore.setCommitted(target.key, migrated);
                    await RecordStore.deleteRawCommitted(epKey, JSON.stringify(original));
                    merged.push(`${epKey} → ${target.key}`);
                } catch (error) {
                    skipped.push(epKey);
                    console.error(`${TAG} 分集归并未完成，未删除的源键保留：${epKey}`, error);
                }
            })();

            if (silent) {
                if (merged.length) {
                    console.log(`[Bilibili History] 自动归并单集(ep)到整季(ss)：${merged.length} 条`, merged);
                }
            } else {
                alert(
                    `归并完成。\n已归并：${merged.length} 条\n` +
                    `${merged.length ? '· ' + merged.join('\n· ') : ''}\n` +
                    `跳过（找不到对应整季）：${skipped.length} 条` +
                    `${skipped.length ? '\n· ' + skipped.join('\n· ') : ''}`
                );
            }
            refreshOpenHistoryLists();
            return { merged, skipped };
        },

        // 把记录及其快照整理成 CSV 行，格式化时间和播放位置后触发下载。
        // 热层 CSV 与“全部记录”CSV 共用这一套列与格式，差别只在传入的记录集。
        _exportCSV(entries, label, fileSuffix = '') {
            const nowTs = TimeTool.now();
            const exportedAt = new Date().toLocaleString('sv-SE');

            const formatTimestamp = value => {
                if (value === null || value === undefined || value === '') return '';
                const n = Number(value);
                if (!Number.isFinite(n) || n <= 0) return '';
                const ms = n > 1e11 ? n : n * 1000;
                const d = new Date(ms);
                return Number.isNaN(d.getTime())
                    ? String(value)
                : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
            };
            const formatSeconds = value => {
                if (value === null || value === undefined || value === '') return '';
                const n = Number(value);
                if (!Number.isFinite(n) || n < 0) return String(value);
                const total = Math.floor(n);
                const h = Math.floor(total / 3600);
                const m = Math.floor((total % 3600) / 60);
                const sec = total % 60;
                return h > 0
                    ? `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
                : `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
            };
            const csvCell = value => {
                const text = value === null || value === undefined ? '' : String(value);
                return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
            };

            const rows = [CSV_COLUMNS.map(h => csvCell(h[1])).join(',')];
            let recordCount = 0;

            const records = [];
            entries.forEach((normalized, key) => {
                if (!normalized) return;
                if (normalized.type === 'collection' && Array.isArray(normalized.parts)) {
                    // 可读 CSV 按分集展开合集容器；不能把容器本身当成普通视频，否则 watchCount/snapshots 会变成 0/空。
                    normalized.parts.forEach(part => {
                        const p = Math.max(1, Number(part.p) || 1);
                        const bv = String(part.bv || (/^BV/i.test(key) ? key : '')).trim();
                        // CSV 只对真正的 BV 多 P 容器输出 ?p=N，其他合集按原始 BV/ep 键导出。
                        const isBvMultiPartContainer = /^BV[a-zA-Z0-9]+$/i.test(String(key))
                            && /^BV[a-zA-Z0-9]+$/i.test(bv)
                            && bv.toUpperCase() === String(key).toUpperCase();
                        const partKey = part.epKey ? String(part.epKey) : (bv ? (String(bv).includes('?p=') ? bv : `${bv}${isBvMultiPartContainer && p > 1 ? `?p=${p}` : ''}`) : `${key}#part-${p}`);
                        records.push({
                            key: partKey,
                            normalized: {
                                title: part.title || '', authorName: normalized.authorName || '',
                                mediaType: normalized.mediaType || '视频', mediaTags: [], mediaSubtitle: part.smallCollectionTitle || '',
                                collectionTitle: normalized.title || '', smallCollectionTitle: part.smallCollectionTitle || '',
                                collectionKey: normalized.collectionKey || key, partNumber: p,
                                partTotal: part.partTotal || normalized.parts.length,
                                lastTs: Number(part.lastTs) || 0, lastProgress: part.lastProgress || '0%',
                                watchCount: Number(part.watchCount) || 0, snapshots: Array.isArray(part.snapshots) ? part.snapshots : [],
                                hasReachedWatchThreshold: part.hasReachedWatchThreshold === true
                            }
                        });
                    });
                    if (normalized.legacyAggregate && typeof normalized.legacyAggregate === 'object') {
                        const legacy = normalized.legacyAggregate;
                        records.push({ key: `${key}#legacy`, normalized: { title: legacy.title || normalized.title || '', authorName: normalized.authorName || '', mediaType: normalized.mediaType || '番剧', mediaTags: [], mediaSubtitle: '', collectionTitle: normalized.title || '', collectionKey: normalized.collectionKey || key, lastTs: Number(legacy.lastTs) || 0, lastProgress: legacy.lastProgress || '0%', watchCount: Number(legacy.watchCount) || 0, snapshots: Array.isArray(legacy.snapshots) ? legacy.snapshots : [], hasReachedWatchThreshold: legacy.hasReachedWatchThreshold === true } });
                    }
                    // 空合集仍导出容器信息，避免仅含元数据的合集在 CSV 中彻底消失。
                    if (!normalized.parts.length && !normalized.legacyAggregate) records.push({ key, normalized: { ...normalized, title: normalized.title || '', watchCount: 0, lastTs: 0, lastProgress: '0%', snapshots: [], collectionTitle: normalized.title || '', collectionKey: normalized.collectionKey || key } });
                    return;
                }
                records.push({ key, normalized });
            });
            records.sort((a, b) => {
                const countDiff = Number(b.normalized.watchCount || 0) - Number(a.normalized.watchCount || 0);
                return countDiff || Number(b.normalized.lastTs || 0) - Number(a.normalized.lastTs || 0);
            });

            records.forEach(({ key, normalized }) => {
                recordCount++;
                const ts = Number(normalized.lastTs) || 0;
                const base = {
                    bv_key: key,
                    title: normalized.title || '',
                    author_name: normalized.authorName || '',
                    media_type: normalized.mediaType || '视频',
                    media_tags: (normalized.mediaTags || []).join('、'),
                    media_subtitle: normalized.mediaSubtitle || '',
                    collection_title: normalized.collectionTitle || '',
                    small_collection_title: normalized.smallCollectionTitle || '',
                    collection_key: normalized.collectionKey || '',
                    part_number: normalized.partNumber || '',
                    part_total: normalized.partTotal || '',
                    is_expired: ts > 0 && nowTs - ts > CONFIG.EXPIRE_MS ? '是' : '否',
                    last_ts: formatTimestamp(ts),
                    last_progress: normalized.lastProgress || '',
                    watch_count: normalized.watchCount || 0,
                    has_reached_watch_threshold: normalized.hasReachedWatchThreshold ? '是' : '否',
                    file_format: 'bvh-history-csv',
                    file_version: 1,
                    exported_at: exportedAt
                };

                const snapshots = Array.isArray(normalized.snapshots) ? normalized.snapshots.slice() : [];
                snapshots.sort((a, b) => Number(b?.ts || 0) - Number(a?.ts || 0));
                const rowSnapshots = snapshots.length ? snapshots : [null];

                rowSnapshots.forEach(snap => {
                    const row = {
                        ...base,
                        snapshot_ts: snap ? formatTimestamp(snap.ts) : '',
                        snapshot_pos: snap ? formatSeconds(snap.pos) : '',
                        snapshot_progress: snap ? (snap.progress || '') : '',
                        snapshot_watch_time: snap ? (snap.watchTimeStr || '') : '',
                        snapshot_completed: snap ? (snap.completed === true ? '是' : '') : '',
                        snapshot_author: snap ? (normalized.authorName || '') : ''
                    };
                    rows.push(CSV_COLUMNS.map(([keyName]) => csvCell(row[keyName])).join(','));
                });
            });

            const blob = new Blob(['\ufeff' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `bvh_history_readable${fileSuffix}_${new Date().toISOString().slice(0, 10)}.csv`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            alert(`CSV 导出完成。\n来源：${label}\n视频记录：${recordCount} 条\n导出行数（按快照展开）：${rows.length - 1} 行\n此 CSV 仅用于查看和分析，不会被登记为可清理的 JSON 备份。`);
        },

        // 只导出热层（油猴存储）里的记录；DB 主存模式下热层即当前库，结果等价全量。
        exportCSVRecords() {
            const hot = new Map();
            GM_listValues().filter(RecordKey.isRecordKey).forEach(key => {
                const normalized = RecordNormalizer.normalize(GM_getValue(key));
                if (normalized) hot.set(key, normalized);
            });
            return this._exportCSV(hot, '油猴热层记录', '');
        },

        // 导出全部记录：热层与所有冷库合并后再展开，已归档的记录也会出现在 CSV 里。
        // 与完整备份同源（readAllRecordsForBackup），但不登记任何“已备份”标记。
        async exportAllCSVRecords() {
            let entries;
            try {
                entries = await StorageRouter.readAllRecordsForBackup();
            } catch (error) {
                throw new Error(reportError('E2001', error.message || String(error), { where: 'exportAllCSVRecords' }));
            }
            if (!entries || !entries.size) throw new Error(reportError('E1003', '当前没有任何记录可导出', { where: 'exportAllCSVRecords' }));
            return this._exportCSV(entries, '全部记录（热层 + 冷库）', '_all');
        },

        // 读取 JSON 备份，校验并归一化数据，再按记录键合并或写入本地存储。
        // ── 导入：JSON 导入与同键合并 ──
        importRecords() {
            if (!confirm('⚠ 注意：导入番剧时会按 ss 季和 ep 分集身份合并；无法确认归属的分集会跳过。建议先导出当前数据作为备份，确认继续导入？')) return;

            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.json,application/json';
            input.onchange = e => {
                const file = e.target.files && e.target.files[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = async evt => {
                    try {
                        const rawText = String(evt.target.result || '');
                        let rawData;
                        try {
                            rawData = JSON.parse(rawText);
                        } catch (parseError) {
                            let txt = rawText;
                            txt = txt.replace(/'([a-zA-Z0-9_]+)'(\s*:)/g, '"$1"$2');
                            txt = txt.replace(/:\s*'([^']*?)'(?=\s*[,}\]])/g, ':"$1"');
                            txt = txt.replace(/,\s*}/g, '}').replace(/,\s*]/g, ']');
                            rawData = JSON.parse(txt);
                        }
                        if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
                            throw new Error('备份顶层必须是 JSON 对象。');
                        }

                        const sourceRecords = ['bvh-history-backup', 'bvh-cold-backup'].includes(rawData.format) && rawData.records && typeof rawData.records === 'object'
                        ? rawData.records : rawData;
                        const exportedMap = RecordStore._exportedMap();
                        let importCnt = 0;
                        let skipCnt = 0;
                        const errors = [];
                        const partHasEpisode = (part, episodeKey) => [part.bv, part.epKey, part.episodeKey, part.key, part.bvid, part.bvKey]
                            .some(value => String(value || '').trim().toLowerCase() === episodeKey);
                        // 只根据明确的合集归属分组；仅标题相同或“第 1 集”不足以推断是同一合集。
                        const flatGroups = new Map();
                        for (const sourceKey of Object.keys(sourceRecords)) {
                            const entry = sourceRecords[sourceKey];
                            const key = RecordKey.isRecordKey(sourceKey) ? sourceKey : (RecordKey.isRecordKey(entry?.key) ? entry.key : '');
                            if (!collectionPartIdentity(key) || RecordKey.isSeasonKey(key) || RecordKey.isEpisodeKey(key)) continue;
                            const raw = entry && typeof entry === 'object' && Object.prototype.hasOwnProperty.call(entry, 'data') ? entry.data : entry;
                            const record = RecordNormalizer.normalize(raw);
                            if (!record || record.type === 'collection' || Number(record.seasonId) > 0) continue;
                            const collectionKey = String(record.collectionKey || '').trim();
                            const collectionTitle = String(record.collectionTitle || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
                            const authorName = String(record.authorName || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
                            const explicitParts = Number(record.partTotal) > 1 || Number(record.partNumber) > 1
                                || Number(record.collectionOrder) > 0 || !!String(record.smallCollectionTitle || '').trim();
                            const groupKey = collectionKey ? `key:${collectionKey}`
                                : (collectionTitle && authorName && explicitParts ? `title:${collectionTitle}|author:${authorName}` : '');
                            if (!groupKey) continue;
                            if (!flatGroups.has(groupKey)) flatGroups.set(groupKey, []);
                            flatGroups.get(groupKey).push({ key, record });
                        }
                        const groupedFlatRecords = new Map();
                        const groupedFlatKeys = new Set();
                        for (const [groupKey, members] of flatGroups) {
                            if (members.length < 2) continue;
                            const ids = members.map(({ key, record }) => collectionPartIdentity(key, record));
                            if (ids.some(id => !id) || new Set(ids).size !== ids.length) continue;
                            const stableKey = groupKey.startsWith('key:') ? groupKey.slice(4) : '';
                            const identityTitle = groupKey.startsWith('title:') ? groupKey.slice(6).split('|author:')[0] : '';
                            const identityAuthor = groupKey.startsWith('title:') ? groupKey.split('|author:')[1] || '' : '';
                            const existingContainers = GM_listValues().filter(key => {
                                const rec = RecordNormalizer.normalize(GM_getValue(key, null));
                                if (rec?.type !== 'collection' || RecordKey.isSeasonKey(key)) return false;
                                const localKey = String(rec.collectionKey || '').trim();
                                if (stableKey) return localKey === stableKey;
                                const localTitle = String(rec.title || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
                                const localAuthor = String(rec.authorName || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
                                return localTitle === identityTitle && localAuthor === identityAuthor;
                            });
                            if (existingContainers.length > 1) continue;
                            const targetKey = existingContainers[0] || members.map(member => member.key)
                                .filter(RecordKey.isPlainBvKey).sort((a, b) => a.localeCompare(b))[0];
                            if (!targetKey || groupedFlatRecords.has(targetKey)) continue;
                            const current = RecordNormalizer.normalize(GM_getValue(targetKey, null));
                            const containerGroupKey = stableKey || `import:${groupKey}`;
                            if (current?.type === 'collection' && current.collectionKey && stableKey && current.collectionKey !== stableKey) continue;
                            if (current && current.type !== 'collection' && current.collectionKey && current.collectionKey !== stableKey) continue;
                            let container = current?.type === 'collection' ? current : {
                                type: 'collection', key: targetKey, title: '', authorName: '', mediaType: '视频',
                                collectionKey: containerGroupKey, parts: [], schemaVersion: 4
                            };
                            if (current?.type === 'collection' && !container.collectionKey) container.collectionKey = containerGroupKey;
                            const memberCollectionTitle = members.find(member => member.record.collectionTitle)?.record.collectionTitle || '';
                            if (memberCollectionTitle) applyContainerTitle(container, memberCollectionTitle, 'collection');
                            if (!container.authorName) container.authorName = members.find(member => member.record.authorName)?.record.authorName || '';
                            const originalValues = new Map();
                            let safe = true;
                            for (const member of members) {
                                const previous = GM_getValue(member.key, null);
                                const prior = RecordNormalizer.normalize(previous);
                                if (prior?.type === 'collection' && member.key !== targetKey) { safe = false; break; }
                                if (prior?.type !== 'collection' && prior?.collectionKey && prior.collectionKey !== stableKey) { safe = false; break; }
                                if (previous !== null && prior?.type !== 'collection') originalValues.set(member.key, JSON.stringify(previous));
                                const identity = collectionPartIdentity(member.key, member.record);
                                const page = Number(identity.match(/\?p=(\d+)$/)?.[1]) || 1;
                                const part = { ...member.record, p: page,
                                    bv: `${member.key.split('?')[0]}${page > 1 ? `?p=${page}` : ''}`,
                                    title: member.record.partTitle || member.record.title || '' };
                                // 同键原 GM 记录的快照/次数必须先并入容器，不能直接覆盖。
                                const oldPart = prior && prior.type !== 'collection'
                                    ? { ...prior, p: page, bv: part.bv, title: prior.partTitle || prior.title || '' } : null;
                                if (oldPart) {
                                    const incoming = { type: 'collection', key: targetKey, parts: [part] };
                                    part.snapshots = mergeContainers({ type: 'collection', key: targetKey, parts: [oldPart] }, incoming).parts[0].snapshots;
                                    part.watchCount = Math.max(Number(part.watchCount) || 0, Number(oldPart.watchCount) || 0);
                                    if (Number(oldPart.lastTs) > Number(part.lastTs)) {
                                        part.lastTs = oldPart.lastTs;
                                        part.lastProgress = oldPart.lastProgress;
                                    }
                                }
                                container = mergeContainers(container, { type: 'collection', key: targetKey, parts: [part] });
                            }
                            if (!safe) continue;
                            const expected = new Set(ids);
                            const normalized = RecordNormalizer.normalize(container);
                            if (!normalized || ![...expected].every(id => normalized.parts.some(part => collectionPartIdentity(part.bv, part) === id))) continue;
                            groupedFlatRecords.set(targetKey, {
                                container: normalized,
                                members,
                                originalValues,
                                expected
                            });
                            members.forEach(member => groupedFlatKeys.add(member.key));
                        }
                        for (const sourceKey of Object.keys(sourceRecords)) await (async () => {
                            try {
                                const entry = sourceRecords[sourceKey];
                                const key = RecordKey.isRecordKey(sourceKey)
                                ? sourceKey
                                : (entry && RecordKey.isRecordKey(entry.key) ? entry.key : null);
                                if (!key) return;

                                const data = entry && typeof entry === 'object' && Object.prototype.hasOwnProperty.call(entry, 'data')
                                ? entry.data : entry;
                                const normalized = RecordNormalizer.normalize(data);
                                if (!normalized) throw new Error('无法识别记录结构');
                                // 预分组将在所有其他记录导入后统一落盘；避免先写扁平键再覆盖合集。
                                if (groupedFlatKeys.has(key) && normalized.type !== 'collection') return;

                                if (RecordKey.isSeasonKey(key)) {
                                    const normalizedKey = key.toLowerCase();
                                    const seasonId = Number(normalizedKey.replace(/^ss/i, ''));
                                    if (!Number.isSafeInteger(seasonId) || seasonId <= 0) throw new Error('季 ID 无效');
                                    if (Number(normalized.seasonId) > 0 && Number(normalized.seasonId) !== seasonId) {
                                        throw new Error(`记录中的 seasonId 与 ${normalizedKey} 不一致`);
                                    }

                                    let incomingSeason;
                                    if (normalized.type === 'collection') {
                                        const mismatchedPart = normalized.parts.find(part => Number(part.seasonId) > 0 && Number(part.seasonId) !== seasonId);
                                        if (mismatchedPart) throw new Error(`分集 ${mismatchedPart.epKey || mismatchedPart.bv || '未知'} 的 seasonId 与 ${normalizedKey} 不一致`);
                                        incomingSeason = { ...normalized, key: normalizedKey };
                                    } else {
                                        incomingSeason = seasonContainerFromFlatRecord(normalizedKey, normalized);
                                    }
                                    if (!incomingSeason || incomingSeason.type !== 'collection') throw new Error('无法转换为季容器');

                                    const existingRaw = GM_getValue(normalizedKey, null);
                                    const existingNormalized = RecordNormalizer.normalize(existingRaw);
                                    const existingSeason = !existingNormalized
                                        ? null
                                        : (existingNormalized.type === 'collection'
                                            ? { ...existingNormalized, key: normalizedKey }
                                            : seasonContainerFromFlatRecord(normalizedKey, existingNormalized));
                                    const mergedSeason = existingSeason
                                        ? mergeContainers(existingSeason, incomingSeason)
                                        : incomingSeason;
                                    await RecordStore.setCommitted(normalizedKey, RecordNormalizer.normalize({ ...mergedSeason, key: normalizedKey }));
                                    delete exportedMap[key];
                                    delete exportedMap[normalizedKey];
                                    importCnt++;
                                    return;
                                }

                                if (RecordKey.isEpisodeKey(key)) {
                                    const episodeKey = key.toLowerCase();
                                    let episodeRecord = normalized;
                                    if (normalized.type === 'collection') {
                                        const sourcePart = normalized.parts.find(part => partHasEpisode(part, episodeKey))
                                            || (normalized.parts.length === 1 ? normalized.parts[0] : null);
                                        if (!sourcePart) throw new Error('备份中的 ep 记录无法唯一对应分集');
                                        episodeRecord = {
                                            ...sourcePart,
                                            title: sourcePart.title || '',
                                            partTitle: sourcePart.title || '',
                                            partNumber: Number(sourcePart.p) || 0,
                                            seasonId: Number(sourcePart.seasonId) || Number(data?.seasonId) || 0,
                                            collectionTitle: normalized.title || '',
                                            collectionKey: normalized.collectionKey || '',
                                            authorName: normalized.authorName || '',
                                            mediaType: normalized.mediaType || '番剧'
                                        };
                                    }

                                    let seasonId = Number(episodeRecord.seasonId) || Number(data?.seasonId) || 0;
                                    let seasonKey = Number.isSafeInteger(seasonId) && seasonId > 0 ? `ss${seasonId}` : '';
                                    if (!seasonKey) {
                                        seasonKey = GM_listValues().find(candidateKey => {
                                            if (!RecordKey.isSeasonKey(candidateKey)) return false;
                                            const container = RecordNormalizer.normalize(GM_getValue(candidateKey, null));
                                            return container?.type === 'collection' && container.parts.some(part => partHasEpisode(part, episodeKey));
                                        }) || '';
                                        if (seasonKey) seasonId = Number(String(seasonKey).replace(/^ss/i, '')) || 0;
                                    }
                                    if (!seasonKey || !seasonId) throw new Error('无法根据 seasonId 或本地精确 ep 身份确定所属 ss，已跳过');

                                    episodeRecord.seasonId = seasonId;
                                    const partNumber = Number(episodeRecord.partNumber) || Number(episodeRecord.p) || 0;
                                    const localSeason = RecordNormalizer.normalize(GM_getValue(seasonKey, null));
                                    const collectionKey = localSeason?.type === 'collection' && localSeason.collectionKey
                                        ? localSeason.collectionKey
                                        : (episodeRecord.collectionKey || '');
                                    const written = await RecordStore.upsertRecordCommitted(episodeKey, episodeRecord, {
                                        episodeKey,
                                        seasonKey,
                                        seasonId,
                                        partTitle: episodeRecord.partTitle || episodeRecord.title || '',
                                        verifiedPartNumber: partNumber,
                                        partTotal: Number(episodeRecord.partTotal) || 0,
                                        sectionTitle: episodeRecord.sectionTitle || '',
                                        collectionKey,
                                        disallowLegacyPartFallback: true
                                    });
                                    if (!written) throw new Error('无法安全合并到目标季，已跳过');
                                    delete exportedMap[episodeKey];
                                    delete exportedMap[seasonKey];
                                    importCnt++;
                                    return;
                                }

                                const existing = RecordNormalizer.normalize(GM_getValue(key));
                                // 合集容器导入：同key容器不再整体覆盖。先找本地可合并目标
                                // （去?p=后同BV，或标题相同且作者相同），命中则合并分集与快照，
                                // 避免导入不同版本时产生重复或丢掉本地观看记录；都不命中才整体写入。
                                if (normalized.type === 'collection') {
                                    let target = (existing && existing.type === 'collection') ? existing : null;
                                    let targetKey = target ? key : null;
                                    if (!target) {
                                        const hit = findLocalContainerToMerge(normalized, key);
                                        if (hit) { target = hit.container; targetKey = hit.key; }
                                    }
                                    if (target) {
                                        const merged = mergeContainers(target, normalized);
                                        await RecordStore.setCommitted(targetKey, merged);
                                        delete exportedMap[targetKey];
                                        importCnt++;
                                        return;
                                    }
                                    await RecordStore.setCommitted(key, normalized);
                                    delete exportedMap[key];
                                    importCnt++;
                                    return;
                                }
                                if (existing) {
                                    ['authorName', 'mediaType', 'mediaSubtitle', 'collectionTitle', 'smallCollectionTitle'].forEach(field => {
                                        const incoming = normalized[field];
                                        const local = existing[field];
                                        const incomingEmpty = incoming == null || (typeof incoming === 'string' && !incoming.trim());
                                        if (incomingEmpty && local) normalized[field] = local;
                                    });
                                    // 旧记录没有 titleSource 时按已有本地标题处理：导入不能用另一个来源的标题覆盖它。
                                    if (existing.title && normalized.title && existing.title !== normalized.title) {
                                        // 标题冲突只保留本地具体视频标题；除非明确属于合集，否则不把新标题塞进合集标题字段。
                                        const hasCollectionStructure = normalized.type === 'collection'
                                            || Number(normalized.partTotal) > 1
                                            || Number(normalized.partNumber) > 1
                                            || !!String(normalized.collectionKey || '').trim()
                                            || !!String(normalized.smallCollectionTitle || '').trim()
                                            || Number(normalized.seasonId) > 0;
                                        if (hasCollectionStructure) normalized.collectionTitle = normalized.collectionTitle || normalized.title;
                                        normalized.title = existing.title;
                                        normalized.titleSource = existing.titleSource || 'player';
                                    } else if (!normalized.title && existing.title) {
                                        normalized.title = existing.title;
                                        normalized.titleSource = existing.titleSource || 'player';
                                    }
                                    if (!normalized.titleSource && existing.titleSource) normalized.titleSource = existing.titleSource;
                                    if (normalized.mediaType === '视频' && existing.mediaType && existing.mediaType !== '视频') {
                                        normalized.mediaType = existing.mediaType;
                                    }
                                    if ((!Array.isArray(normalized.mediaTags) || normalized.mediaTags.length === 0)
                                        && Array.isArray(existing.mediaTags) && existing.mediaTags.length) {
                                        normalized.mediaTags = existing.mediaTags.slice();
                                    }

                                    // 普通扁平记录按观看事实合并，避免旧备份回滚本地较新的观看时间/快照。
                                    const getLatestState = record => {
                                        const snapshots = Array.isArray(record.snapshots) ? record.snapshots : [];
                                        const latestSnapshot = snapshots.reduce((latest, snapshot) =>
                                            Number(snapshot?.ts || 0) > Number(latest?.ts || 0) ? snapshot : latest, null);
                                        const lastTs = Number(record.lastTs) || 0;
                                        const snapshotTs = Number(latestSnapshot?.ts) || 0;
                                        return snapshotTs > lastTs
                                            ? { ts: snapshotTs, progress: latestSnapshot.progress || record.lastProgress || '0%' }
                                            : { ts: lastTs, progress: record.lastProgress || '0%' };
                                    };
                                    const localState = getLatestState(existing);
                                    const importedState = getLatestState(normalized);

                                    const mergedSnapshots = new Map();
                                    [...(Array.isArray(existing.snapshots) ? existing.snapshots : []),
                                        ...(Array.isArray(normalized.snapshots) ? normalized.snapshots : [])]
                                        .forEach(snapshot => {
                                            if (!snapshot || typeof snapshot !== 'object') return;
                                            const signature = `${Number(snapshot.ts) || 0}|${snapshot.pos == null ? '' : Number(snapshot.pos)}|${String(snapshot.progress || '')}|${snapshot.completed === true ? 1 : 0}`;
                                            const previous = mergedSnapshots.get(signature);
                                            if (!previous || String(snapshot.watchTimeStr || '').length > String(previous.watchTimeStr || '').length) {
                                                mergedSnapshots.set(signature, { ...snapshot });
                                            }
                                        });
                                    normalized.snapshots = RecordNormalizer.keepSnapshotsWithinLimit(
                                        [...mergedSnapshots.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0))
                                    );

                                    const latestState = importedState.ts > localState.ts ? importedState : localState;
                                    normalized.lastTs = latestState.ts;
                                    normalized.lastProgress = latestState.progress;
                                    normalized.watchCount = Math.max(
                                        Number(existing.watchCount) || 0,
                                        Number(normalized.watchCount) || 0,
                                        normalized.snapshots.length
                                    );
                                    normalized.hasReachedWatchThreshold = existing.hasReachedWatchThreshold === true
                                        || normalized.hasReachedWatchThreshold === true;
                                    normalized.officialHistorySeen = existing.officialHistorySeen === true
                                        || normalized.officialHistorySeen === true;
                                }

                                await RecordStore.setCommitted(key, normalized);
                                delete exportedMap[key];
                                importCnt++;
                            } catch (itemError) {
                                skipCnt++;
                                // 单条失败按错误码记录：详情带上是哪个键，方便逐条定位。
                                const detail = `${sourceKey}: ${itemError.message}`;
                                reportError('E1203', detail, { where: 'importRecords' });
                                errors.push({ code: 'E1203', label: ERR.E1203, detail });
                                console.warn(`导入记录 ${sourceKey} 失败：`, itemError);
                            }
                        })();

                        // 先处理非分组记录，再迁移扁平合集，避免同一份备份里已成型容器被后续覆盖。
                        for (const [targetKey, grouped] of groupedFlatRecords) {
                            try {
                                let latest = RecordNormalizer.normalize(GM_getValue(targetKey, null));
                                if (latest?.type === 'collection') {
                                    if (latest.collectionKey && latest.collectionKey !== grouped.container.collectionKey) {
                                        throw new Error('目标合集身份已变化');
                                    }
                                    latest = mergeContainers(latest, grouped.container);
                                } else {
                                    latest = grouped.container;
                                }
                                if (!latest || latest.type !== 'collection') throw new Error('合集容器无效');
                                const existingIds = new Set(latest.parts.map(part => collectionPartIdentity(part.bv, part)));
                                if ([...grouped.expected].some(id => !existingIds.has(id))) throw new Error('合集分集身份校验失败');
                                const persisted = RecordNormalizer.normalize(await RecordStore.setCommitted(targetKey, latest));
                                if (!persisted || grouped.expected.size > persisted.parts.length
                                    || [...grouped.expected].some(id => !persisted.parts.some(part => collectionPartIdentity(part.bv, part) === id))) {
                                    throw new Error('合集写入回读校验失败；原始 GM 记录未删除');
                                }
                                for (const [sourceKey, original] of grouped.originalValues) {
                                    if (sourceKey !== targetKey) await RecordStore.deleteRawCommitted(sourceKey, original);
                                }
                                grouped.members.forEach(({ key }) => { delete exportedMap[key]; importCnt++; });
                                delete exportedMap[targetKey];
                            } catch (error) {
                                skipCnt += grouped.members.length;
                                // 合集相关失败分两类：身份冲突（E1201）与写入回读不一致（E1202）。
                                const code = /身份/.test(String(error.message)) ? 'E1201' : 'E1202';
                                const detail = `${targetKey}: ${error.message}`;
                                reportError(code, detail, { where: 'importRecords' });
                                errors.push({ code, label: ERR[code], detail });
                                console.warn(`归并扁平合集 ${targetKey} 失败：`, error);
                            }
                        }

                        GM_setValue(EXPORTED_RECORDS_KEY, exportedMap);
                        // 失败按错误码归类显示：同类失败合并成“E1201 ×2”，不再只截取前 5 条自由文本。
                        const errorLines = ErrorLog.summarize(errors)
                            .map(bucket => `${bucket.code} · ${bucket.label} ×${bucket.count}${bucket.first ? `｜例：${bucket.first}` : ''}`);
                        alert(
                            `导入完成 · 新增 ${importCnt} 条 / 跳过 ${skipCnt} 条 / 失败 ${errors.length} 条\n` +
                            (errorLines.length ? `\n失败明细：\n${errorLines.join('\n')}` : '') +
                            `\n\n导入的记录需要重新导出备份并确认保存后，才会被标记为可清理。\n完整记录见设置页“运行日志”。`
                        );
                        refreshOpenHistoryLists();
                    } catch (err) {
                        // 解析阶段失败与后续写入失败分开报码，便于判断是文件问题还是数据问题。
                        const code = err?.name === 'SyntaxError' ? 'E1001' : 'E1101';
                        alert(`导入失败：${reportError(code, err.message, { where: 'importRecords' })}`);
                    }
                };
                reader.readAsText(file, 'utf-8');
            };
            input.click();
        },

        // 删除当前视频或番剧单集对应的本地记录，并处理关联整季记录。
        async deleteCurrentRecord() {
            const parsed = RecordKey.parse(window.location.href);
            if (!parsed) return;
            try {
                await RecordStore.delete(parsed.key);
                await StorageRouter.requireCommitted(parsed.key);
                // ep 单集已由 RecordStore.delete 从 ss 容器中精准移除，不再删除整季容器。
                alert('已删除本条（当前p）观看记录');
                location.reload();
            } catch (error) { alert(`记录未完成删除：${error.message}`); }
        },

        // 清除全部观看记录及备份标记，并重置索引。
        // options.confirmed：设置页已经走完三步确认面板，这里就不再弹原生确认（避免同一件事问两遍）。
        deleteAllRecords(options = {}) {
            if (!options.confirmed && !confirm('⚠ 高风险：确认删除全部观看历史？该操作不可恢复！\n建议先完成一次“已确认保存”的备份（设置页 → 数据导入导出）。')) return false;
            GM_listValues().filter(k => RecordKey.isRecordKey(k)).forEach(k => RecordStore.delete(k));
            GM_setValue(EXPORTED_RECORDS_KEY, {});
            HistoryViewIndex.reset();
            RecordStore.clearIndex();
            alert('全部记录清除完成');
            location.reload();
            return true;
        },
        // 把所有记录的观看次数重置为 1。
        // 适用场景：旧版本误判导致次数虚高、或只想保留"看过/没看过"信息时一键纠正。
        // 只改 watchCount，快照、标题、作者、进度等信息全部保留。
        resetAllWatchCounts(options = {}) {
            const keys = GM_listValues().filter(k => RecordKey.isRecordKey(k));
            if (!keys.length) {
                alert('当前没有任何观看记录。');
                return { count: 0 };
            }
            if (!options.confirmed && !confirm(`⚠ 高风险：将把 ${keys.length} 条记录的观看次数全部重置为 1（快照、标题、作者等信息保留）。\n确认继续？`)) return { count: 0, cancelled: true };
            keys.forEach(key => {
                const rec = RecordNormalizer.normalize(GM_getValue(key));
                if (!rec) return;
                if (rec.type === 'collection') {
                    // 容器：重置每个分集的观看次数。
                    let changed = false;
                    rec.parts.forEach(part => {
                        if (Number(part.watchCount) !== 1) { part.watchCount = 1; changed = true; }
                    });
                    if (rec.legacyAggregate && Number(rec.legacyAggregate.watchCount) !== 1) { rec.legacyAggregate.watchCount = 1; changed = true; }
                    if (changed) RecordStore.set(key, rec);
                    return;
                }
                rec.watchCount = 1;
                RecordStore.set(key, rec);
            });
            // 次数变了，排序索引需要重建（索引按 watchCount 排序）
            HistoryViewIndex.reset();
            RecordStore.clearIndex();
            HistoryViewIndex.ensure();
            alert(`重置完成，共处理 ${keys.length} 条记录，观看次数已全部变为 1。`);
            return { count: keys.length };
        },

        // 5.4.9：只根据本地已有的 ep 记录修复旧 ss 容器，不依赖当前页面或 DOM。
        // 旧数据 bv=ssNNNNN、p=N 时，从其他本地记录中寻找同系列、同 p 的明确 ep 身份。
        // 只有唯一候选才改写；p=1 的疑似整季聚合行、候选冲突、没有映射的行全部保留。
        // ── 迁移与修复：番剧身份、容器结构 ──
        async repairBangumiIdentityFromLocalData() {
            const keys = GM_listValues().filter(key => RecordKey.isRecordKey(key));
            const records = new Map();
            for (const key of keys) {
                const rec = RecordNormalizer.normalize(GM_getValue(key, null));
                if (rec) records.set(key, rec);
            }

            const seriesTokens = rec => {
                if (!rec || typeof rec !== 'object') return [];
                const ck = String(rec.collectionKey || '').trim().toLocaleLowerCase();
                if (ck) return [`ck:${ck}`];
                const title = String(rec.title || rec.collectionTitle || '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
                const media = String(rec.mediaType || '').trim().toLocaleLowerCase();
                return title ? [`title:${title}|${media}`] : [];
            };
            const epPattern = /^ep\d+$/i;
            const mapKey = (token, p) => `${token}|p:${Number(p)}`;
            const candidates = new Map();
            const addCandidate = (token, p, ep) => {
                if (!token || !(Number(p) > 0) || !epPattern.test(String(ep || ''))) return;
                const k = mapKey(token, p);
                if (!candidates.has(k)) candidates.set(k, new Set());
                candidates.get(k).add(String(ep).toLowerCase());
            };

            // 建映射时只信任已经存在的 ep ID，不根据相邻集数或 ep 数字推算。
            for (const [key, rec] of records) {
                const keyEp = epPattern.test(key) ? key.toLowerCase() : '';
                const tokens = seriesTokens(rec);
                if (!tokens.length) continue;
                if (rec.type === 'collection' && Array.isArray(rec.parts)) {
                    for (const part of rec.parts) {
                        const pnum = Number(part.p || part.partNumber || part.collectionOrder) || 0;
                        const ep = epPattern.test(String(part.bv || '')) ? String(part.bv).toLowerCase()
                            : (epPattern.test(String(part.epKey || '')) ? String(part.epKey).toLowerCase()
                            : (keyEp && rec.parts.length === 1 ? keyEp : ''));
                        if (!ep) continue;
                        for (const token of tokens) addCandidate(token, pnum, ep);
                    }
                } else if (keyEp) {
                    const pnum = Number(rec.partNumber || rec.collectionOrder || rec.p) || 0;
                    for (const token of tokens) addCandidate(token, pnum, keyEp);
                }
            }

            const mergeSnapshots = (a, b) => {
                const bySignature = new Map();
                for (const snap of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
                    if (!snap || typeof snap !== 'object') continue;
                    const sig = `${Number(snap.ts) || 0}|${snap.pos == null ? '' : Number(snap.pos)}|${String(snap.progress || '')}|${snap.completed === true ? 1 : 0}`;
                    const previous = bySignature.get(sig);
                    if (!previous || String(snap.watchTimeStr || '').length > String(previous.watchTimeStr || '').length) bySignature.set(sig, snap);
                }
                return RecordNormalizer.keepSnapshotsWithinLimit([...bySignature.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0)));
            };

            const changes = [];
            // 旧版 BV?p=N 可能仍独立存在。先将其完整合并进 BV 容器，确认备份成功后才删除旧键。
            const legacyPartKeysToDelete = new Set();
            let restoredLegacyParts = 0;
            let repaired = 0, merged = 0, ambiguous = 0, unmapped = 0, aggregateSkipped = 0;
            for (const [seasonKey, rec] of records) {
                if (!RecordKey.isSeasonKey(seasonKey) || rec.type !== 'collection' || !Array.isArray(rec.parts)) continue;
                const tokens = seriesTokens(rec);
                if (!tokens.length) continue;
                let changed = false;
                for (let i = 0; i < rec.parts.length; i++) {
                    const part = rec.parts[i];
                    const pnum = Number(part.p) || 0;
                    const oldBv = String(part.bv || '').trim().toLowerCase();
                    const oldEp = String(part.epKey || '').trim().toLowerCase();
                    if (epPattern.test(oldBv) || epPattern.test(oldEp)) {
                        const canonicalEp = epPattern.test(oldBv) ? oldBv : oldEp;
                        if (part.bv !== canonicalEp || part.epKey !== canonicalEp) { part.bv = canonicalEp; part.epKey = canonicalEp; changed = true; }
                        continue;
                    }
                    // 只处理明显把整季 ID 写进分集 bv 的旧记录，避免碰普通分集/其他类型数据。
                    if (oldBv && !/^ss\d+$/i.test(oldBv)) continue;
                    if (!pnum) { unmapped++; continue; }
                    if (pnum === 1 && !String(part.title || part.partTitle || '').trim()
                        && !(Number(part.partTotal) > 0) && !(Number(part.collectionOrder) > 0)
                        && oldBv === seasonKey.toLowerCase()) {
                        aggregateSkipped++;
                        continue;
                    }
                    const found = new Set();
                    for (const token of tokens) {
                        const set = candidates.get(mapKey(token, pnum));
                        if (set) for (const ep of set) found.add(ep);
                    }
                    if (found.size !== 1) {
                        if (found.size > 1) ambiguous++; else unmapped++;
                        continue;
                    }
                    const ep = [...found][0];
                    const duplicateIndex = rec.parts.findIndex((other, idx) => idx !== i &&
                        (String(other.epKey || '').toLowerCase() === ep || String(other.bv || '').toLowerCase() === ep));
                    if (duplicateIndex >= 0) {
                        const target = rec.parts[duplicateIndex];
                        target.snapshots = mergeSnapshots(target.snapshots, part.snapshots);
                        target.watchCount = Math.max(Number(target.watchCount) || 0, Number(part.watchCount) || 0, target.snapshots.length);
                        if (Number(part.lastTs || 0) > Number(target.lastTs || 0)) {
                            target.lastTs = Number(part.lastTs) || 0;
                            target.lastProgress = part.lastProgress || target.lastProgress || '0%';
                        }
                        target.title = target.title || part.title || part.partTitle || '';
                        target.partTotal = Math.max(Number(target.partTotal) || 0, Number(part.partTotal) || 0);
                        target.hasReachedWatchThreshold = target.hasReachedWatchThreshold === true || part.hasReachedWatchThreshold === true;
                        target.officialHistorySeen = target.officialHistorySeen === true || part.officialHistorySeen === true;
                        rec.parts.splice(i, 1);
                        i--;
                        merged++;
                    } else {
                        part.bv = ep;
                        part.epKey = ep;
                        repaired++;
                    }
                    changed = true;
                }
                if (changed) changes.push([seasonKey, rec]);
            }

            // 把仍然存在的旧扁平 BV?p=N 记录重新整合进同 BV 容器。
            // 这是“其他集不显示”的关键兼容：不能只修当前容器已有的 part，必须把残留旧键也并回来。
            const legacyGroups = new Map();
            for (const key of keys) {
                if (!RecordKey.isPartKey(key)) continue;
                const m = key.match(/^(BV[a-zA-Z0-9]+)\?p=(\d+)$/i);
                if (!m) continue;
                const base = m[1];
                if (!legacyGroups.has(base)) legacyGroups.set(base, []);
                legacyGroups.get(base).push({ key, p: Number(m[2]) });
            }
            for (const [baseKey, legacyParts] of legacyGroups) {
                const rawBase = records.get(baseKey) || RecordNormalizer.normalize(GM_getValue(baseKey, null));
                let container = rawBase && rawBase.type === 'collection'
                    ? rawBase
                    : { type: 'collection', key: baseKey, title: rawBase?.title || '', authorName: rawBase?.authorName || '', mediaType: rawBase?.mediaType || '视频', collectionKey: rawBase?.collectionKey || '', smallCollections: [], parts: [], schemaVersion: 4, updatedAt: 0 };
                let changed = !(rawBase && rawBase.type === 'collection');
                // 若 BV 主键原本是单视频扁平记录，保留为第 1 P，而不是被容器化时覆盖。
                if (rawBase && rawBase.type !== 'collection' && !container.parts.some(part => Number(part.p) === 1)) {
                    container.parts.push({
                        p: 1, bv: baseKey, title: rawBase.partTitle || (rawBase.title && rawBase.title !== container.title ? rawBase.title : ''),
                        partTotal: Number(rawBase.partTotal) || 0, smallCollectionTitle: rawBase.smallCollectionTitle || '', collectionOrder: Number(rawBase.collectionOrder) || 0,
                        lastTs: Number(rawBase.lastTs) || 0, lastProgress: rawBase.lastProgress || '0%', watchCount: Number(rawBase.watchCount) || 0,
                        snapshots: Array.isArray(rawBase.snapshots) ? rawBase.snapshots : [], hasReachedWatchThreshold: rawBase.hasReachedWatchThreshold === true,
                        officialHistorySeen: rawBase.officialHistorySeen === true, emptyRecord: rawBase.emptyRecord === true
                    });
                    changed = true;
                }
                for (const legacy of legacyParts.sort((a, b) => a.p - b.p)) {
                    const flat = records.get(legacy.key) || RecordNormalizer.normalize(GM_getValue(legacy.key, null));
                    if (!flat || flat.type === 'collection') continue;
                    const incoming = {
                        p: legacy.p, bv: legacy.key,
                        title: flat.partTitle || (flat.title && flat.title !== container.title ? flat.title : ''),
                        partTotal: Number(flat.partTotal) || 0, smallCollectionTitle: flat.smallCollectionTitle || '', collectionOrder: Number(flat.collectionOrder) || 0,
                        lastTs: Number(flat.lastTs) || 0, lastProgress: flat.lastProgress || '0%', watchCount: Number(flat.watchCount) || 0,
                        snapshots: Array.isArray(flat.snapshots) ? flat.snapshots : [], hasReachedWatchThreshold: flat.hasReachedWatchThreshold === true,
                        officialHistorySeen: flat.officialHistorySeen === true, emptyRecord: flat.emptyRecord === true
                    };
                    const target = container.parts.find(part => Number(part.p) === legacy.p);
                    if (target) {
                        const oldSignature = JSON.stringify([target.bv, target.lastTs, target.watchCount, (target.snapshots || []).length]);
                        target.bv = legacy.key;
                        target.snapshots = mergeSnapshots(target.snapshots, incoming.snapshots);
                        target.watchCount = Math.max(Number(target.watchCount) || 0, Number(incoming.watchCount) || 0, target.snapshots.length);
                        if (!target.title && incoming.title) target.title = incoming.title;
                        target.partTotal = Math.max(Number(target.partTotal) || 0, incoming.partTotal);
                        target.smallCollectionTitle = target.smallCollectionTitle || incoming.smallCollectionTitle;
                        target.collectionOrder = Number(target.collectionOrder) || incoming.collectionOrder || 0;
                        if (Number(incoming.lastTs) > Number(target.lastTs)) { target.lastTs = incoming.lastTs; target.lastProgress = incoming.lastProgress; }
                        target.hasReachedWatchThreshold = target.hasReachedWatchThreshold === true || incoming.hasReachedWatchThreshold;
                        target.officialHistorySeen = target.officialHistorySeen === true || incoming.officialHistorySeen;
                        const newSignature = JSON.stringify([target.bv, target.lastTs, target.watchCount, (target.snapshots || []).length]);
                        if (oldSignature !== newSignature) changed = true;
                    } else {
                        container.parts.push(incoming);
                        changed = true;
                    }
                    legacyPartKeysToDelete.add(legacy.key);
                    restoredLegacyParts++;
                }
                if (changed) {
                    container.parts.sort((a, b) => (Number(a.p) || 0) - (Number(b.p) || 0));
                    records.set(baseKey, RecordNormalizer.normalize(container) || container);
                    const idx = changes.findIndex(([key]) => key === baseKey);
                    if (idx >= 0) changes[idx] = [baseKey, records.get(baseKey)];
                    else changes.push([baseKey, records.get(baseKey)]);
                }
            }

            // 普通 BV 多P 合集也直接修正 bv：bv 保存完整的 BV 或 BV?p=N，不增加额外字段。
            let collectionKeysFixed = 0;
            for (const [containerKey, rec] of records) {
                if (RecordKey.isSeasonKey(containerKey) || !/^BV[a-zA-Z0-9]+$/i.test(containerKey)
                    || rec.type !== 'collection' || !Array.isArray(rec.parts)) continue;
                let changed = false;
                for (const part of rec.parts) {
                    const pnum = Math.max(1, Number(part.p) || 1);
                    const rawBv = String(part.bv || containerKey).trim();
                    const baseBv = rawBv.match(/^(BV[a-zA-Z0-9]+)/i)?.[1] || containerKey;
                    const canonicalBv = `${baseBv}${baseBv.toUpperCase() === containerKey.toUpperCase() && pnum > 1 ? `?p=${pnum}` : ''}`;
                    if (part.bv !== canonicalBv) {
                        part.bv = canonicalBv;
                        changed = true;
                        collectionKeysFixed++;
                    }
                }
                if (changed) {
                    const existingChange = changes.findIndex(([k]) => k === containerKey);
                    if (existingChange >= 0) changes[existingChange] = [containerKey, rec];
                    else changes.push([containerKey, rec]);
                }
            }

            if (!changes.length && !legacyPartKeysToDelete.size) {
                alert(`本地数据扫描完成，没有需要修改的记录。\n番剧无映射：${unmapped} 条\n番剧映射冲突：${ambiguous} 条\n疑似整季聚合记录保留：${aggregateSkipped} 条\n普通合集完整分集键修正：${collectionKeysFixed} 条`);
                return;
            }
            if (!confirm(`⚠ 高风险：将直接整合油猴本地存储，不需要打开播放页。\n\n待写入容器：${changes.length} 个\n从旧 BV?p=N 键恢复/合并分集：${restoredLegacyParts} 条\n修正番剧旧分集身份：${repaired} 条\n合并重复分集：${merged} 条\n修正普通合集完整分集键：${collectionKeysFixed} 条\n番剧无映射保留：${unmapped} 条\n番剧映射冲突保留：${ambiguous} 条\n疑似整季聚合保留：${aggregateSkipped} 条\n\n将先备份受影响容器和旧分P记录；写入成功后才删除已合并的旧分P键。是否继续？`)) return;

            const backupKey = `bvh_bangumi_identity_backup_${Date.now()}`;
            const backup = { createdAt: Date.now(), records: {} };
            for (const [key] of changes) {
                const raw = GM_getValue(key, null);
                if (raw !== null) backup.records[key] = raw;
            }
            for (const key of legacyPartKeysToDelete) {
                const raw = GM_getValue(key, null);
                if (raw !== null) backup.records[key] = raw;
            }
            try { GM_setValue(backupKey, backup); }
            catch (error) {
                alert(`无法保存修复前备份，已取消修改。\n${String(error && error.message || error)}`);
                return;
            }
            try {
                for (const [key, rec] of changes) await RecordStore.setCommitted(key, RecordNormalizer.normalize(rec) || rec);
                // 所有目标持久化核验完成后才开始删源。
                for (const key of legacyPartKeysToDelete) {
                    const m = key.match(/^(BV[a-zA-Z0-9]+)\?p=(\d+)$/i);
                    if (m && changes.some(([changedKey]) => changedKey.toUpperCase() === m[1].toUpperCase())) {
                        await RecordStore.deleteRawCommitted(key, JSON.stringify(backup.records[key]));
                    }
                }
            } catch (error) {
                alert(`整合未完成，未删除的源记录已保留：${error.message}`);
                return;
            }
            HistoryViewIndex.reset();
            RecordStore.clearIndex();
            HistoryViewIndex.ensure();
            refreshOpenHistoryLists(true);
            alert(`本地分集数据整合完成。\n从旧 BV?p=N 键恢复/合并：${restoredLegacyParts} 条\n修正番剧分集身份：${repaired} 条\n合并重复分集：${merged} 条\n修正普通合集完整分集键：${collectionKeysFixed} 条\n写入容器：${changes.length} 个\n番剧无映射保留：${unmapped} 条\n番剧映射冲突保留：${ambiguous} 条\n疑似整季聚合保留：${aggregateSkipped} 条\n\n修复前备份已保存在油猴内部键：${backupKey}。如果某些分集旧键已被此前版本删除且没有备份，本脚本无法凭空恢复这些观看数据。`);
        },

        // 5.3.0：把旧版本扁平记录迁移到「合集容器」结构（设置菜单"更新本地数据结构"触发）。
        //   - 同BV多P（BV?p=N）归并成容器 BV（parts[] 按 p 排序）；
        //   - 纯单视频 BV（无分P）保持单独一条；番剧 ep/ss、直播 live 保持；
        //   - 跨BV合集（旧数据无 collectionKey）先按单视频保留，播放页扫描后并入；
        //   - 分集标题：从记录 partTitle 取，取不到留空，等播放页选集列表回填；
        //   - 删除旧键前逐条确认；开始前必须已有一份“已确认保存”的备份，不做隐式导出。
        async migrateToContainerStructure(options = {}) {
            const allKeys = GM_listValues().filter(k => RecordKey.isRecordKey(k));
            if (!allKeys.length) { alert('当前没有任何记录。'); return; }

            // options.confirmed：设置页三步面板已经解释过这次迁移，这里跳过第一道确认。
            // 扫描完成后“列出待删旧键”的那次确认仍然保留——那一步给的是真实键名，属于执行前最后一次核对。
            if (!options.confirmed && !confirm(
                '⚠ 高风险：即将把本地历史迁移到「合集容器」结构：\n' +
                '- 同BV多P（BV?p=N）归并成合集容器，分集进 parts[]\n' +
                '- 删除旧的分P键（删除前会逐条确认）\n' +
                '- 开始前必须已有一份“已确认保存”的备份\n\n继续？'
            )) return;
            if (!this.hasConfirmedBackup()) {
                alert(reportError('E2004', '迁移会删除旧的分P键，需要先完成一次已确认保存的备份；请到设置页“数据导入导出”导出并点击“确认已保存”后再执行迁移', { where: 'migrateToContainerStructure' }));
                return;
            }

            const mergeSnapshots = (listA, listB) => {
                const snapMap = new Map();
                for (const s of [...(listA || []), ...(listB || [])]) {
                    if (!s || typeof s !== 'object') continue;
                    const sig = `${Number(s.ts) || 0}|${s.pos == null ? '' : Number(s.pos)}|${String(s.progress || '')}|${s.completed === true ? 1 : 0}`;
                    const old = snapMap.get(sig);
                    if (!old || String(s.watchTimeStr || '').length > String(old.watchTimeStr || '').length) snapMap.set(sig, s);
                }
                return RecordNormalizer.keepSnapshotsWithinLimit([...snapMap.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0)));
            };

            // 1) 扫描归组：bv -> {parts:[{p,key}], plain:null}。
            // 只清理“确实没有观看事实、也没有可用于合集匹配的元数据”的空记录；
            // 有标题/作者/合集信息的空记录仍保留，避免破坏后续合集识别与标题回填。
            const hasUsefulEmptyMetadata = rec => !!(rec && (
                String(rec.title || '').trim() || String(rec.partTitle || '').trim() ||
                String(rec.collectionTitle || '').trim() || String(rec.smallCollectionTitle || '').trim() ||
                String(rec.collectionKey || '').trim() || String(rec.authorName || '').trim() ||
                String(rec.author || '').trim() || Number(rec.collectionOrder) > 0 ||
                Number(rec.partTotal) > 1 || Number(rec.seasonId) > 0
            ));
            const isUselessEmptyFlatRecord = rec => !!(
                rec && rec.type !== 'collection' && rec.emptyRecord === true &&
                !hasUsefulEmptyMetadata(rec)
            );
            const groups = new Map();
            const uselessEmptyKeys = new Set();
            for (const key of allKeys) {
                const raw = GM_getValue(key, null);
                const rec = RecordNormalizer.normalize(raw);
                if (rec && rec.type !== 'collection' && isUselessEmptyFlatRecord(rec)) {
                    uselessEmptyKeys.add(key);
                    continue;
                }
                if (RecordKey.isPartKey(key)) {
                    const m = key.match(/^(BV[a-zA-Z0-9]+)\?p=(\d+)$/i);
                    const g = groups.get(m[1]) || { parts: [], plain: null };
                    g.parts.push({ p: Number(m[2]), key });
                    groups.set(m[1], g);
                } else if (RecordKey.isPlainBvKey(key)) {
                    const g = groups.get(key) || { parts: [], plain: null };
                    g.plain = key;
                    groups.set(key, g);
                }
                // 其余（ep/ss/live/已有容器/标题容器）保持原键；空容器分集会在下面安全裁剪。
            }

            // 2) 构造容器与待删键。
            const toWrite = [];
            const toDelete = [...uselessEmptyKeys];
            let collectionCount = 0;
            for (const [bv, g] of groups) {
                const existing = RecordNormalizer.normalize(GM_getValue(bv, null));
                const hasContainer = !!(existing && existing.type === 'collection');
                if (hasContainer) {
                    const beforeCount = existing.parts.length;
                    existing.parts = existing.parts.filter(part => !(part.emptyRecord === true &&
                        !String(part.title || '').trim() && !String(part.smallCollectionTitle || '').trim() &&
                        !(Number(part.collectionOrder) > 0)));
                    if (existing.parts.length !== beforeCount) {
                        // 空分集既无观看事实，也没有标题/分组元数据，属于可安全移除的冗余项。
                        existing.updatedAt = TimeTool.now();
                    }
                }
                if (!g.parts.length) {
                    if (hasContainer) toWrite.push({ key: bv, value: RecordNormalizer.normalize(existing) });
                    continue; // 纯单视频：保持原键
                }
                let container = hasContainer ? existing : { type: 'collection', key: bv, title: '', authorName: '', mediaType: '视频', parts: [], schemaVersion: 4 };
                for (const part of g.parts) {
                    const rec = RecordNormalizer.normalize(GM_getValue(part.key, null));
                    if (!rec) { toDelete.push(part.key); continue; }
                    if (isUselessEmptyFlatRecord(rec)) { toDelete.push(part.key); continue; }
                    // 这里只有分集标题可用，按 video 级补空；已有标题（哪怕只是视频名）不再被改。
                    if (rec.title) applyContainerTitle(container, rec.title, 'video');
                    if (!container.authorName && rec.authorName) container.authorName = rec.authorName;
                    const newPart = {
                        p: part.p, bv,
                        title: rec.partTitle || '',
                        partTotal: rec.partTotal || 0,
                        smallCollectionTitle: rec.smallCollectionTitle || '',
                        collectionOrder: rec.collectionOrder || 0,
                        lastTs: rec.lastTs || 0,
                        lastProgress: rec.lastProgress || '0%',
                        watchCount: rec.watchCount || 0,
                        snapshots: rec.snapshots || [],
                        hasReachedWatchThreshold: rec.hasReachedWatchThreshold === true,
                        officialHistorySeen: rec.officialHistorySeen === true
                    };
                    const existingPart = container.parts.find(pp => pp.p === part.p);
                    if (existingPart) {
                        existingPart.snapshots = mergeSnapshots(existingPart.snapshots, newPart.snapshots);
                        existingPart.watchCount = Math.max(Number(existingPart.watchCount) || 0, Number(newPart.watchCount) || 0);
                        if (!existingPart.title && newPart.title) existingPart.title = newPart.title;
                        if (Number(newPart.lastTs) > Number(existingPart.lastTs) || 0) { existingPart.lastTs = newPart.lastTs; existingPart.lastProgress = newPart.lastProgress; }
                        existingPart.hasReachedWatchThreshold = existingPart.hasReachedWatchThreshold || newPart.hasReachedWatchThreshold;
                    } else {
                        container.parts.push(newPart);
                    }
                    toDelete.push(part.key);
                }
                if (g.plain) {
                    const rec = RecordNormalizer.normalize(GM_getValue(g.plain, null));
                    if (rec && isUselessEmptyFlatRecord(rec)) {
                        toDelete.push(g.plain);
                    } else if (rec && !container.parts.some(pp => pp.p === 1)) {
                        container.parts.push({
                            p: 1, bv, title: rec.partTitle || (rec.title && rec.title !== container.title ? rec.title : ''),
                            partTotal: rec.partTotal || 0, smallCollectionTitle: rec.smallCollectionTitle || '', collectionOrder: 0,
                            lastTs: rec.lastTs || 0, lastProgress: rec.lastProgress || '0%', watchCount: rec.watchCount || 0,
                            snapshots: rec.snapshots || [], hasReachedWatchThreshold: rec.hasReachedWatchThreshold === true, officialHistorySeen: rec.officialHistorySeen === true
                        });
                    }
                    toDelete.push(g.plain);
                }
                container.parts.sort((a, b) => a.p - b.p);
                if (container.parts.length || hasContainer) { toWrite.push({ key: bv, value: RecordNormalizer.normalize(container) }); if (container.parts.length) collectionCount++; }
            }

            // 去重待删键，避免“空记录清理”和“旧键迁移”重复计数。
            const targetKeys = new Set(toWrite.filter(({ value }) => value?.type === 'collection').map(({ key }) => key));
            const uniqueToDelete = [...new Set(toDelete)].filter(key => !targetKeys.has(key));
            const originalSources = new Map(uniqueToDelete.map(key => [key, JSON.stringify(GM_getValue(key, null))]));

            // 3) 删除旧键前确认。
            if (uniqueToDelete.length) {
                const sample = uniqueToDelete.slice(0, 20).map(k => `- ${k}`).join('\n');
                if (!confirm(
                    `⚠ 高风险：本次整理将删除 ${uniqueToDelete.length} 条旧扁平键或无效空记录（有观看事实或有用标题/合集元数据的记录会保留）：\n${sample}` +
                    (uniqueToDelete.length > 20 ? `\n… 还有 ${uniqueToDelete.length - 20} 条` : '') +
                    `\n\n点击"确定"删除并完成迁移；点击"取消"中止（不删任何键、不做改动）。`
                )) { alert('已中止迁移，未做任何删除。'); return; }
            }

            // 4) 写入容器、删除旧键（旧扁平键用 deleteRaw 直接删，避免容器感知误删刚并入的 part）、重建索引。
            let deletedCount = 0;
            try {
                for (const { key, value } of toWrite) {
                    if (value && value.type === 'collection') await RecordStore.setCommitted(key, value);
                }
                for (const key of uniqueToDelete) {
                    if (await RecordStore.deleteRawCommitted(key, originalSources.get(key))) deletedCount++;
                }
            } catch (error) {
                alert(`迁移未完成，未删除的源记录已保留：${error.message}`);
                return;
            }
            HistoryViewIndex.reset();
            RecordStore.clearIndex();
            HistoryViewIndex.ensure();
            alert(`整理完成：处理 ${toWrite.length} 个键（含 ${collectionCount} 个合集容器），删除旧扁平键/无效空记录 ${deletedCount} 条。带观看事实或可用于合集匹配的标题、作者、分组元数据均予以保留；分集标题留空的会在播放页扫描合集时回填。`);
        },

        // 检查油猴存储是否接近容量上限，超过警戒线时提示用户。
        // ── 容量提醒 ──
        checkStorageWarn() {
            const used = ByteTool.calcStorageSize();
            if (used > CONFIG.STORAGE_WARN_THRESHOLD) {
                alert(`⚠️ 存储即将满！已用 ${ByteTool.format(used)}，上限 ${ByteTool.format(CONFIG.STORAGE_MAX_BYTE)}，建议导出备份+清理过期记录`);
                return true;
            }
            return false;
        }
    };

    // 给一条记录或快照补上备份、过期状态。
    // 只在【真正要渲染出来的那几条】上调用：不再为全部记录预先复制一份带状态的中间数组，
    // 也不再在每次搜索输入时把整份历史重新整理一遍。
    // 【模块 M16 · 渲染层：为列表条目补充展示状态】
    // 根据原始条目、已导出标记和当前时间计算界面所需的附加状态，例如是否已导出或是否过期。
    // 该步骤只服务于展示，不应改变原始记录内容。
    function decorateEntry(entry, exportedMap, nowTs) {
        const key = entry.key != null ? entry.key : entry.bvKey;
        const rawTs = Number(entry.lastTs);
        const validTs = Number.isFinite(rawTs) && rawTs > 0;
        const isExported = Object.prototype.hasOwnProperty.call(exportedMap, key);
        const isExp = isExported && validTs && (nowTs - rawTs) > CONFIG.EXPIRE_MS;
        const isUnknownTime = !validTs;
        return {
            ...entry,
            isExp,
            isUnknownTime,
            isExported,
            canClean: isExported && (isExp || isUnknownTime)
        };
    }

    // ── 高级搜索解析器：把搜索框输入拆成"普通关键词"和"结构化条件" ──
    //
    // 用法（多个条件用空格隔开，全部满足才命中）：
    //   普通词           BV号 / 标题 / 作者 / 标签 / 分集 任意字段包含即命中
    //   次数>=3          观看次数比较：支持 次数>5  观看<=2  count:>=10
    //   进度>50          最后进度比较（百分比数值）：支持 进度=100  progress:<80
    //   2024-05-01       时间匹配：年 / 年月 / 年月日，命中任一快照时间
    //   快照:45%         只在快照内容（时间+进度+位置+完播状态）里检索
    //
    // 示例：
    //   "次数>=3 进度>50"        → 看过至少 3 次、且进度超过 50% 的
    //   "2024-05 老番茄"         → 2024 年 5 月看过、标题/作者含"老番茄"
    //   "快照:100%"              → 任何带"已看完"快照的记录
    // 【模块 M17 · 查询层：历史记录搜索语法与条件匹配】
    // 解析用户输入中的普通关键词和结构化条件，再分别匹配观看次数、进度、时间及快照内容。
    // 普通关键词用于标题、作者、合集等可搜索文本；条件查询用于精确筛选记录。
    // 多个条件如何组合由各匹配函数明确规定，避免把搜索语法的含义散落在渲染代码中。
    const SearchQuery = {
        // 将搜索框内容拆成普通关键词和结构化条件。
        parse(raw) {
            const text = String(raw || '').trim();
            const keywords = [];
            const conditions = [];
            if (!text) return { keywords, conditions };
            text.split(/\s+/).forEach(token => {
                const cond = this._parseCondition(token);
                if (cond) conditions.push(cond);
                else keywords.push(token.toLowerCase());
            });
            return { keywords, conditions };
        },

        // 把一个 token 解析成结构化条件；识别不了就当普通关键词
        _parseCondition(token) {
            let m;
            // 单条观看次数与分组总观看次数分开：次数>=3；总观看>=20 / 总次数>5 / totalcount:>=10
            if ((m = token.match(/^(?:总观看(?:次数)?|总次数|合计观看|合集观看|totalcount|groupcount|totalwatch)\s*[:：]?\s*(>=|<=|>|<|!=|=)\s*(\d+)次?$/i))) {
                return { type: 'totalcount', op: m[1], value: Number(m[2]) };
            }
            if ((m = token.match(/^(?:次数|观看(?:次数)?|单条观看|count|watchcount)\s*[:：]?\s*(>=|<=|>|<|!=|=)\s*(\d+)次?$/i))) {
                return { type: 'count', op: m[1], value: Number(m[2]) };
            }
            // 进度：进度>50 / progress:=100 / 进度<=80（百分号可写可不写）
            if ((m = token.match(/^(?:进度|progress)\s*[:：]?\s*(>=|<=|>|<|!=|=)\s*(\d+(?:\.\d+)?)%?$/i))) {
                return { type: 'progress', op: m[1], value: Number(m[2]) };
            }
            // 时间：支持年份、年月、完整日期、月日；允许用“时间:”或“time:”显式标记。
            // 年月格式单独处理，避免 2024-05 被错误地当成“月-日”解析。
            if ((m = token.match(/^(?:(?:时间|time)\s*[:：])?(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{4}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}|\d{4})$/))) {
                return { type: 'time', needle: m[1].replace(/\//g, '-') };
            }
            // 快照内容：快照:45% / snap:2024-05
            if ((m = token.match(/^(?:快照|snap)\s*[:：](.+)$/i))) {
                return { type: 'snapshot', needle: m[1].toLowerCase() };
            }
            return null;
        },

        // 按指定比较符比较两个数值，供次数和进度条件共用。
        compare(op, left, right) {
            switch (op) {
                case '>': return left > right;
                case '<': return left < right;
                case '>=': return left >= right;
                case '<=': return left <= right;
                case '!=': return left !== right;
                case '=':
                default: return left === right;
            }
        },

        // 各条件判定：conditions 里没有该类型 = 不限制（恒 true）；全部满足才命中
        matchCount(q, count) {
            return q.conditions.every(c => c.type !== 'count' || this.compare(c.op, Number(count) || 0, c.value));
        },
        // 提取进度数值，并判断其是否满足所有进度条件。
        matchProgress(q, progress) {
            return q.conditions.every(c => {
                if (c.type !== 'progress') return true;
                const m = String(progress || '').match(/-?\d+(?:\.\d+)?/);
                return this.compare(c.op, m ? Number(m[0]) : 0, c.value);
            });
        },
        // 判断记录中任一观看时间是否命中日期条件；历史记录不能只看最后一次观看时间。
        matchTime(q, watchTimeStr, ts) {
            const timeConds = q.conditions.filter(c => c.type === 'time');
            if (!timeConds.length) return true;
            const values = Array.isArray(watchTimeStr) ? watchTimeStr : [watchTimeStr || TimeTool.formatTimestamp(ts)];
            // 多个时间条件及同一记录的多个快照都按"或"处理。
            return timeConds.some(c => values.some(value => String(value || '').includes(c.needle)));
        },
        // 把快照时间、进度和播放位置合并检索，检查快照条件是否全部命中。
        matchSnapshot(q, snapshots) {
            const snapConds = q.conditions.filter(c => c.type === 'snapshot');
            if (!snapConds.length) return true;
            const snapText = (snapshots || [])
            .map(s => `${s.watchTimeStr || ''} ${s.progress || ''} ${s.pos ?? ''} ${s.completed ? '已看完 完播' : ''}`)
            .join(' ')
            .toLowerCase();
            return snapConds.every(c => snapText.includes(c.needle));
        },
        // 要求每个普通关键词都能在可搜索文本中找到。
        matchKeywords(q, haystack) {
            return q.keywords.every(k => haystack.includes(k));
        }
    };

    // 【模块 M18 · 渲染层：历史列表查询与渲染】
    // 负责把索引/原始记录转成历史列表 UI，包括搜索过滤、合集分组、分集显示、快照条目、
    // 状态标记、右键菜单和存储信息展示。播放悬浮窗与历史记录页面可复用同一套记录展示逻辑，
    // 通过 variant/options 区分具体场景，而不是各自维护一套互不一致的匹配规则。
    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[ch]);
    }

    // 悬停详情浮层（5.16.1）。全脚本共用一个节点：列表可能有几百条，每条各带一份浮层
    // DOM 既浪费内存也没必要，跟着鼠标所指的那条临时挂一个就行。
    // 500ms 是"确实想停下来看"的门槛——滑过列表不会触发，浮层不会一路闪。
    let itemDetailTimer = null;
    let itemDetailHideTimer = null;
    let itemDetailNode = null;
    let itemDetailLi = null;
    // 列表任意一层容器滚动都会让浮层跟条目脱开，收到滚动就直接收起（scroll 不冒泡，走捕获）。
    function hideItemDetailOnShift() {
        HistoryListRenderer._hideItemDetail();
    }

    const HistoryListRenderer = {
        _states: new WeakMap(),
        _storageUpdateScheduled: false,
        _expandedGroups: new Set(),
        _groupSortMode: 'watch', // 'watch' = 按观看时间；'collection' = 按合集原始顺序


        // 存储统计会遍历并序列化全部 GM 数据，不能放在最近快照首屏的同步路径上。
        // 延后到首屏绘制之后更新，并用较长缓存窗口避免每次输入搜索都重复扫描。
        _scheduleStorageLabelUpdate() {
            const label = document.getElementById('bvh-hp-storage');
            if (!label || this._storageUpdateScheduled) return;
            this._storageUpdateScheduled = true;
            setTimeout(() => {
                this._storageUpdateScheduled = false;
                if (!label.isConnected) return;
                const info = ByteTool.getStorageInfo();
                label.textContent = `存储：已用 ${info.usedStr} / 剩余 ${info.freeStr}（上限 ${ByteTool.format(CONFIG.STORAGE_MAX_BYTE)}） / 总条数 ${info.recordCount}`;
            }, 300);
        },
        // 开发者模式专用：把整条记录摊成 JSON，改完整条覆盖。只有 DevMode 打开时才会被右键菜单调用。
        // 读写都走现有通道：热层用 RecordStore/StorageRouter，冷库用多库合并读 + updateMergedRecord 覆盖。
        async _openDevEditDialog(containerKey, coldDatabaseIds = []) {
            const key = String(containerKey || '');
            if (!key) return;
            const dbIds = [...new Set((Array.isArray(coldDatabaseIds) ? coldDatabaseIds : [coldDatabaseIds]).filter(Boolean))];
            let data = null;
            let sourceLabel = '热层';
            try {
                if (dbIds.length) {
                    sourceLabel = `冷库 · ${dbIds.length} 个库合并读取`;
                    for (const id of dbIds) {
                        const row = await ColdArchiveStore.getRecord(id, key);
                        if (row?.data) data = data ? StorageRouter._mergeRecords(key, data, row.data) : row.data;
                    }
                } else {
                    data = StorageRouter.getValue(key, null);
                    if (!data) {
                        const episode = RecordKey.isEpisodeKey(key) ? RecordStore.readEpisodeExact(key) : null;
                        data = episode?.container || null;
                    }
                }
            } catch (error) {
                alert(`读取本地记录失败：${error.message}`);
                return;
            }
            if (!data) {
                alert('这条记录已不存在。');
                refreshOpenHistoryLists();
                return;
            }
            const original = RecordNormalizer.normalize(data) || data;
            const overlay = document.createElement('div');
            overlay.id = 'bvh-dev-edit-dialog';
            overlay.className = 'bvh-record-dialog-overlay';
            overlay.innerHTML = `
                <section class="bvh-record-dialog bvh-dev-edit-dialog" role="dialog" aria-modal="true" aria-labelledby="bvh-dev-edit-title">
                    <div class="bvh-record-dialog-title" id="bvh-dev-edit-title">☠ 开发者 · 写回原始数据</div>
                    <div class="bvh-record-dialog-desc">${this._escapeHtml(key)}（${this._escapeHtml(sourceLabel)}）。保存会<b>整条覆盖</b>这份记录：不合并、不校验业务含义，仅检查能不能解析成 JSON 与结构类型是否被改掉。</div>
                    <div class="bvh-dev-edit-note">⚠ 写回前会自动留一份原值（最近 10 份）；改坏了到 设置 → 开发者模式 → 撤销最近一次写回 还原。</div>
                    <textarea class="bvh-dev-edit-json" spellcheck="false"></textarea>
                    <div class="bvh-dev-edit-hint" aria-live="polite"></div>
                    <div class="bvh-record-dialog-actions">
                        <button type="button" class="bvh-record-dialog-btn" data-action="reset">恢复原值</button>
                        <button type="button" class="bvh-record-dialog-btn" data-action="cancel">取消</button>
                        <button type="button" class="bvh-record-dialog-btn is-danger" data-action="save">☠ 保存并覆盖</button>
                    </div>
                </section>`;
            document.body.appendChild(overlay);
            const textarea = overlay.querySelector('.bvh-dev-edit-json');
            const hint = overlay.querySelector('.bvh-dev-edit-hint');
            const renderText = value => { textarea.value = JSON.stringify(value, null, 2); };
            renderText(original);
            const closeDialog = () => {
                overlay.remove();
                document.removeEventListener('keydown', onEscape, true);
            };
            const onEscape = e => { if (e.key === 'Escape') closeDialog(); };
            overlay.addEventListener('click', e => { if (e.target === overlay) closeDialog(); });
            overlay.querySelector('[data-action="cancel"]').addEventListener('click', closeDialog);
            overlay.querySelector('[data-action="reset"]').addEventListener('click', () => {
                renderText(original);
                hint.textContent = '已恢复为读取到的原值（尚未保存）。';
            });
            overlay.querySelector('[data-action="save"]').addEventListener('click', async () => {
                let parsed;
                try {
                    parsed = JSON.parse(textarea.value);
                } catch (error) {
                    hint.textContent = `JSON 解析失败：${error.message}`;
                    return;
                }
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    hint.textContent = '顶层必须是一个 JSON 对象。';
                    return;
                }
                if ((parsed.type === 'collection') !== (original.type === 'collection')) {
                    hint.textContent = '结构类型不能改：合集容器与普通记录不能互相顶替。';
                    return;
                }
                // 键就是这条记录的身份：写回时按打开窗口时的键落盘，所以强制对齐，避免改键后索引对不上。
                parsed.key = key;
                // 原值留档先落盘，写回失败也还能撤销。
                DevMode.pushBackup({ key, coldDatabaseIds: dbIds.slice(), data: JSON.parse(JSON.stringify(original)) });
                hint.textContent = '正在写回…';
                try {
                    if (dbIds.length) {
                        await ColdArchiveStore.updateMergedRecord(dbIds, key, () => parsed);
                    } else {
                        const normalized = RecordNormalizer.normalize(parsed);
                        if (!normalized) {
                            hint.textContent = '这个对象不像一条观看记录（缺少可识别字段），已中止。';
                            return;
                        }
                        await RecordStore.setCommitted(key, normalized);
                    }
                    closeDialog();
                    refreshOpenHistoryLists(true);
                } catch (error) {
                    hint.textContent = `写回失败：${error.message}`;
                    reportError('E5004', `开发者写回失败：${key}｜${error?.message || String(error)}`, { where: 'devEdit', silent: true });
                }
            });
            document.addEventListener('keydown', onEscape, true);
            requestAnimationFrame(() => textarea.focus());
        },

        // 在查询结果上右键，使用与脚本其他面板一致的粉色玻璃拟态菜单。
        _bindRecordContextMenu(li, key, collectionContext = null, coldDatabaseId = '', resumeSecond = null) {
            const coldDatabaseIds = [...new Set((Array.isArray(coldDatabaseId) ? coldDatabaseId : [coldDatabaseId]).filter(Boolean))];
            li.addEventListener('contextmenu', event => {
                if (!RecordKey.isRecordKey(key)) return;
                event.preventDefault();
                event.stopPropagation();
                document.getElementById('bvh-record-context-menu')?.remove();
                document.getElementById('bvh-record-count-dialog')?.remove();

                const menu = document.createElement('div');
                menu.id = 'bvh-record-context-menu';
                menu.className = 'bvh-record-context-menu';
                menu.style.left = `${Math.max(8, Math.min(event.clientX, window.innerWidth - 210))}px`;
                menu.style.top = `${Math.max(8, Math.min(event.clientY, window.innerHeight - 170))}px`;

                const title = document.createElement('div');
                title.className = 'bvh-record-context-title';
                title.textContent = '记录操作';
                menu.appendChild(title);

                const closeMenu = () => {
                    menu.remove();
                    document.removeEventListener('pointerdown', closeOutside, true);
                    document.removeEventListener('keydown', closeEscape, true);
                };
                const closeOutside = e => {
                    if (!menu.contains(e.target)) closeMenu();
                };
                const closeEscape = e => { if (e.key === 'Escape') closeMenu(); };
                const makeButton = (label, action, danger = false) => {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.className = `bvh-record-context-action${danger ? ' is-danger' : ''}`;
                    button.textContent = label;
                    button.addEventListener('click', () => { closeMenu(); action(); });
                    menu.appendChild(button);
                };
                // 默认点击是续播；想从头看就走这一项，免得被强制跳转。
                if (Number(resumeSecond) > 0) {
                    makeButton('从头播放', () => {
                        const url = RecordKey.buildUrl(key);
                        if (url) window.open(url, '_blank');
                    });
                }
                makeButton('调整观看次数', async () => {
                    let rec;
                    if (coldDatabaseIds.length) {
                        try {
                            let data = null;
                            for (const id of coldDatabaseIds) {
                                const row = await ColdArchiveStore.getRecord(id, collectionContext?.containerKey || key);
                                if (row?.data) data = data ? StorageRouter._mergeRecords(collectionContext?.containerKey || key, data, row.data) : row.data;
                            }
                            rec = collectionContext?.containerKey
                                ? RecordStore.findCollectionPart(data, collectionContext.partKey || key, collectionContext.partNumber)
                                : data;
                        } catch (error) {
                            alert(`读取冷库记录失败：${error.message}`);
                            return;
                        }
                    } else {
                        const collectionPart = collectionContext?.containerKey
                            ? RecordStore.readCollectionPart(collectionContext.containerKey, collectionContext.partKey || key, collectionContext.partNumber)
                            : null;
                        const episode = !collectionContext?.containerKey && RecordKey.isEpisodeKey(key) ? RecordStore.readEpisodeExact(key) : null;
                        rec = collectionContext?.containerKey ? collectionPart?.part : (episode?.flat || RecordNormalizer.normalize(GM_getValue(key)));
                    }
                    if (!rec) {
                        alert('这条观看记录已不存在。');
                        refreshOpenHistoryLists();
                        return;
                    }
                    const overlay = document.createElement('div');
                    overlay.id = 'bvh-record-count-dialog';
                    overlay.className = 'bvh-record-dialog-overlay';
                    overlay.innerHTML = `<section class="bvh-record-dialog" role="dialog" aria-modal="true" aria-labelledby="bvh-record-dialog-title"><div class="bvh-record-dialog-title" id="bvh-record-dialog-title">调整观看次数</div><div class="bvh-record-dialog-desc">修改次数会保留该视频的快照、标题、作者和进度信息。</div><label class="bvh-record-count-label" for="bvh-record-count-input">观看次数（0–10000）</label><input id="bvh-record-count-input" class="bvh-record-count-input" type="number" min="0" max="10000" step="1" value="${Math.max(0, Math.floor(Number(rec.watchCount) || 0))}"><div class="bvh-record-dialog-actions"><button type="button" class="bvh-record-dialog-btn" data-action="cancel">取消</button><button type="button" class="bvh-record-dialog-btn is-primary" data-action="save">保存</button></div></section>`;
                    document.body.appendChild(overlay);
                    recordDialogWheelLocked = true;
                    if (recordDialogWheelUnlockTimer) { clearTimeout(recordDialogWheelUnlockTimer); recordDialogWheelUnlockTimer = null; }
                    const input = overlay.querySelector('#bvh-record-count-input');
                    const closeDialog = () => {
                        overlay.remove();
                        if (recordDialogWheelUnlockTimer) clearTimeout(recordDialogWheelUnlockTimer);
                        recordDialogWheelUnlockTimer = setTimeout(() => { recordDialogWheelLocked = false; recordDialogWheelUnlockTimer = null; }, 200);
                        document.removeEventListener('keydown', dialogEscape, true);
                    };
                    const dialogEscape = e => { if (e.key === 'Escape') closeDialog(); };
                    overlay.addEventListener('click', e => { if (e.target === overlay) closeDialog(); });
                    overlay.querySelector('[data-action="cancel"]').addEventListener('click', closeDialog);
                    const save = () => {
                        const raw = input.value.trim();
                        if (!/^\d+$/.test(raw) || Number(raw) > 10000) { input.setCustomValidity('请输入 0 到 10000 之间的整数。'); input.reportValidity(); return; }
                        closeDialog();
                        if (!coldDatabaseIds.length) { StorageApi.setWatchCount(key, Number(raw), collectionContext); return; }
                        const coldKey = collectionContext?.containerKey || key;
                        ColdArchiveStore.updateMergedRecord(coldDatabaseIds, coldKey, data => {
                            const target = collectionContext?.containerKey ? RecordStore.findCollectionPart(data, collectionContext.partKey || key, collectionContext.partNumber) : data;
                            if (!target) return null;
                            target.watchCount = Number(raw);
                            return data;
                        }).then(changed => { if (!changed) alert('冷库记录已不存在，或没有完成修改。'); refreshOpenHistoryLists(true); })
                            .catch(error => alert(`冷库记录修改失败：${error.message}`));
                    };
                    overlay.querySelector('[data-action="save"]').addEventListener('click', save);
                    input.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
                    input.addEventListener('input', () => input.setCustomValidity(''));
                    document.addEventListener('keydown', dialogEscape, true);
                    requestAnimationFrame(() => { input.focus(); input.select(); });
                });
                if (DevMode.isOn()) {
                    makeButton('☠ 开发者：写回原始数据', () => {
                        this._openDevEditDialog(collectionContext?.containerKey || key, coldDatabaseIds);
                    }, true);
                }
                makeButton('删除整条记录', () => {
                    if (!coldDatabaseIds.length) return StorageApi.deleteSingleRecord(key);
                    if (!confirm(`⚠ 确定删除这条归档记录？\n${key}\n\n删除后无法恢复。`)) return;
                    const coldKey = collectionContext?.containerKey || key;
                    const update = collectionContext?.containerKey ? data => {
                        const target = RecordStore.findCollectionPart(data, collectionContext.partKey || key, collectionContext.partNumber);
                        if (!target) return data;
                        data.parts = data.parts.filter(part => part !== target);
                        return data.parts.length || data.legacyAggregate ? data : null;
                    } : null;
                    if (update) {
                        ColdArchiveStore.updateMergedRecord(coldDatabaseIds, coldKey, data => update(data))
                            .then(changed => { if (!changed) alert('冷库记录已不存在。'); refreshOpenHistoryLists(true); })
                            .catch(error => alert(`删除冷库记录失败：${error.message}`));
                        return;
                    }
                    ColdArchiveStore.deleteMergedRecord(coldDatabaseIds, coldKey)
                        .then(changed => { if (!changed) alert('冷库记录已不存在。'); refreshOpenHistoryLists(true); })
                        .catch(error => alert(`删除冷库记录失败：${error.message}`));
                }, true);
                document.body.appendChild(menu);
                setTimeout(() => {
                    document.addEventListener('pointerdown', closeOutside, true);
                    document.addEventListener('keydown', closeEscape, true);
                }, 0);
            });
        },

        // 分批推进列表任务。与旧版的关键差别：旧版只把【建 DOM】分批，
        // tasks 在进入本函数前已经全量筛选完毕；现在任务源是一个可暂停的取数器，
        // 每帧同时受两个预算约束 —— 最多推进多少条筛选、最多插入多少节点，
        // 因此搜索时的数据整理也是分批的。
        // generation 令牌：新搜索（或任何一次重新渲染）会让旧任务立即停止，
        // 旧搜索剩下没扫完的记录不会被继续处理，结果也不会混进新列表。
        renderTasks(listDom, tasks, options = {}) {
            let state = this._states.get(listDom);
            if (!state) {
                state = { generation: 0 };
                this._states.set(listDom, state);
            }
            state.generation++;
            const generation = state.generation;

            // 任务源：数组（快照区那几条固定任务）或取数器（全部记录的流式筛选）
            const next = Array.isArray(tasks)
                ? (() => {
                    let i = 0;
                    return () => (i < tasks.length ? tasks[i++] : null);
                })()
                : tasks;

            // preserveScrollTop：渲染期间用遮罩挡住"列表清空后滚动条归零"的过程，
            // 渲染完成后先滚回目标位置、再移除遮罩，避免用户看到"先回顶部再滑回来"。
            const preserveScrollTop = Number.isFinite(options.preserveScrollTop)
                ? options.preserveScrollTop
                : null;
            const useMask = preserveScrollTop != null;

            if (useMask) listDom.classList.add('bvh-list-rendering');
            listDom.replaceChildren();

            const PULL_BUDGET = 240;  // 每帧最多推进多少条筛选
            const APPEND_BUDGET = 80; // 每帧最多插入多少个节点

            const flush = () => {
                if (state.generation !== generation) {
                    if (useMask) listDom.classList.remove('bvh-list-rendering');
                    return; // 已被新渲染取消
                }
                let pulls = 0;
                let appended = 0;
                let finished = false;
                while (pulls < PULL_BUDGET && appended < APPEND_BUDGET) {
                    const makeNode = next();
                    pulls++;
                    if (makeNode === null) {
                        finished = true;
                        break;
                    }
                    if (typeof makeNode !== 'function') continue; // 该条未命中，不占插入预算
                    try {
                        const node = makeNode();
                        if (node) {
                            listDom.appendChild(node);
                            appended++;
                        }
                    } catch (err) {
                        console.warn('[Bilibili History] 创建历史列表行失败：', err);
                    }
                }
                if (finished) {
                    if (useMask) {
                        listDom.scrollTop = preserveScrollTop;
                        listDom.classList.remove('bvh-list-rendering');
                    }
                    if (typeof options.onFinish === 'function') options.onFinish();
                    return;
                }
                if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(flush);
                else setTimeout(flush, 16);
            };
            if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(flush);
            else setTimeout(flush, 0);
        },

        // 把一次搜索的条件按类型分好，供逐条判定时跳过不相关的检查，
        // 避免每条记录都把 conditions 重新过滤一遍。
        _splitConditions(query) {
            const parts = { count: [], totalcount: [], progress: [], time: [], snapshot: [] };
            for (const cond of (query.conditions || [])) {
                if (parts[cond.type]) parts[cond.type].push(cond);
            }
            return parts;
        },

        // 快照行的判定器。没有关键词时完全跳过 _buildHaystack（那是逐条最贵的一步）。
        _buildSnapMatcher(query, index) {
            const parts = this._splitConditions(query);
            const keywords = (query.keywords || []).length > 0;
            const groupTotals = new Map();
            if (parts.totalcount.length && index?.itemsByKey) {
                for (const key of index.sortedKeys || Object.keys(index.itemsByKey)) {
                    const item = index.itemsByKey[key];
                    if (!item) continue;
                    const bv = String(item.key || key).match(/^(BV[a-zA-Z0-9]+)/i)?.[1] || String(key);
                    const group = item.collectionKey ? `collection:${item.collectionKey}` : `bv:${bv}`;
                    groupTotals.set(group, (groupTotals.get(group) || 0) + Math.max(0, Number(item.watchCount) || 0));
                }
            }
            return snap => {
                if (keywords && !SearchQuery.matchKeywords(query, this._buildHaystack(snap))) return false;
                if (parts.count.length && !SearchQuery.matchCount(query, snap.watchCount)) return false;
                if (parts.totalcount.length && index?.itemsByKey) {
                    const item = index.itemsByKey[snap.bvKey];
                    const bv = String(snap.bvKey || '').match(/^(BV[a-zA-Z0-9]+)/i)?.[1] || String(snap.bvKey || '');
                    const group = item?.collectionKey ? `collection:${item.collectionKey}` : `bv:${bv}`;
                    if (!parts.totalcount.every(c => SearchQuery.compare(c.op, groupTotals.get(group) || 0, c.value))) return false;
                }
                if (parts.progress.length && !SearchQuery.matchProgress(query, snap.progress)) return false;
                if (parts.time.length && !SearchQuery.matchTime(query, snap.watchTimeStr, snap.ts)) return false;
                return true;
            };
        },

        // 整记录行的判定器。时间条件不存在时不做 formatTimestamp，
        // 快照条件不存在时不拼接快照文本 —— 两者原本每次输入都对全部记录各跑一遍。
        _buildRecordMatcher(query, index) {
            const parts = this._splitConditions(query);
            const keywords = (query.keywords || []).length > 0;
            // 总观看按显示层的合集分组口径统计：同 collectionKey 的记录求和；
            // 没有合集元数据时退回同 BV 的各 P，避免把不同视频混在一起。
            const groupTotals = new Map();
            if (parts.totalcount.length && index?.itemsByKey) {
                for (const key of index.sortedKeys || Object.keys(index.itemsByKey)) {
                    const item = index.itemsByKey[key];
                    if (!item) continue;
                    const bv = String(item.key || key).match(/^(BV[a-zA-Z0-9]+)/i)?.[1] || String(key);
                    const group = item.collectionKey ? `collection:${item.collectionKey}` : `bv:${bv}`;
                    groupTotals.set(group, (groupTotals.get(group) || 0) + Math.max(0, Number(item.watchCount) || 0));
                }
            }
            return it => {
                if (keywords && !SearchQuery.matchKeywords(query, this._buildHaystack(it))) return false;
                if (parts.count.length && !SearchQuery.matchCount(query, it.watchCount)) return false;
                if (parts.totalcount.length) {
                    const bv = String(it.key || '').match(/^(BV[a-zA-Z0-9]+)/i)?.[1] || String(it.key || '');
                    const group = it.collectionKey ? `collection:${it.collectionKey}` : `bv:${bv}`;
                    if (!parts.totalcount.every(c => SearchQuery.compare(c.op, groupTotals.get(group) || 0, c.value))) return false;
                }
                if (parts.progress.length && !SearchQuery.matchProgress(query, it.lastProgress)) return false;
                if (parts.time.length) {
                    const times = (it.snapshots || []).map(s => s.watchTimeStr || TimeTool.formatTimestamp(s.ts));
                    if (it.lastTs) times.push(TimeTool.formatTimestamp(it.lastTs));
                    if (!SearchQuery.matchTime(query, times, it.lastTs)) return false;
                }
                if (parts.snapshot.length && !SearchQuery.matchSnapshot(query, it.snapshots)) return false;
                return true;
            };
        },

        // 全部记录流：普通视频若有多个已记录分 P，则在显示层归为一个可展开主项；
        // 原始记录和索引仍按每个 P 独立保存，展开项继续使用各自的 key、次数与快照。
        _recordStream(index, matcher, exportedMap, nowTs) {
            const keys = index.sortedKeys;
            const itemsByKey = index.itemsByKey;
            const groups = new Map();
            const collectionByBv = new Map();
            for (const key of keys) {
                const item = itemsByKey[key];
                const bv = String(key || '').match(/^(BV[a-zA-Z0-9]+)(?:\?p=\d+)?$/i);
                if (item?.collectionKey && bv) collectionByBv.set(bv[1], item.collectionKey);
            }
            const groupIdFor = item => {
                if (!item) return null;
                // 先按合集指纹归组，不能先要求 key 是 BV；番剧/电视剧分集键是 ep123...。
                if (item.collectionKey) return `collection:${item.collectionKey}`;
                const bv = String(item.key || '').match(/^(BV[a-zA-Z0-9]+)(?:\?p=\d+)?$/i);
                if (!bv) return null;
                const collectionKey = collectionByBv.get(bv[1]);
                if (collectionKey) return `collection:${collectionKey}`;
                return `bv:${bv[1]}`;
            };
            for (const key of keys) {
                const source = itemsByKey[key];
                if (!source) continue;
                const groupId = groupIdFor(source);
                if (!groupId) continue;
                if (!groups.has(groupId)) groups.set(groupId, []);
                groups.get(groupId).push(key);
            }
            const multiGroups = new Map();
            for (const [groupId, groupKeys] of groups) {
                if (groupKeys.length > 1 || groupKeys.some(groupKey => !!itemsByKey[groupKey]?.collectionKey)) {
                    multiGroups.set(groupId, groupKeys);
                }
            }

            let cursor = 0;
            const emittedGroups = new Set();
            return () => {
                while (cursor < keys.length) {
                    const key = keys[cursor++];
                    const source = itemsByKey[key];
                    if (!source) continue;
                    const groupId = groupIdFor(source);
                    const groupKeys = groupId && multiGroups.get(groupId);
                    if (groupKeys) {
                        if (emittedGroups.has(groupId)) continue;
                        emittedGroups.add(groupId);
                        const allParts = groupKeys
                        .map(partKey => itemsByKey[partKey])
                        .filter(Boolean);

                        const smallKeyOf = item => {
                            const t = String(item.smallCollectionTitle || '').trim();
                            return t ? `small:${t}` : `item:${item.key}`;
                        };

                        if (this._groupSortMode === 'watch') {
                            // 小合集整体成组，组间按组内最新观看时间降序，组内也按观看时间降序。
                            // 普通 item 各自成组，不会打断小合集的连续性。
                            const groupMaxTs = new Map();
                            allParts.forEach(item => {
                                const g = smallKeyOf(item);
                                const ts = Number(item.lastTs) || 0;
                                if (!groupMaxTs.has(g) || ts > groupMaxTs.get(g)) groupMaxTs.set(g, ts);
                            });
                            allParts.sort((a, b) => {
                                const ga = smallKeyOf(a), gb = smallKeyOf(b);
                                if (ga !== gb) {
                                    const ta = groupMaxTs.get(ga) || 0, tb = groupMaxTs.get(gb) || 0;
                                    if (ta !== tb) return tb - ta;
                                    const oa = Number(a.collectionOrder) || 0, ob = Number(b.collectionOrder) || 0;
                                    if (oa !== ob) return oa - ob;
                                    return 0;
                                }
                                const ta = Number(a.lastTs) || 0, tb = Number(b.lastTs) || 0;
                                if (ta !== tb) return tb - ta;
                                const na = Number(a.partNumber) || 0, nb = Number(b.partNumber) || 0;
                                if (na !== nb) return na - nb;
                                return 0;
                            });
                        } else {
                            allParts.sort((a, b) => {
                                if (a.collectionKey && a.collectionKey === b.collectionKey) {
                                    const orderA = Number(a.collectionOrder) || 0;
                                    const orderB = Number(b.collectionOrder) || 0;
                                    if (orderA !== orderB) return orderA - orderB;
                                    const na = Number(a.partNumber) || 0;
                                    const nb = Number(b.partNumber) || 0;
                                    if (na && nb && na !== nb) return na - nb;
                                }
                                const getP = item => {
                                    const m = String(item.key).match(/\?p=(\d+)/i);
                                    return m ? Number(m[1]) : 1;
                                };
                                return getP(a) - getP(b);
                            });
                        }
                        const matchedParts = allParts.filter(matcher);
                        if (!matchedParts.length) continue;
                        return () => this._renderRecordGroup(allParts, matchedParts, exportedMap, nowTs);
                    }
                    if (!matcher(source)) continue;
                    return () => this._renderRecordItem(decorateEntry(source, exportedMap, nowTs));
                }
                return null;
            };
        },

        // 分 P 标签统一用小尺寸圆角胶囊，沿用历史面板的粉色/浅色视觉语言。
        _partLabel(itemOrKey) {
            let pn = 0;
            if (itemOrKey && typeof itemOrKey === 'object') {
                if (Number(itemOrKey.partNumber) > 0) pn = Number(itemOrKey.partNumber);
                if (!pn && itemOrKey.key) {
                    const m = String(itemOrKey.key).match(/\?p=(\d+)/i);
                    if (m) pn = Number(m[1]);
                }
                if (pn) return `第${pn}集`;
                itemOrKey = itemOrKey.key;
            }
            const match = String(itemOrKey || '').match(/\?p=(\d+)/i);
            return match ? `第${Number(match[1])}集` : '视频';
        },

        // 创建同一 BV 多分 P 的汇总项。总次数只用于外层展示；每个子项仍绑定原始记录 key。
        _renderRecordGroup(allParts, matchedParts, exportedMap, nowTs) {
            const li = document.createElement('li');
            li.className = 'bvh-history-item bvh-history-group-item';
            if (allParts[0]?._coldDatabaseId) li.classList.add('bvh-cold-history-item');
            const totalCount = allParts.reduce((sum, item) => sum + Math.max(0, Number(item.watchCount) || 0), 0);
            const snapshotCandidates = allParts.flatMap(item =>
                                                        (Array.isArray(item.snapshots) ? item.snapshots : [])
                                                        .filter(snap => Number(snap.ts || 0) > 0)
                                                        .map(snap => ({ item, snap, ts: Number(snap.ts) }))
                                                       );
            let latest = snapshotCandidates.reduce((best, candidate) =>
                                                   !best || candidate.ts > best.ts ? candidate : best, null);
            // 兼容没有快照但仍有记录时间的旧数据；有真实快照时绝不以记录级时间冒充快照时间。
            if (!latest) {
                const latestRecord = allParts.reduce((best, item) =>
                                                     !best || Number(item.lastTs || 0) > Number(best.lastTs || 0) ? item : best, null);
                if (latestRecord) latest = { item: latestRecord, snap: null, ts: Number(latestRecord.lastTs) || 0 };
            }
            const isCollectionGroup = allParts.some(item => !!item.collectionKey);
            const latestPart = latest
            ? this._partLabel(latest.item)
            : '';
            const collectionVideoCount = isCollectionGroup
            ? new Set(allParts.map(item => {
                const key = String(item.key || '');
                return (key.match(/^(BV[a-zA-Z0-9]+)/i) || key.match(/^(ep\d+)/i) || [])[1] || key;
            }).filter(Boolean)).size
            : 0;
            const latestTime = latest?.snap?.watchTimeStr || (latest?.ts ? TimeTool.formatTimestamp(latest.ts) : '无记录');
            const latestProgress = latest?.snap?.progress || latest?.item?.lastProgress || '0%';
            const title = isCollectionGroup
            ? (allParts.find(item => String(item.collectionTitle || '').trim())?.collectionTitle || '未命名合集')
            : (latest?.item?.title || allParts.find(item => item.title)?.title || '无标题');
            const groupAuthor = allParts.find(item => String(item.authorName || '').trim())?.authorName || '作者未知';
            const stableGroupKey = isCollectionGroup ? `collection:${allParts.find(item => item.collectionKey)?.collectionKey}` : `bv:${RecordKey.getGroupKey(allParts[0].key)}`;
            const expanded = this._expandedGroups.has(stableGroupKey);

            const head = document.createElement('div');
            // 组头封面：用组内第一个拿得到封面的分集，展开后每一行还有自己的封面。
            const groupCoverTag = this._coverTag(allParts.find(item => item.pic)?.pic);
            // 组头有封面时加 bvh-group-cover：CSS 据此把图改成 flex 子项（54px 高、16:9）、
            // 标题限两行。图加载失败只撤 bvh-has-cover，不会把布局改回旧的绝对定位版本。
            head.className = 'bvh-group-head' + (groupCoverTag ? ' bvh-group-cover' : '');
            const sortLabel = this._groupSortMode === 'watch' ? '按观看' : '按合集';
            const isBangumiGroup = allParts.some(item => item.isBangumiPart || /^ep\d+$/i.test(String(item.key || '')));
            head.innerHTML = `
    ${groupCoverTag}
    <div class="bvh-group-main">
        <div class="bvh-group-title-line">
            <span class="bvh-count-mark">[总观看${totalCount}次]</span>
            <span class="bvh-part-label">${isCollectionGroup ? `${collectionVideoCount} 个${isBangumiGroup ? '分集' : '视频'}有记录` : `${allParts.length} 个分 P`}</span>
        </div>
        <div class="bvh-group-title">${this._escapeHtml(title)}</div>
        <div class="bvh-group-author">UP：${this._escapeHtml(groupAuthor)}</div>
        <div class="bvh-group-latest">最新快照：${this._escapeHtml(latestTime)} · ${escapeHtml(latestPart)} · ${this._escapeHtml(latestProgress)}</div>
    </div>
    <div class="bvh-group-actions">

        <button type="button" class="bvh-group-toggle bvh-group-sort" title="当前排序：${this._groupSortMode === 'watch' ? '按观看时间' : '按合集顺序'}，点击切换">${sortLabel}</button>
        <button type="button" class="bvh-group-toggle bvh-group-expand" aria-expanded="${expanded ? 'true' : 'false'}">${expanded ? (isCollectionGroup ? '收起合集 ▲' : '收起分 P ▲') : (isCollectionGroup ? '展开合集 ▼' : '展开分 P ▼')}</button>
    </div>
`;
            li.appendChild(head);
            if (groupCoverTag) this._bindCoverFallback(head, head.querySelector('.bvh-cover'));

            const children = document.createElement('div');
            children.className = 'bvh-group-children';
            children.hidden = !expanded;
            let activeSmallCollectionKey = null;
            let activeSmallCollectionBox = null;
            let activeSmallCollectionTitle = '';
            for (const rawPart of matchedParts) {
                const part = decorateEntry(rawPart, exportedMap, nowTs);
                const smallTitle = String(part.smallCollectionTitle || '').trim();
                // 同一个大合集内，小合集按标题连续成组；不再按 BV 分组，否则一个小合集跨多个 BV 时会被拆散。
                const smallGroupKey = smallTitle ? `small:${smallTitle}` : '';
                let rowParent = children;
                if (smallGroupKey) {
                    if (smallGroupKey !== activeSmallCollectionKey) {
                        activeSmallCollectionKey = smallGroupKey;
                        activeSmallCollectionTitle = smallTitle;
                        activeSmallCollectionBox = document.createElement('section');
                        activeSmallCollectionBox.className = 'bvh-small-collection-box is-collapsed';
                        const smallCount = matchedParts.filter(item => String(item.smallCollectionTitle || '').trim() === smallTitle).length;
                        const subHead = document.createElement('div');
                        subHead.className = 'bvh-small-collection-head';
                        subHead.innerHTML = `
                            <span class="bvh-small-collection-mark" aria-hidden="true"></span>
                            <span class="bvh-small-collection-name">${this._escapeHtml(smallTitle)}</span>
                            <span class="bvh-small-collection-count">${smallCount} 条记录</span>
                            <span class="bvh-small-collection-chevron" aria-hidden="true">⌄</span>
                        `;
                        const smallBody = document.createElement('div');
                        smallBody.className = 'bvh-small-collection-body';
                        activeSmallCollectionBox.append(subHead, smallBody);
                        children.appendChild(activeSmallCollectionBox);
                        subHead.addEventListener('click', event => {
                            event.stopPropagation();
                            const collapsed = subHead.parentElement.classList.toggle('is-collapsed');
                            subHead.setAttribute('aria-expanded', String(!collapsed));
                        });
                    }
                    rowParent = activeSmallCollectionBox.querySelector('.bvh-small-collection-body');
                } else {
                    activeSmallCollectionKey = null;
                    activeSmallCollectionBox = null;
                    activeSmallCollectionTitle = '';
                }

                const row = document.createElement('div');
                row.className = 'bvh-part-row';
                const snapshots = (part.snapshots || []).slice().sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0));
                const snapshotMarkup = snapshots.length
                ? snapshots.map(snap => `<div class="bvh-snapshot-item"><span class="bvh-snapshot-time">${this._escapeHtml(snap.watchTimeStr || TimeTool.formatTimestamp(snap.ts))}</span><span class="bvh-snapshot-progress">${this._escapeHtml(snap.progress || '0%')}</span></div>`).join('')
                : '<div class="bvh-snapshot-empty">暂无快照</div>';
                const recentTime = part.lastTs ? TimeTool.formatTimestamp(part.lastTs) : '无记录';
                const rawPartKey = String(part.key || '');
                const partBv = (rawPartKey.match(/^(BV[a-zA-Z0-9]+)/i) || [])[1] || '';
                // 跳转/显示一律用记录的原始键（原始 BV、原始 ?p 原样保留），
                // 绝不在此按分集号强制重拼 ?p：重拼容易落到错误分集，导致点开找不到视频。
                // 容器展开时已按 part.p 拼好键，这里直接使用即可。
                const displayPartKey = rawPartKey;
                const partCoverTag = this._coverTag(part.pic);
                // 分集行同样两套形态：有图时把内容收进 bvh-part-body（图 + 正文 flex 横排，
                // 标题与快速信息各自单行省略，完整信息仍可用「详情⌄」展开）；没图时保持原结构。
                const partCompact = !!partCoverTag;
                row.className = 'bvh-part-row' + (partCompact ? ' bvh-part-cover' : '');
                const partMainLineHtml = `
                        <div class="bvh-part-main-line">
                            <span class="bvh-part-label">${escapeHtml(this._partLabel(part))}</span>
                            <span class="bvh-part-title">${this._escapeHtml(part.title || '无标题')}</span>
                            <button type="button" class="bvh-part-detail-toggle" aria-expanded="false" title="查看观看详情">详情⌄</button>
                        </div>
                        <div class="bvh-part-quick-meta">
                            <span class="bvh-part-bv">${this._escapeHtml(displayPartKey)}</span>
                            <span>UP：${this._escapeHtml(part.authorName || groupAuthor || '作者未知')}</span>
                            <span>观看 <strong>${Number(part.watchCount) || 0}</strong> 次</span>
                            <span>进度 <strong>${this._escapeHtml(part.lastProgress || '0%')}</strong></span>
                            <span class="bvh-part-quick-time">${this._escapeHtml(recentTime)}</span>
                        </div>
                        <div class="bvh-part-details" hidden>
                            <div class="bvh-part-detail-line"><span>最近观看</span><span>${this._escapeHtml(recentTime)}</span></div>
                            <div class="bvh-part-snapshots"><div class="bvh-part-section-title">观看快照</div>${snapshotMarkup}</div>
                        </div>`;
                row.innerHTML = partCompact
                ? `${partCoverTag}<div class="bvh-part-body">${partMainLineHtml}</div>`
                : partMainLineHtml;
                // 续播秒数取自该分集自己的快照；拿不到就是 null，退回从头播。
                const partDecision = RecordKey.describeResume(part.snapshots);
                const partResumeSecond = partDecision.second;
                if (!partResumeSecond && devModeCached()) {
                    try {
                        console.debug(`${TAG} 续播跳过 ${displayPartKey}：${partDecision.reason}（快照 ${(part.snapshots || []).length} 条）`);
                    } catch (_) { /* 控制台不可用时忽略 */ }
                }
                row.addEventListener('click', event => {
                    if (event.target.closest('.bvh-part-detail-toggle, .bvh-part-details')) return;
                    event.stopPropagation();
                    const url = RecordKey.buildUrl(displayPartKey, { startSeconds: partResumeSecond });
                    if (url) window.open(url, '_blank');
                });
                const detailToggle = row.querySelector('.bvh-part-detail-toggle');
                const detailBox = row.querySelector('.bvh-part-details');
                detailToggle.addEventListener('click', event => {
                    event.stopPropagation();
                    detailBox.hidden = !detailBox.hidden;
                    detailToggle.setAttribute('aria-expanded', String(!detailBox.hidden));
                    detailToggle.textContent = detailBox.hidden ? '详情⌄' : '收起⌃';
                    row.classList.toggle('is-detail-open', !detailBox.hidden);
                });
                        this._bindRecordContextMenu(row, part.key, {
                    containerKey: part.containerKey,
                    partKey: part.key,
                    partNumber: part.partNumber
                }, part._coldDatabaseIds || part._coldDatabaseId || '', partResumeSecond);
                rowParent.appendChild(row);
                if (partCoverTag) this._bindCoverFallback(row, row.querySelector('.bvh-cover'));
                if (!part.pic && CONFIG.COVER_RECORD && CONFIG.COVER_SHOW && part.key) {
                    // 连同冷库 id 一起排队：归档过的记录不在热层，补的时候要走冷库那条路。
                    (this._pendingCoverKeys || (this._pendingCoverKeys = [])).push({
                        key: part.key,
                        coldIds: part._coldDatabaseIds || (part._coldDatabaseId ? [part._coldDatabaseId] : [])
                    });
                }
            }
            li.appendChild(children);

            const groupKey = stableGroupKey;
            const expandBtn = head.querySelector('.bvh-group-expand');
            const toggle = () => {
                const nextExpanded = children.hidden;
                children.hidden = !nextExpanded;
                expandBtn.textContent = nextExpanded ? (isCollectionGroup ? '收起合集 ▲' : '收起分 P ▲') : (isCollectionGroup ? '展开合集 ▼' : '展开分 P ▼');
                expandBtn.setAttribute('aria-expanded', String(nextExpanded));
                if (nextExpanded) this._expandedGroups.add(groupKey);
                else this._expandedGroups.delete(groupKey);
            };
            head.querySelector('.bvh-group-sort').addEventListener('click', event => {
                event.stopPropagation();
                this._groupSortMode = this._groupSortMode === 'watch' ? 'collection' : 'watch';
                refreshOpenHistoryLists(true);
            });
            head.addEventListener('click', toggle);
            return li;
        },

        _escapeHtml(value) {
            return escapeHtml(value);
        },

        // 根据内容类型或记录键生成列表使用的类型标签。
        _mediaLabel(mediaType, key) {
            if (mediaType) return `[${mediaType}]`;
            if (RecordKey.isLiveKey(key)) return '[直播]';
            if (RecordKey.isBangumiKey(key)) return '[番剧/电影]';
            return '';
        },

        // 生成记录状态标记，例如备份、过期或可清理状态。
        _stateMark(entry) {
            if (entry.canClean) return '<span class="bvh-exp-mark">[可清理]</span>';
            if (entry.isExported) return '<span class="bvh-exp-mark">[已备份]</span>';
            if (entry.isUnknownTime) return '<span class="bvh-exp-mark">[时间不明]</span>';
            return '';
        },

        // 关键词搜索的统一来源：把能拿到的字段都拼进同一个字符串，
        // 快照行（有 bvKey/watchTimeStr）和整记录行（有 key/snapshots）都走这里。
        _buildHaystack(entity) {
            const parts = [
                entity.key, entity.bvKey,
                entity.title, entity.authorName, entity.collectionTitle, entity.smallCollectionTitle,
                entity.watchTimeStr,
                entity.mediaType, entity.mediaSubtitle, entity.partTitle, entity.partNumber, entity.partTotal,
                entity.collectionOrder, entity.totalWatchCount, entity.bvId, entity.watchCount, entity.lastProgress, entity.collectionKey
            ];
            if (entity.collectionKey) parts.push('总观看 总观看次数 总次数 totalcount groupcount 合集');
            if (Array.isArray(entity.mediaTags)) parts.push(entity.mediaTags.join(' '));
            if (Array.isArray(entity.snapshots)) {
                entity.snapshots.forEach(s => parts.push(s.watchTimeStr, s.progress, s.pos, s.completed ? '已看完 完播' : ''));
            }
            return parts.filter(v => v != null && v !== '').join(' ').toLowerCase();
        },

        // 创建一条快照列表项，展示该次观看的时间和进度等信息。
        // 缩略图标签（5.16.0）。只在“显示封面”开启、且地址合法时才输出，
        // 否则返回空串——没有封面的条目渲染出来的 HTML 与 5.15.9 一字不差。
        _coverTag(pic) {
            if (!CONFIG.COVER_SHOW) return '';
            const url = normalizeCoverUrl(pic);
            if (!url) return '';
            return `<img class="bvh-cover" src="${escapeHtml(url)}" alt="" loading="lazy" decoding="async">`;
        },

        // 图片加载失败就把节点和图位一起去掉，退回原有纯文字排版。
        // 断网、图床换域名、老记录地址失效都走这条路，用户看到的就是“没有封面”。
        _bindCoverFallback(li, img) {
            if (!img) return;
            li.classList.add('bvh-has-cover');
            img.addEventListener('error', () => {
                li.classList.remove('bvh-has-cover');
                img.remove();
            }, { once: true });
        },

        // 条目主行只留「标题（两行封顶）+ 观看次数 · 作者」，其余信息（编号、进度、标签、
        // 快照、操作入口）悬停 500ms 后在浮层里展开。这样条目高度被标题两行钉死，
        // 不会因为文字长短把整行撑开，横向空间也让给封面图。
        _bindHoverDetail(li, payload) {
            if (!payload) return;
            li._bvhDetailPayload = payload;
            li.addEventListener('mouseenter', () => this._scheduleItemDetail(li));
            li.addEventListener('mouseleave', () => this._cancelItemDetail(li));
            // 点开后浮层就没有继续停留的意义了，顺手收掉。
            li.addEventListener('click', () => this._hideItemDetail());
            li.addEventListener('contextmenu', () => this._hideItemDetail());
        },

        _scheduleItemDetail(li) {
            if (itemDetailTimer) { clearTimeout(itemDetailTimer); itemDetailTimer = null; }
            itemDetailTimer = setTimeout(() => {
                itemDetailTimer = null;
                this._showItemDetail(li);
            }, 500);
        },

        // 鼠标离开条目：撤销还没到点的定时器；如果浮层正挂在这条上，留 180ms 缓冲，
        // 让用户能把鼠标挪进浮层里点按钮，而不是一离开条目浮层就消失。
        _cancelItemDetail(li) {
            if (itemDetailTimer) { clearTimeout(itemDetailTimer); itemDetailTimer = null; }
            if (itemDetailLi && itemDetailLi === li) this._scheduleItemDetailHide();
        },

        _scheduleItemDetailHide() {
            if (itemDetailHideTimer) clearTimeout(itemDetailHideTimer);
            itemDetailHideTimer = setTimeout(() => {
                itemDetailHideTimer = null;
                this._hideItemDetail();
            }, 180);
        },

        _hideItemDetail() {
            if (itemDetailHideTimer) { clearTimeout(itemDetailHideTimer); itemDetailHideTimer = null; }
            if (itemDetailTimer) { clearTimeout(itemDetailTimer); itemDetailTimer = null; }
            if (itemDetailNode) itemDetailNode.remove();
            itemDetailNode = null;
            itemDetailLi = null;
            window.removeEventListener('scroll', hideItemDetailOnShift, true);
            window.removeEventListener('resize', hideItemDetailOnShift, true);
        },

        _showItemDetail(li) {
            const payload = li && li._bvhDetailPayload;
            if (!payload || !li.isConnected) return;
            this._hideItemDetail();

            const node = document.createElement('div');
            node.id = 'bvh-item-detail';
            node.setAttribute('role', 'tooltip');

            const title = document.createElement('div');
            title.className = 'bvh-item-detail-title';
            title.textContent = payload.title || '无标题';
            node.appendChild(title);

            (payload.rows || []).forEach(pair => {
                const [label, value] = pair;
                if (value == null || value === '') return;
                const row = document.createElement('div');
                row.className = 'bvh-item-detail-row';
                const key = document.createElement('span');
                key.className = 'bvh-item-detail-key';
                key.textContent = label;
                const val = document.createElement('span');
                val.className = 'bvh-item-detail-val';
                val.textContent = String(value);
                row.append(key, val);
                node.appendChild(row);
            });

            if ((payload.actions || []).length) {
                const bar = document.createElement('div');
                bar.className = 'bvh-item-detail-actions';
                payload.actions.forEach(action => {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.textContent = action.label;
                    button.addEventListener('click', event => {
                        event.preventDefault();
                        event.stopPropagation();
                        this._hideItemDetail();
                        action.run();
                    });
                    bar.appendChild(button);
                });
                node.appendChild(bar);
            }

            if (payload.hint) {
                const hint = document.createElement('div');
                hint.className = 'bvh-item-detail-hint';
                hint.textContent = payload.hint;
                node.appendChild(hint);
            }

            document.body.appendChild(node);
            itemDetailNode = node;
            itemDetailLi = li;

            // 先量尺寸再定位：优先贴条目右侧，右边放不下就翻到左侧，纵向不越出视口。
            const rect = li.getBoundingClientRect();
            const size = node.getBoundingClientRect();
            const gap = 10;
            let left = rect.right + gap;
            if (left + size.width > window.innerWidth - 8) left = rect.left - size.width - gap;
            left = Math.max(8, Math.min(left, window.innerWidth - size.width - 8));
            let top = Math.max(8, Math.min(rect.top, window.innerHeight - size.height - 8));
            node.style.left = `${Math.round(left)}px`;
            node.style.top = `${Math.round(top)}px`;

            node.addEventListener('mouseenter', () => {
                if (itemDetailHideTimer) {
                    clearTimeout(itemDetailHideTimer);
                    itemDetailHideTimer = null;
                }
            });
            node.addEventListener('mouseleave', () => this._scheduleItemDetailHide());
            window.addEventListener('scroll', hideItemDetailOnShift, true);
            window.addEventListener('resize', hideItemDetailOnShift, true);
        },

        _renderSnapItem(snap) {
            const li = document.createElement('li');
            const mediaLabel = this._mediaLabel(snap.mediaType, snap.bvKey);
            const stateMark = this._stateMark(snap);
            const coverTag = this._coverTag(snap.pic);
            // 两种形态：这条有图就走紧凑三行（标题两行 + 次数·作者），没图就保持原来的
            // 多行排版，信息照旧全在面上。判据只看这条有没有封面地址，和两个开关无关。
            const compact = !!coverTag;
            li.className = 'bvh-history-item' + (compact ? ' bvh-compact' : '');
            if (compact) {
                li.innerHTML = `
                    ${coverTag}
                    <div class="bvh-item-body">
                        <div class="bvh-item-title">${escapeHtml(snap.title || '无标题')}</div>
                        <div class="bvh-item-meta">${stateMark}<span class="bvh-count-mark">[观看${escapeHtml(snap.watchCount)}次]</span>${snap.authorName ? ` · ${escapeHtml(snap.authorName)}` : ''}</div>
                    </div>
                `;
            } else {
                li.innerHTML = `
                    ${stateMark}
                    <span class="bvh-count-mark">[观看${escapeHtml(snap.watchCount)}次]</span>
                    ${escapeHtml(mediaLabel)} ${escapeHtml(snap.bvKey)} | ${escapeHtml(snap.progress)}
                    <br/>${escapeHtml(snap.title || '无标题')}
                    ${snap.mediaSubtitle ? `<br/><small style="color:#888;">${escapeHtml(snap.mediaSubtitle)}</small>` : ''}
                    ${(snap.mediaTags || []).length ? `<br/><small style="color:#888;">标签：${escapeHtml(snap.mediaTags.join('、'))}</small>` : ''}
                    <br/><small>UP：${escapeHtml(snap.authorName || '作者未知')}</small>
                    <br/><small>观看时间：${escapeHtml(snap.watchTimeStr)}</small>
                `;
            }
            const resumeSecond = RecordKey.pickResumeSecond([snap]);
            li.onclick = () => {
                const url = RecordKey.buildUrl(snap.bvKey, { startSeconds: resumeSecond });
                if (url) window.open(url, '_blank');
            };
            this._bindRecordContextMenu(li, snap.bvKey, null, '', resumeSecond);
            if (coverTag) this._bindCoverFallback(li, li.querySelector('.bvh-cover'));
            // 详情浮层只服务紧凑形态：没图的条目已经把编号、进度、UP、时间都排在面上了，
            // 再叠一层浮层属于重复信息。
            if (compact) {
                this._bindHoverDetail(li, {
                    title: snap.title || '无标题',
                    rows: [
                        ['类型', mediaLabel.replace(/[\[\]]/g, '') || '视频'],
                        ['编号', snap.bvKey],
                        ['进度', snap.progress],
                        ['UP', snap.authorName || '作者未知'],
                        ['观看时间', snap.watchTimeStr],
                        ['标签', (snap.mediaTags || []).join('、')],
                        ['副标题', snap.mediaSubtitle]
                    ],
                    actions: [
                        {
                            label: Number(resumeSecond) > 0 ? '续播打开' : '打开',
                            run: () => {
                                const url = RecordKey.buildUrl(snap.bvKey, { startSeconds: resumeSecond });
                                if (url) window.open(url, '_blank');
                            }
                        },
                        {
                            label: '从头播放',
                            run: () => {
                                const url = RecordKey.buildUrl(snap.bvKey);
                                if (url) window.open(url, '_blank');
                            }
                        }
                    ],
                    hint: '右键可调出完整记录操作菜单'
                });
            }
            return li;
        },

        // 创建一条视频记录列表项，并附上观看次数及状态信息。
        _renderRecordItem(it) {
            const li = document.createElement('li');
            li.dataset.recordKey = it.key || '';
            const snapshotText = it.snapshots.map(s => `${s.watchTimeStr} ${s.progress}`).join(' | ');
            const mediaLabel = this._mediaLabel(it.mediaType, it.key);
            const stateMark = this._stateMark(it);
            const coverTag = this._coverTag(it.pic);
            // 与快照条目同一套规则：有图走紧凑三行，没图保持原来的多行完整排版。
            const compact = !!coverTag;
            li.className = 'bvh-history-item' + (compact ? ' bvh-compact' : '') + (it._coldDatabaseId ? ' bvh-cold-history-item' : '');
            if (compact) {
                li.innerHTML = `
                    ${coverTag}
                    <div class="bvh-item-body">
                        <div class="bvh-item-title">${escapeHtml(it.title || '无标题')}</div>
                        <div class="bvh-item-meta">${stateMark}${it._coldDatabaseId ? '<span class="bvh-cold-origin">冷库</span>' : ''}<span class="bvh-count-mark">[观看${escapeHtml(it.watchCount)}次]</span> · ${escapeHtml(it.authorName || '作者未知')}</div>
                    </div>
                `;
            } else {
                li.innerHTML = `
                    ${stateMark}
                    ${it._coldDatabaseId ? '<span class="bvh-cold-origin">冷库</span> ' : ''}<span class="bvh-count-mark">[观看${escapeHtml(it.watchCount)}次]</span>
                    ${escapeHtml(mediaLabel)} ${escapeHtml(it.key)} | ${escapeHtml(it.lastProgress)}
                    <br/>${escapeHtml(it.title || '无标题')}
                    ${(it.mediaTags || []).length ? `<br/><small style="color:#888;">标签：${escapeHtml(it.mediaTags.join('、'))}</small>` : ''}
                    <br/><small>UP：${escapeHtml(it.authorName || '作者未知')}</small>
                    <br/><small>最近${escapeHtml(CONFIG.MAX_RECORD_COUNT)}次快照：${escapeHtml(snapshotText || '暂无快照')}</small>
                `;
            }
            const resumeDecision = RecordKey.describeResume(it.snapshots);
            const resumeSecond = resumeDecision.second;
            // 开发者模式：把"为什么这条不续播"打到控制台，排查点了没跳时不用再猜。
            if (!resumeSecond && devModeCached()) {
                try {
                    console.debug(`${TAG} 续播跳过 ${it.key}：${resumeDecision.reason}（快照 ${(it.snapshots || []).length} 条）`);
                } catch (_) { /* 控制台不可用时忽略 */ }
            }
            li.onclick = () => {
                const url = RecordKey.buildUrl(it.key, { startSeconds: resumeSecond });
                if (url) window.open(url, '_blank');
            };
            this._bindRecordContextMenu(li, it.key, null, it._coldDatabaseIds || it._coldDatabaseId || '', resumeSecond);
            if (coverTag) this._bindCoverFallback(li, li.querySelector('.bvh-cover'));
            if (compact) {
                this._bindHoverDetail(li, {
                    title: it.title || '无标题',
                    rows: [
                        ['类型', mediaLabel.replace(/[\[\]]/g, '') || '视频'],
                        ['编号', it.key],
                        ['进度', it.lastProgress],
                        ['UP', it.authorName || '作者未知'],
                        ['快照', snapshotText || '暂无快照'],
                        ['标签', (it.mediaTags || []).join('、')],
                        ['来源', it._coldDatabaseId ? '冷库归档' : '本地记录']
                    ],
                    actions: [
                        {
                            label: Number(resumeSecond) > 0 ? '续播打开' : '打开',
                            run: () => {
                                const url = RecordKey.buildUrl(it.key, { startSeconds: resumeSecond });
                                if (url) window.open(url, '_blank');
                            }
                        },
                        {
                            label: '从头播放',
                            run: () => {
                                const url = RecordKey.buildUrl(it.key);
                                if (url) window.open(url, '_blank');
                            }
                        }
                    ],
                    hint: '右键可调整观看次数或删除整条记录'
                });
            }
            // 按需补齐（5.16.0）：这条没有封面、两个开关都开着，就把键记进本轮队列，
            // 等整批渲染结束再统一补，避免一边渲染一边发请求。
            if (!it.pic && CONFIG.COVER_RECORD && CONFIG.COVER_SHOW) {
                (this._pendingCoverKeys || (this._pendingCoverKeys = [])).push({
                    key: it.key,
                    coldIds: it._coldDatabaseIds || (it._coldDatabaseId ? [it._coldDatabaseId] : [])
                });
            }
            return li;
        },

        // 创建列表分组标题，并按需使用绿色样式。
        _header(text, green = false) {
            const li = document.createElement('li');
            li.className = 'bvh-history-header' + (green ? ' bvh-history-header-green' : '');
            li.innerText = text;
            return li;
        },

        // 创建分组之间的视觉分隔线。
        _divider() {
            const li = document.createElement('li');
            li.className = 'bvh-history-divider';
            return li;
        },

        // 渲染列表。最近快照区直接从热池取数（与记录总量无关，永不等待全量整理）；
        // 全部记录区改为流式筛选 + 分批推进，新的搜索输入会立即取消上一次还没跑完的任务。
        renderInto(listDom, filterTxt, variant = 'playback', options = {}) {
            if (!listDom) return;

            // 本轮渲染里缺封面的键，渲染结束统一交给封面服务按需补（5.16.0）。
            this._pendingCoverKeys = [];
            const flushCovers = () => {
                const keys = this._pendingCoverKeys || [];
                this._pendingCoverKeys = [];
                if (keys.length) CoverService.backfillFromList(keys, 6);
            };

            this._scheduleStorageLabelUpdate();

            const nowTs = TimeTool.now();
            // 先判断完整索引是否已在内存中；没有就只读独立最近快照缓存，暂不碰大索引。
            const index = HistoryViewIndex._index && HistoryViewIndex._ready
            ? HistoryViewIndex._index : null;
            const recentSource = index || HistoryViewIndex._readRecentCache();
            const query = SearchQuery.parse(filterTxt);
            const exportedMap = RecordStore._exportedMap();

            const isBuilding = !index || HistoryViewIndex._building === true || index.building === true;
            const latestHeaderText = variant === 'playback'
            ? `【最近${CONFIG.RECENT_SNAPSHOT_COUNT}次观看记录（快照）】`
            : `最近${CONFIG.RECENT_SNAPSHOT_COUNT}次快照`;
            const allHeaderText = variant === 'playback' ? '【全部内容 · 按观看次数排名】' : '全部内容 · 按观看次数';

            // ── 最近 N 次快照：候选恒为 2N，读热池即可，不扫描全部记录 ──
            const snapMatcher = this._buildSnapMatcher(query, index || recentSource);
            const headTasks = [() => this._header(latestHeaderText)];
            for (const snap of HistoryViewIndex.recentDisplaySnapshots(CONFIG.RECENT_SNAPSHOT_COUNT, recentSource)) {
                const item = index?.itemsByKey?.[snap.bvKey];
                const decorated = decorateEntry({
                    ...snap,
                    mediaType: item?.mediaType || snap.mediaType || '',
                    mediaSubtitle: item?.mediaSubtitle || snap.mediaSubtitle || '',
                    mediaTags: item?.mediaTags || snap.mediaTags || [],
                    // 快照本身不存封面（一次观看不需要重复一张图），从对应记录条目上借。
                    pic: item?.pic || '',
                    // 快照自身时间比记录时间新时以快照为准，保证过期判定不偏移
                    lastTs: Math.max(Number(item?.lastTs) || 0, Number(snap.ts) || 0)
                }, exportedMap, nowTs);
                if (!snapMatcher(decorated)) continue;
                headTasks.push(() => this._renderSnapItem(decorated));
            }

            if (isBuilding) {
                headTasks.push(() => {
                    const li = document.createElement('li');
                    li.className = 'bvh-history-loading bvh-history-loading-inline';
                    li.innerHTML = '<span class="bvh-loading-spinner" aria-hidden="true"></span><span>正在后台整理全部记录，完成后自动显示…</span>';
                    return li;
                });
                this.renderTasks(listDom, headTasks, variant === 'history-page'
                    ? { ...options, onFinish: () => { options.onFinish?.(); this._appendSyncChangesCard(listDom); flushCovers(); } }
                    : { ...options, onFinish: () => { options.onFinish?.(); flushCovers(); } });
                HistoryViewIndex._ensureAfterRecentPaint(listDom, variant);
                return;
            }

            // ── 全部记录：流式筛选，不复制整份中间数组 ──
            headTasks.push(() => this._divider());
            headTasks.push(() => this._header(allHeaderText, true));

            const head = headTasks;
            let headCursor = 0;
            let stream = null;
            const source = () => {
                if (headCursor < head.length) return head[headCursor++];
                if (!stream) {
                    stream = this._recordStream(index, this._buildRecordMatcher(query, index), exportedMap, nowTs);
                }
                return stream();
            };
            const onFinish = options.onFinish;
            const renderOptions = variant === 'history-page'
                ? {
                    ...options,
                    onFinish: () => {
                        onFinish?.();
                        this._appendSyncChangesCard(listDom);
                        this._appendColdSearchCard(listDom, filterTxt, index);
                        flushCovers();
                    }
                }
                : { ...options, onFinish: () => { onFinish?.(); flushCovers(); } };
            this.renderTasks(listDom, source, renderOptions);
        },

        _shouldAutoSearchCold(queryText, hotIndex) {
            if (!String(queryText || '').trim()) return false;
            const matcher = this._buildRecordMatcher(SearchQuery.parse(queryText), hotIndex);
            return !(hotIndex?.sortedKeys || []).some(key => {
                const item = hotIndex.itemsByKey[key];
                return item && matcher(item);
            });
        },

        // 本次同步的“新增 + 更新”明细卡片：默认收起，可展开、可复制、可关闭。
        // 数据只来自 sessionStorage（SyncChangeTrace），刷新页面即消失，不写任何油猴存储。
        _appendSyncChangesCard(listDom) {
            if (!listDom?.isConnected) return;
            if (location.pathname !== '/history' && !location.pathname.startsWith('/history/')) return;
            listDom.querySelector('[data-sync-changes-card]')?.remove();
            const trace = SyncChangeTrace.read();
            if (!trace) return;
            const items = Array.isArray(trace.items) ? trace.items : [];
            const added = Number(trace.added) || 0;
            const updated = Number(trace.updated) || 0;

            const card = document.createElement('li');
            card.className = 'bvh-history-item bvh-sync-changes-card';
            card.dataset.syncChangesCard = 'true';
            const rows = items.map(item =>
                `<li class="bvh-sync-change-row"><span class="bvh-sync-change-kind">${this._escapeHtml(item.kind)}</span><span class="bvh-sync-change-key">${this._escapeHtml(item.key)}</span><span class="bvh-sync-change-detail">${this._escapeHtml(item.detail)}</span></li>`
            ).join('');
            const emptyText = items.length === 0
                ? '<li class="bvh-sync-change-empty">本次同步没有新增或更新，全部跳过。</li>'
                : '';
            card.innerHTML = `
                <div class="bvh-sync-changes-head">
                    <span class="bvh-sync-changes-title">本次同步明细</span>
                    <span class="bvh-sync-changes-count">新增 ${added} · 更新 ${updated}</span>
                    <button type="button" class="bvh-sync-changes-toggle" aria-expanded="false">展开 ▾</button>
                </div>
                <div class="bvh-sync-changes-note">仅本次会话可见，刷新页面即消失；完整失败记录见 设置 → 运行日志。</div>
                <div class="bvh-sync-changes-body" hidden>
                    <ul class="bvh-sync-changes-list">${rows}${emptyText}</ul>
                    <div class="bvh-sync-changes-actions">
                        <button type="button" data-action="copy">复制明细</button>
                        <button type="button" data-action="close">不再显示</button>
                    </div>
                </div>
            `;
            const toggle = card.querySelector('.bvh-sync-changes-toggle');
            const body = card.querySelector('.bvh-sync-changes-body');
            const setExpanded = expanded => {
                body.hidden = !expanded;
                toggle.setAttribute('aria-expanded', String(expanded));
                toggle.textContent = expanded ? '收起 ▴' : '展开 ▾';
            };
            card.querySelector('.bvh-sync-changes-head').addEventListener('click', event => {
                if (event.target === toggle) return;
                setExpanded(body.hidden);
            });
            toggle.addEventListener('click', event => {
                event.stopPropagation();
                setExpanded(body.hidden);
            });
            card.querySelector('[data-action="copy"]').addEventListener('click', async event => {
                event.stopPropagation();
                const text = items.length
                    ? items.map(item => `${item.kind}｜${item.key}｜${item.detail}`).join('\n')
                    : '本次同步没有新增或更新，全部跳过。';
                try {
                    await navigator.clipboard.writeText(text);
                    toggle.textContent = '已复制';
                    setTimeout(() => setExpanded(body.hidden), 1200);
                } catch (_) {
                    toggle.textContent = '复制失败';
                }
            });
            card.querySelector('[data-action="close"]').addEventListener('click', event => {
                event.stopPropagation();
                SyncChangeTrace.clear();
                card.remove();
            });
            // 放在列表最上方，压在“最近 N 次快照”之上：这是刚发生的事，比快照更需要先看到。
            listDom.insertBefore(card, listDom.firstChild || null);
        },

        _appendColdSearchCard(listDom, filterText, hotIndex) {
            if (StorageRouter.isPrimaryMode()) return;
            if (!listDom?.isConnected || (location.pathname !== '/history' && !location.pathname.startsWith('/history/'))) return;
            listDom.querySelector('[data-cold-search-card]')?.remove();
            const card = document.createElement('li');
            card.className = 'bvh-history-item bvh-cold-search-card';
            card.dataset.coldSearchCard = 'true';
            card.innerHTML = '<strong>深度搜索归档记录</strong><br><small>搜索本地 IndexedDB 冷库。</small><br><button type="button">搜索旧记录</button>';
            const button = card.querySelector('button');
            const generation = this._states.get(listDom)?.generation;
            const queryText = document.getElementById('bvh-hp-search')?.value ?? filterText ?? '';
            const isCurrent = () => card.isConnected && this._states.get(listDom)?.generation === generation
                && document.getElementById('bvh-hp-search')?.value === queryText
                && document.getElementById('bvh-history-page-panel')?.classList.contains('bvh-hp-show');
            const search = async () => {
                if (button.disabled || !isCurrent()) return;
                button.disabled = true;
                button.textContent = '正在搜索冷库…';
                try {
                    const hotKeys = new Set([...(hotIndex?.sortedKeys || []), ...GM_listValues().filter(RecordKey.isRecordKey)]);
                    const { index, matcher, matchedCount } = await ColdArchiveStore.search(SearchQuery.parse(queryText), hotKeys);
                    if (!isCurrent()) return;
                    if (!matchedCount) { button.textContent = '没有匹配的归档记录'; return; }
                    const stream = this._recordStream(index, matcher, {}, Date.now());
                    let shown = 0;
                    let exhausted = false;
                    const appendNextBatch = () => {
                        if (!isCurrent() || button.disabled && button.textContent !== '正在搜索冷库…') return;
                        button.disabled = true;
                        const fragment = document.createDocumentFragment();
                        let pulled = 0;
                        while (!exhausted && pulled < 240 && fragment.childNodes.length < 50) {
                            const task = stream();
                            pulled++;
                            if (task === null) { exhausted = true; break; }
                            const row = task();
                            if (row) { fragment.appendChild(row); shown++; }
                        }
                        card.before(fragment);
                        if (exhausted) {
                            button.textContent = `归档搜索完成：${shown} 组/条`;
                            return;
                        }
                        button.disabled = false;
                        button.textContent = `继续加载归档记录（${shown} 组/条，命中 ${matchedCount} 条）`;
                    };
                    button.removeEventListener('click', search);
                    button.addEventListener('click', appendNextBatch);
                    appendNextBatch();
                } catch (error) {
                    if (!isCurrent()) return;
                    button.disabled = false;
                    button.textContent = '搜索失败，点击重试';
                    button.title = error.message;
                }
            };
            button.addEventListener('click', search);
            listDom.appendChild(card);
            if (CONFIG.COLD_SEARCH_AUTO && this._shouldAutoSearchCold(queryText, hotIndex)) search();
        }
    };

    // 【模块 M19 · 采集层：B 站视频卡片 DOM 识别】
    // 从首页、搜索、动态、个人空间等页面的卡片中提取标签、链接、BV/分集身份和作者信息，
    // 并把可识别的卡片与本地观看记录对应起来。优先依据稳定的链接/数据标记判断身份，
    // 不应仅依赖容易变化的标题文本或页面样式类名。
    const CardDom = {
        // 判断文本是否像卡片标签，过滤明显不是标签的内容。
        isTagText(raw) {
            const t = String(raw || '').replace(/\s+/g, ' ').trim();
            if (!t || t.length > 12) return false;
            if (/^\d{1,2}:\d{2}$/.test(t)) return false;
            if (/\d{1,2}:\d{2}\/\d{1,2}:\d{2}/.test(t)) return false;
            if (/^\d+(\.\d+)?%$/.test(t)) return false;
            return true;
        },

        // 从卡片 DOM 的多个可能位置收集标签文本并去重。
        extractRawCardTags(card) {
            const result = [];
            const push = txt => {
                const t = String(txt || '').replace(/\s+/g, ' ').trim();
                if (t && !result.includes(t)) result.push(t);
            };

            const containerSelectors = [
                '.bili-cover-card__tags', '.bili-cover-card__tag',
                '.video-card__tags', '.bili-video-card__tags', '.cover-tags'
            ];

            for (const sel of containerSelectors) {
                const els = card?.querySelectorAll?.(sel) || [];
                for (const el of els) {
                    const children = Array.from(el.children || []);
                    if (children.length) {
                        children.forEach(c => {
                            const t = c.innerText || c.textContent;
                            if (this.isTagText(t)) push(t);
                        });
                    } else {
                        const t = el.innerText || el.textContent;
                        if (this.isTagText(t)) push(t);
                    }
                }
                if (result.length) break;
            }

            if (!result.length) {
                const cover = card?.querySelector?.('a[href*="/video/"], a[href*="/bangumi/play/"]')
                || card?.querySelector?.('.bili-cover-card');
                if (cover) {
                    const seen = new Set();
                    const walk = node => {
                        Array.from(node.childNodes || []).forEach(n => {
                            if (n.nodeType === Node.TEXT_NODE) {
                                const t = (n.textContent || '').replace(/\s+/g, ' ').trim();
                                if (t && !seen.has(t)) {
                                    seen.add(t);
                                    push(t);
                                }
                            } else if (n.nodeType === Node.ELEMENT_NODE) {
                                if (n.matches?.('svg, i, .bili-cover-card__progress, .bili-cover-card__stats, a[href]')) return;
                                if (!n.querySelector?.('a[href], .bili-cover-card__stats, .bili-cover-card__progress')) {
                                    const t = n.innerText || n.textContent;
                                    if (this.isTagText(t)) push(t);
                                }
                                walk(n);
                            }
                        });
                    };
                    walk(cover);
                }
            }
            return result;
        },

        // 从卡片中提取指向视频、番剧或直播的链接。
        extractCardHref(card) {
            const anchor = card?.querySelector?.('a[href*="/video/"], a[href*="/bangumi/play/"], a[href*="live.bilibili.com/"]')
            || card?.querySelector?.('a.bili-cover-card[href]');
            return String(anchor?.getAttribute('href') || '');
        },

        // 把卡片链接解析为统一的内容身份信息。
        extractIdentity(href) {
            const h = String(href || '');
            if (!/bilibili\.com|b23\.tv/.test(h)) return null;
            const parsed = RecordKey.parse(h);
            if (!parsed) return null;
            return { type: parsed.type, key: parsed.key };
        },

        // 从卡片的作者链接或作者文本中提取作者名称。
        extractAuthorFromCard(card) {
            const a = card?.querySelector('.bili-video-card__author, a.bili-video-card__author, .bili-video-card__subtitle a[href*="space.bilibili.com"], .info__bottom a.subtitle[href*="space.bilibili.com"]');
            return a?.querySelector('.bili-video-card__text span:last-child, .text')?.textContent?.trim()
            || a?.textContent?.trim() || '';
        },

        // 从当前视频页读取作者名称。
        extractAuthorFromVideoPage(identityType = '') {
            // 番剧/国创/电影/电视剧没有 UP 主；这里不返回空值就会被推荐位、评论区里的
            // 路人头像链接带出一个完全无关的 UP 名。
            if (identityType === 'bangumi') return '';
            const panel = document.querySelector('.up-panel-container, .up-info-container');
            if (!panel) return '';
            const nameEl = panel.querySelector('.up-name');
            return nameEl?.childNodes?.[0]?.textContent?.trim() || nameEl?.textContent?.trim() || '';
        },

        // 合并作者信息，避免空值或重复同步覆盖已有有效数据。
        mergeAuthorMetadata(record, incoming) {
            if (!record || typeof incoming !== 'string') return record;
            const normalizedIncoming = incoming.trim();
            if (normalizedIncoming && normalizedIncoming !== String(record.authorName || '').trim()) {
                record.authorName = normalizedIncoming;
            }
            record.schemaVersion = 2;
            return record;
        }
    };

    // ── 官方历史同步：读取 /history 页面卡片，与本地记录对账（同分钟 / 连续播放判定） ──
    // 【模块 M20 · 采集层：B 站官方历史记录同步】
    // 读取官方历史页面中的视频条目和观看时间/进度，将其合并进本地记录，并维护同步设置与去重规则。
    // 官方历史时间通常只有分钟精度，而播放页采集精确到秒；因此同步需要与本地快照规则协作，
    // 防止同一次持续播放被重复计数，同时保留真正再次观看时的快照。
    const OfficialHistorySync = {
        _syncing: false,

        // 防止重复启动同步任务，并根据静默模式决定是否显示操作反馈。
        async sync(silent = false) {
            if (this._syncing) {
                console.warn('[BVH] 上一次同步仍在进行，跳过本次');
                return { skipped: true };
            }
            this._syncing = true;
            try {
                return await this._runSync(silent);
            } catch (err) {
                console.error('[BVH] 同步整体失败：', err);
                return { error: String(err && err.message || err) };
            } finally {
                this._syncing = false;
            }
        },

        // 读取官方历史卡片，解析时间、进度和元数据，再与本地记录对账合并。
        async _runSync(silent) {
            const MAX_SCROLL_PAGES = CONFIG.HISTORY_SYNC_PAGES;
            const SCROLL_WAIT_MS = 1500;

            const extractCardData = card => {
                try {
                    // 新版 history-card 把封面（.bili-video-card）和信息栏分成左右兄弟节点；
                    // 链接/进度仍从封面读，标题/作者/时间必须从外层整行读取。
                    const row = card.closest('.history-card') || card;
                    const href = CardDom.extractCardHref(card);
                    let ident = CardDom.extractIdentity(href);
                    if (!ident) return null;

                    let seasonId = 0;
                    if (ident.type === 'bangumi' && RecordKey.isEpisodeKey(ident.key)) {
                        const ssLink = row.querySelector('a[href*="/bangumi/play/ss"]');
                        const ssMatch = ssLink && String(ssLink.getAttribute('href') || '').match(/\/bangumi\/play\/(ss\d+)/i);
                        if (ssMatch) seasonId = Number(ssMatch[1].replace(/^ss/i, '')) || 0;
                    }

                    const titleEl = row.querySelector('.bili-video-card__title a, .info__top a.title')
                        || card.querySelector('.bili-video-card__title a');
                    const cardTags = CardDom.extractRawCardTags(card);
                    const mediaTags = [...new Set(cardTags)];
                    const subtitle = row.querySelector('.bili-video-card__subtitle .bili-video-card__text span, .info__bottom a.subtitle .text')?.textContent?.trim() || '';
                    const mediaType = cardTags[0] || (ident.type === 'live' ? '直播' : ident.type === 'bangumi' ? '番剧' : '视频');
                    const progressEl = card.querySelector('.bili-cover-card__progress');
                    const dateEl = row.querySelector('.bili-video-card__corner span, .info__bottom .meta.corner');
                    const durationEl = card.querySelector('.bili-cover-card__stat span');

                    const title = titleEl?.getAttribute('title') || titleEl?.textContent?.trim() || null;
                    const authorName = ident.type === 'bangumi' ? '' : CardDom.extractAuthorFromCard(row);

                    // 封面（5.16.0）：官方历史卡片本来就带封面图，顺手取下来，不必再请求接口。
                    // 读不到就是空串，写入时不会给记录加这个字段。
                    let pic = '';
                    if (CONFIG.COVER_RECORD) {
                        try {
                            const coverImg = card.querySelector('.bili-cover-card__image img, .bili-video-card__image img, img');
                            if (coverImg) pic = normalizeCoverUrl(coverImg.currentSrc || coverImg.src);
                        } catch (_) { /* 卡片结构异常时留空 */ }
                    }

                    let progress = '0%';
                    if (progressEl) {
                        const style = progressEl.getAttribute('style') || '';
                        const pMatch = style.match(/(?:--bili-cover-card-)?progress-value:\s*([\d.]+%)/i);
                        if (pMatch) progress = pMatch[1];
                        else {
                            const computedProgress = getComputedStyle(progressEl).getPropertyValue('--bili-cover-card-progress-value').trim();
                            if (/^[\d.]+%$/.test(computedProgress)) progress = computedProgress;
                        }
                    }

                    let posSec = null;
                    if (durationEl) {
                        const durationText = durationEl.textContent.trim();
                        const timeToSeconds = value => {
                            const raw = String(value || '').trim();
                            if (!raw) return null;
                            const parts = raw.split(':').map(Number);
                            if (!parts.length || parts.some(n => !Number.isFinite(n))) return null;
                            if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
                            if (parts.length === 2) return parts[0] * 60 + parts[1];
                            return parts[0];
                        };
                        const timeParts = durationText.split('/');
                        if (timeParts.length === 2) {
                            const currentSec = timeToSeconds(timeParts[0]);
                            const durationSec = timeToSeconds(timeParts[1]);
                            if (currentSec !== null && durationSec !== null && durationSec >= 0) {
                                posSec = currentSec;
                                if (currentSec === 0 && parseFloat(progress) > 0 && durationSec > 0) {
                                    posSec = Math.floor(durationSec * parseFloat(progress) / 100);
                                }
                            }
                        }
                    }

                    const dateText = dateEl?.textContent?.trim() || '';
                    return { ident, title, mediaTags, subtitle, mediaType, progress, posSec, dateText, authorName, seasonId, pic };
                } catch (e) {
                    console.warn(TAG, 'extractCardData 单卡失败：', e);
                    return null;
                }
            };

            const collectAllCardData = async () => {
                const seen = new Map();

                const collectCurrent = (label) => {
                    const cards = Array.from(document.querySelectorAll('.history-card__main .bili-video-card'));
                    let added = 0;
                    cards.forEach(card => {
                        const data = extractCardData(card);
                        if (!data) return;
                        // 同一 key + 同一 dateText 视为同一张卡片（避免 DOM 抖动重复）
                        const cardId = `${data.ident.key}|${data.dateText}`;
                        if (!seen.has(cardId)) {
                            seen.set(cardId, data);
                            added++;
                        }
                    });
                    console.log(`${TAG} [采集] ${label}：DOM 卡片 ${cards.length}，本轮新增 ${added}，累计 ${seen.size}`);
                    return cards.length;
                };

                if (silent) {
                    collectCurrent('自动同步-仅当前DOM');
                    return Array.from(seen.values());
                }

                let lastCardCount = 0;
                let lastScrollHeight = 0;
                let page = 0;
                let stableRounds = 0;

                while (page < MAX_SCROLL_PAGES) {
                    const cardCount = collectCurrent(`第 ${page + 1} 轮`);

                    const scrollHeight = document.documentElement.scrollHeight;
                    const scrollTop = window.scrollY || document.documentElement.scrollTop || 0;
                    const clientHeight = window.innerHeight;
                    const atBottom = scrollTop + clientHeight >= scrollHeight - 10;

                    console.log(`${TAG} [滚动状态] scrollH=${scrollHeight} clientH=${clientHeight} scrollTop=${scrollTop} atBottom=${atBottom} cards=${cardCount} 累计=${seen.size}`);

                    const noChange = cardCount === lastCardCount && scrollHeight === lastScrollHeight;
                    if (noChange && atBottom) {
                        stableRounds++;
                        if (stableRounds >= 2) {
                            console.log(`${TAG} [停止] 连续两轮无变化且到底，退出滚动`);
                            break;
                        }
                    } else {
                        stableRounds = 0;
                    }
                    lastCardCount = cardCount;
                    lastScrollHeight = scrollHeight;
                    page++;

                    // 从当前视口分段向下滚动，而不是每轮直接跳到页面底部。
                    // 本次结束后保留实际滚动位置；再次手动同步时从当前位置继续。
                    const step = Math.max(400, Math.floor(clientHeight * 0.8));
                    const nextTop = Math.min(scrollTop + step, Math.max(0, scrollHeight - clientHeight));
                    if (nextTop > scrollTop) window.scrollTo(0, nextTop);
                    await new Promise(resolve => setTimeout(resolve, SCROLL_WAIT_MS));
                }

                collectCurrent('滚动结束');
                const list = Array.from(seen.values());
                console.log(`${TAG} [采集完成] 共 ${list.length} 条`);
                return list;
            };

            const cardDataList = await collectAllCardData();
            if (cardDataList.length === 0) {
                console.warn(`${TAG} 采集结果为空，不写 GM`);
                if (!silent) alert('未找到可同步的历史卡片，请确保页面已加载');
                return { scanned: 0, added: 0, updated: 0, skipped: 0 };
            }

            let addCount = 0;
            let updateCount = 0;
            let skipCount = 0;
            // 跳过按原因拆开计数：后面两类属于真问题，必须能和“本来就没变化”区分开。
            let skipNoChange = 0;
            let skipTimeParse = 0;
            let skipWriteFailed = 0;
            // 整季卡片本地没有对应季容器：设计上主动跳过（不新建空季），不是故障，
            // 单独计数、不写 E6002，避免把 50 条运行日志环刷满并掩盖真问题。
            let skipSeasonNoContainer = 0;
            let errorCount = 0;
            let bangumiTouched = false;
            // 每条失败的明细（键 + 原因 + 阶段），既进运行日志也带回给调用方显示。
            const failures = [];
            // 本次同步“新增 + 更新”的明细：只写 sessionStorage，刷新页面即消失。
            // 更新按原因分三类，方便看出这条到底是真新看、还是只补了元数据。
            const syncChanges = [];
            const recordSyncChange = (key, kind, detail = '') => {
                syncChanges.push({
                    key: String(key || ''),
                    kind: String(kind || ''),
                    detail: String(detail || ''),
                    at: TimeTool.now()
                });
            };
            // 一次同步可能有几十条同类失败；日志环只有 50 条，逐条写会把别的诊断记录挤掉，
            // 所以只逐条记前 12 条，其余在结束时写一条汇总。
            const SYNC_FAILURE_LOG_LIMIT = 12;
            const recordSyncFailure = (key, reason, stage = '') => {
                const text = String(reason || '未知原因');
                failures.push({ key: String(key || ''), reason: text, stage: String(stage || '') });
                if (failures.length > SYNC_FAILURE_LOG_LIMIT) return;
                reportError('E6002', `${key || '未知键'}｜${text}${stage ? `｜${stage}` : ''}`, {
                    where: 'syncOfficial',
                    silent: true
                });
            };
            // 官方卡片的进度条偶尔会吐出越界值（整季卡片把“已看集数/总集数”也写进同一条进度样式，
            // 能算出 1893% 这种数）。历史页会照原样显示，所以统一截到 0–100 再用。
            const clampProgressText = value => {
                const num = Number(String(value || '').replace(/[%％]/g, ''));
                if (!Number.isFinite(num)) return '0%';
                const clamped = Math.min(100, Math.max(0, num));
                return `${Math.round(clamped * 100) / 100}%`;
            };
            const nowTs = TimeTool.now();

            for (const data of cardDataList) {
                let bvid = data.ident.key;
                try {
                    const { ident, title, mediaTags, subtitle, mediaType, progress: rawProgress, posSec, dateText, authorName, seasonId: detectedSeasonId, pic: cardPic } = data;
                    const progress = clampProgressText(rawProgress);
                    const key = ident.key;
                    bvid = key;
                    const existingSyncEntry = RecordStore.readSyncRecord(key);
                    // readSyncRecord 对 ep 返回的 bv 是 ep 本身；整季容器键实际在 seasonKey。
                    let seasonId = Number(detectedSeasonId)
                        || (RecordKey.isSeasonKey(existingSyncEntry?.seasonKey) ? Number(String(existingSyncEntry.seasonKey).replace(/^ss/i, '')) : 0)
                        || (RecordKey.isSeasonKey(existingSyncEntry?.bv) ? Number(String(existingSyncEntry.bv).replace(/^ss/i, '')) : 0);
                    // 官方历史页不在当前 ep 播放页，DOM 无法直接解析所属季时按该 ep 单独查官方接口。
                    if (ident.type === 'bangumi' && RecordKey.isEpisodeKey(key) && seasonId < 1000) {
                        seasonId = Number(await PageData._requestEpisodeSeasonId(key)) || 0;
                    }

                    const parsedOfficialTime = TimeTool.parseWatchTime(dateText, nowTs);
                    if (!parsedOfficialTime.valid || !parsedOfficialTime.ts) {
                        skipCount++;
                        skipTimeParse++;
                        recordSyncFailure(key, '观看时间无法解析', `原文="${dateText}"`);
                        console.warn(`${TAG} [写入] 时间解析失败跳过：${key} 原文="${dateText}"`);
                        continue;
                    }
                    const officialTs = parsedOfficialTime.ts;
                    const watchTimeStr = TimeTool.formatTimestamp(officialTs);
                    const isCompleted = progress === '100%';

                    // ── 整季（ss）卡片：官方只给了“看了这一季”，没有 ep 身份 ──
                    // 这类事实不能进 parts（会占用第 1 集或造出一条假分集），
                    // 也不能拿分集字段做变更比对（分集根本没存 mediaSubtitle/mediaTags，
                    // 逐次比对永远不相等，会每轮都报“仅元数据变化”并白写一次盘）。
                    // 处理方式：先在整季已有快照里找同一次观看，命中即跳过；没命中才并进整季聚合。
                    if (ident.type === 'bangumi' && RecordKey.isSeasonKey(key)) {
                        const seasonAgg = RecordStore.readSeasonAggregate(key);
                        if (!seasonAgg) {
                            skipCount++;
                            skipSeasonNoContainer++;
                            console.info(`${TAG} [写入] 整季卡片 ${key} 本地无季容器，按设计跳过；title=${title || ''}`);
                            continue;
                        }
                        const withinMinute = seasonAgg.snapshots
                            .filter(snap => minuteKeyOf(snap.ts) === minuteKeyOf(officialTs))
                            .sort((a, b) => Math.abs(Number(a.ts || 0) - officialTs) - Math.abs(Number(b.ts || 0) - officialTs));
                        if (withinMinute.length) {
                            // 这一季的某集已经记过同一分钟的观看，整季卡片只是同一件事的另一种表达。
                            skipCount++;
                            skipNoChange++;
                            continue;
                        }
                        const seasonRecord = {
                            title: title || seasonAgg.container.title || '',
                            ...(cardPic && !seasonAgg.container.pic ? { pic: cardPic } : {}),
                            lastTs: officialTs,
                            lastProgress: progress,
                            watchCount: 1,
                            hasReachedWatchThreshold: isCompleted || (Number.isFinite(posSec) && posSec !== null && posSec >= CONFIG.SHORT_WATCH_MAX_POS_SEC),
                            officialHistorySeen: true,
                            mediaType,
                            snapshots: [{
                                ts: officialTs,
                                pos: posSec,
                                progress,
                                watchTimeStr,
                                source: 'official',
                                ...(isCompleted ? { completed: true } : {})
                            }]
                        };
                        const plan = RecordStore.upsertSeasonAggregate(key, seasonRecord);
                        if (!plan || !plan.changed) {
                            skipCount++;
                            skipNoChange++;
                            continue;
                        }
                        try {
                            const saved = await RecordStore.setCommitted(plan.key, plan.container);
                            if (saved === null || saved === undefined) {
                                skipCount++;
                                skipWriteFailed++;
                                recordSyncFailure(key, '整季聚合写入未提交（回读校验未通过）', 'seasonAggregate');
                                continue;
                            }
                        } catch (e) {
                            skipCount++;
                            skipWriteFailed++;
                            recordSyncFailure(key, e?.message || String(e || '整季聚合写入异常'), 'seasonAggregate');
                            continue;
                        }
                        addCount++;
                        recordSyncChange(key, '整季新观看', `${watchTimeStr} · ${progress}（整季卡片，无分集信息）`);
                        console.log(`${TAG} [写入] 整季聚合新增观看 ${key} | ${watchTimeStr} | ${progress}`);
                        bangumiTouched = true;
                        continue;
                    }

                    let localRecord = existingSyncEntry?.flat || null;
                    if (localRecord && !Array.isArray(localRecord.snapshots)) localRecord.snapshots = [];
                    if (localRecord && !Number.isFinite(Number(localRecord.watchCount))) localRecord.watchCount = localRecord.snapshots.length;

                    if (!localRecord || typeof localRecord !== 'object') {
                        // 首次创建：直接用官方卡片信息，watchCount=1；分P键经 upsertRecord 归入合集容器。
                        const writeSucceeded = await RecordStore.upsertRecordCommitted(key, {
                            title,
                            collectionTitle: '',
                            titleSource: 'official',
                            lastTs: officialTs,
                            lastProgress: progress,
                            watchCount: 1,
                            snapshots: [{
                                ts: officialTs,
                                pos: posSec,
                                progress,
                                watchTimeStr,
                                source: 'official',
                                ...(isCompleted ? { completed: true } : {})
                            }],
                            hasReachedWatchThreshold: isCompleted || (Number.isFinite(posSec) && posSec !== null && posSec >= CONFIG.SHORT_WATCH_MAX_POS_SEC),
                            officialHistorySeen: true,
                            authorName,
                            mediaType: mediaType || '视频',
                            mediaSubtitle: subtitle,
                            mediaTags,
                            schemaVersion: 2,
                            ...(cardPic ? { pic: cardPic } : {})
                        }, ident.type === 'bangumi' && RecordKey.isEpisodeKey(ident.key) && seasonId
                            ? { episodeKey: ident.key, seasonKey: `ss${seasonId}`, seasonId, partTitle: title || '' }
                            : {});
                        if (writeSucceeded !== true) {
                            skipCount++;
                            skipWriteFailed++;
                            recordSyncFailure(key, '新增记录写入未提交（回读校验未通过）', `seasonId=${seasonId || 0}`);
                            console.warn(`${TAG} [写入] 新增记录未实际写入，已计入跳过：${key}，seasonId=${seasonId || 0}`);
                            continue;
                        }
                        addCount++;
                        recordSyncChange(key, '新增', `${watchTimeStr} · ${progress}`);
                        console.log(`${TAG} [写入] 新增 ${key} | ${watchTimeStr} | ${progress}`);
                        if (ident.type === 'bangumi') bangumiTouched = true;
                    } else {
                        // ── 更新已有记录是否为同一次观看的判 ──
                        //
                        // 用户反馈的 bug：一个视频挂着持续播放时，B 站官方历史卡片的
                        // "观看时间 + 进度"会随播放一直往前变，每次同步都被当成新一次观看，
                        // watchCount 不断 +1，产生大量重复计数。
                        // 根因：旧规则"同分钟 + 同进度才算同一次观看"有两个漏洞——
                        //   ① 同一分钟内进度本来就会变（5 秒轮询、拖动进度条），
                        //      同分钟不同进度被误判成新观看；
                        //   ② 跨分钟但仍在同一次播放中（挂着刷剧），
                        //      分钟变了、进度涨了，也被误判成新观看。
                        // 新规则（按优先级）：
                        //   A. 本地已有【同一分钟】的快照 → 同一次观看：覆盖更新，不累加；
                        //   B. 最新快照与本次构成【连续播放】（见 _isContinuousView：
                        //      时间间隔在阈值内、且进度向前推进）→ 同一次观看：
                        //      只把最新快照的时间/进度往前滚，不累加；
                        //   C. 其他 → 才是真正的新一次观看：新建快照，watchCount++。
                        const officialMinute = minuteKeyOf(officialTs);
                        const officialProgressNum = parseFloat(progress) || 0;
                        const latestSnap = localRecord.snapshots.reduce(
                            (best, s) => (!best || Number(s.ts || 0) > Number(best.ts || 0)) ? s : best,
                            null
                        );
                        const sameMinuteSnap = CONFIG.CONTINUOUS_DEDUP_MODE !== 'progress'
                            ? localRecord.snapshots.find(snap =>
                                Number(snap.ts) > 0 && minuteKeyOf(snap.ts) === officialMinute
                                && this._isContinuousView(snap, officialTs, officialProgressNum))
                            : null;
                        // 本地快照精确到秒，官方历史时间精度较低；只有当前判定模式允许时间条件，
                        // 且进度差也满足当前模式时，才使用 ±60 秒精度窗口避免跨来源重复。
                        const nearbyLocalSnap = CONFIG.CONTINUOUS_DEDUP_MODE !== 'progress'
                            ? localRecord.snapshots.find(snap => {
                                const localTs = Number(snap && snap.ts || 0);
                                return localTs > 0 && Math.abs(localTs - officialTs) <= 60 * 1000
                                    && this._isContinuousView(snap, officialTs, officialProgressNum);
                            })
                            : null;

                        let snapshotChanged = false;
                        let isNewView = false;
                        const matchedByTimePrecision = !!nearbyLocalSnap;

                        if (matchedByTimePrecision) {
                            // 精确本地记录优先：跳过官方快照写入，继续沿用原有元数据判断。
                        } else if (sameMinuteSnap) {
                            // A. 同一次观看（同一分钟）：用官方卡片的最新内容覆盖
                            sameMinuteSnap.ts = officialTs;
                            sameMinuteSnap.pos = posSec;
                            sameMinuteSnap.progress = progress;
                            sameMinuteSnap.watchTimeStr = watchTimeStr;
                            sameMinuteSnap.source = 'official';
                            if (isCompleted) sameMinuteSnap.completed = true;
                            snapshotChanged = true;
                        } else if (latestSnap && this._isContinuousView(latestSnap, officialTs, officialProgressNum)) {
                            // B. 同一次观看（挂着持续播放，分钟已跨但播放未中断）：
                            //    只把最新快照往前滚，不新增快照、不累加次数
                            latestSnap.ts = officialTs;
                            latestSnap.pos = posSec;
                            latestSnap.progress = progress;
                            latestSnap.watchTimeStr = watchTimeStr;
                            latestSnap.source = 'official';
                            if (isCompleted) latestSnap.completed = true;
                            snapshotChanged = true;
                        } else {
                            // C. 真正的新一次观看
                            RecordNormalizer.appendSnapshot(localRecord, {
                                ts: officialTs, pos: posSec, progress, watchTimeStr,
                                source: 'official',
                                ...(isCompleted ? { completed: true } : {})
                            });
                            localRecord.watchCount = Math.max(1, (Number(localRecord.watchCount) || 0) + 1);
                            snapshotChanged = true;
                            isNewView = true;
                        }

                        localRecord.officialHistorySeen = true;
                        if (isCompleted) localRecord.hasReachedWatchThreshold = true;
                        if (Number.isFinite(posSec) && posSec !== null && posSec >= CONFIG.SHORT_WATCH_MAX_POS_SEC) {
                            localRecord.hasReachedWatchThreshold = true;
                        }
                        // 命中 ±60 秒的本地精确快照时，官方时间不再覆盖记录级时间/进度。
                        if (!matchedByTimePrecision && officialTs >= Number(localRecord.lastTs || 0)) {
                            localRecord.lastTs = officialTs;
                            localRecord.lastProgress = progress;
                        }
                        const incomingAuthor = String(authorName || '').trim();
                        const authorChanged = !!incomingAuthor && incomingAuthor !== String(localRecord.authorName || '').trim();
                        let titleMetadataChanged = false;
                        if (title) {
                            if (!String(localRecord.title || '').trim()) {
                                // 记录没有标题时，官方标题只作为暂时补全，并标记来源。
                                localRecord.title = title;
                                localRecord.titleSource = 'official';
                                titleMetadataChanged = true;
                            } else if (title !== localRecord.title) {
                                // 官方历史标题来源不稳定，可能是合集名也可能是视频名；不据此覆盖具体标题或合集主名称。
                                // 合集主名称只由播放页合集框的 title 属性写入。
                            }
                        }
                        // 分集记录的 flat 只来自 ss 容器里的 part，part 不保存 mediaType/mediaSubtitle/mediaTags，
                        // 拿官方卡片这三项跟它比永远不相等（每次同步都会判成“仅元数据变化”并白写盘）。
                        // 所以分集记录只把“标题补全”和“作者变化”算作变更。
                        const isEpisodeRecord = ident.type === 'bangumi' && RecordKey.isEpisodeKey(key);
                        const metadataChanged = titleMetadataChanged || authorChanged
                        || (!isEpisodeRecord && (
                            mediaType !== (localRecord.mediaType || '')
                            || subtitle !== (localRecord.mediaSubtitle || '')
                            || JSON.stringify(mediaTags) !== JSON.stringify(localRecord.mediaTags || [])
                        ));
                        localRecord.mediaType = mediaType || '视频';
                        localRecord.mediaSubtitle = subtitle;
                        localRecord.mediaTags = mediaTags;
                        CardDom.mergeAuthorMetadata(localRecord, authorName);

                        if (!snapshotChanged && !metadataChanged && !isNewView) {
                            skipCount++;
                            skipNoChange++;
                            continue;
                        }

                        // 写入前统一走一次去重，防止历史遗留的重复快照继续存在
                        localRecord.snapshots = RecordNormalizer.keepSnapshotsWithinLimit(localRecord.snapshots);
                        // 封面：只在还没有封面时补，避免每次同步都判定成“元数据变化”而白写一次盘。
                        if (cardPic && !localRecord.pic) localRecord.pic = cardPic;

                        const writeSucceeded = await RecordStore.upsertRecordCommitted(key, localRecord, ident.type === 'bangumi' && RecordKey.isEpisodeKey(ident.key) && seasonId
                            ? { episodeKey: ident.key, seasonKey: `ss${seasonId}`, seasonId, partTitle: title || '' }
                            : {});
                        if (writeSucceeded !== true) {
                            skipCount++;
                            skipWriteFailed++;
                            recordSyncFailure(key, '更新记录写入未提交（回读校验未通过）', `seasonId=${seasonId || 0}`);
                            console.warn(`${TAG} [写入] 更新记录未实际写入，已计入跳过：${key}，seasonId=${seasonId || 0}`);
                            continue;
                        }
                        updateCount++;
                        // 更新原因写进临时明细：新观看 / 同一次观看覆盖 / 仅元数据变化。
                        recordSyncChange(key, isNewView
                            ? '新观看'
                            : (matchedByTimePrecision ? '仅元数据变化' : '同一次观看覆盖'),
                        `${watchTimeStr} · ${progress}`);
                        console.log(`${TAG} [写入] ${isNewView ? '计为新观看' : '更新已有官方记录'} ${key} | ${watchTimeStr} | ${progress}`);
                        if (ident.type === 'bangumi') bangumiTouched = true;
                    }
                } catch (e) {
                    errorCount++;
                    recordSyncFailure(bvid, e?.message || String(e || '未知异常'), '写入异常');
                    console.error(`${TAG} [写入] 单条失败 ${bvid}：`, e);
                }
            }

            const summary = {
                scanned: cardDataList.length,
                added: addCount,
                updated: updateCount,
                skipped: skipCount,
                errors: errorCount,
                // 跳过按原因拆开，失败带明细：调用方（历史页 alert / 设置页提示）都能直接显示，
                // 完整清单另有 reportError 写进运行日志，事后可查。
                skip: { noChange: skipNoChange, timeParse: skipTimeParse, writeFailed: skipWriteFailed, seasonNoContainer: skipSeasonNoContainer },
                failures,
                changes: syncChanges
            };
            // 新增/更新明细只留一份临时副本：页面刷新即消失，不进油猴存储、不参与任何判定。
            SyncChangeTrace.write({
                scanned: cardDataList.length,
                added: addCount,
                updated: updateCount,
                items: syncChanges
            });
            if (failures.length > SYNC_FAILURE_LOG_LIMIT) {
                reportError('E6002', `本次同步共 ${failures.length} 条失败，这里只保留前 ${SYNC_FAILURE_LOG_LIMIT} 条明细；其余请在历史页同步提示里查看`, {
                    where: 'syncOfficial',
                    silent: true
                });
            }
            console.log(`${TAG} ===== 同步汇总 =====`, summary);
            console.log(`${TAG} 实际写入 GM：${addCount + updateCount} 条`);

            HistoryViewIndex.reset();
            RecordStore.clearIndex();

            if (!silent) {
                const syncTimes = cardDataList
                .map(item => TimeTool.parseWatchTime(item.dateText, nowTs))
                .filter(item => item && item.valid && Number(item.ts) > 0)
                .map(item => Number(item.ts));
                const minSyncTs = syncTimes.length ? Math.min(...syncTimes) : 0;
                const maxSyncTs = syncTimes.length ? Math.max(...syncTimes) : 0;
                const rangeText = minSyncTs && maxSyncTs
                ? `${TimeTool.formatTimestamp(minSyncTs)} 至 ${TimeTool.formatTimestamp(maxSyncTs)}`
                : '无法从本次历史卡片中解析';
                // 失败与跳过都要能看到“是哪几条、为什么”，不能只有一个数字。
                const detailLines = failures.slice(0, 10)
                    .map(item => `${item.key}｜${item.reason}${item.stage ? `（${item.stage}）` : ''}`);
                const detailText = detailLines.length
                    ? `\n\n失败明细（前 ${detailLines.length} 条${failures.length > detailLines.length ? `，共 ${failures.length} 条` : ''}）：\n${detailLines.join('\n')}` +
                        (failures.length > detailLines.length
                            ? `\n另有 ${failures.length - detailLines.length} 条，完整清单见 设置 → 运行日志（可一键复制）`
                            : '\n完整清单已写入 设置 → 运行日志')
                    : '';
                alert(
                    `同步完成\n\n` +
                    `扫描：${cardDataList.length} 条\n` +
                    `新增：${addCount} 条\n` +
                    `更新：${updateCount} 条\n` +
                    `跳过：${skipCount} 条（无变化 ${skipNoChange}，时间无法解析 ${skipTimeParse}，写入未提交 ${skipWriteFailed}，无对应季容器 ${skipSeasonNoContainer}）\n` +
                    `失败：${errorCount} 条\n\n` +
                    `本次内容时间范围：${rangeText}\n` +
                    `索引更新时间：${TimeTool.formatTimestamp(TimeTool.now())}` +
                    detailText
                );
            }
            if (bangumiTouched) {
                try {
                    await StorageApi.mergeEpIntoSeason({ silent: true });
                } catch (err) {
                    // 归并失败会让番剧分集留在独立 ep 记录里（表现为“番剧没进合集”），必须可事后定位。
                    reportError('E1102', String(err && err.message || err), { where: 'mergeEpIntoSeason', silent: true });
                    console.warn(`${TAG} 自动归并 ep 到 ss 失败：`, err);
                }
            }

            // 首次读到官方历史页前 N 张卡片后固定 official 候选；之后仍照常扫描并写本地历史，
            // 但页面未整页刷新前不再用后续 DOM 扫描结果替换这批 official 候选。
            HistoryViewIndex.pinOfficialSnapshotsFromHistoryCards(cardDataList, nowTs);

            const listDom = document.getElementById('bvh-hp-list');
            if (listDom) {
                HistoryListRenderer.renderInto(listDom, document.getElementById('bvh-hp-search')?.value || '', 'history-page');
            }

            return summary;
        },

        // 时间/进度差值的统一判定；播放页写入也调用同一规则，避免不同入口各算各的。
        _isContinuousView(lastSnap, newTs, newProgressNum) {
            return isDuplicateWatchBySettings(lastSnap, newTs, newProgressNum);
        }
    };

    try {
        window.__BVH_SYNC__ = OfficialHistorySync;
    } catch (e) { /* 忽略 */ }

    // ── 播放记录器：播放器事件 + MutationObserver + 5 秒轮询，持续写入当前观看快照 ──
    // 【模块 M21 · 采集层：普通视频与番剧播放页自动采集】
    // 在播放页面识别当前视频/分集，按配置间隔采集播放位置、进度和观看时间，并在完成播放时记录完成快照。
    // 采集结果写入统一记录存储；页面切换、播放器重建及番剧身份变化时，需要避免把旧播放器状态写给新视频。
    const Router = (() => {
        const subscribers = new Set();
        let installed = false;
        let pollTimer = null;
        const currentRoute = () => {
            const url = new URL(location.href);
            return `${url.origin}${url.pathname}${url.search}`;
        };
        let lastUrl = currentRoute();
        const notify = () => {
            const url = currentRoute();
            if (url === lastUrl) return;
            const previousUrl = lastUrl;
            lastUrl = url;
            for (const subscriber of [...subscribers]) {
                if (!subscribers.has(subscriber)) continue;
                try { subscriber(url, previousUrl); }
                catch (error) { console.error(`${TAG} [路由调度]`, error); }
            }
        };
        const install = () => {
            if (installed) return;
            installed = true;
            lastUrl = currentRoute();
            for (const method of ['pushState', 'replaceState']) {
                const original = history[method];
                history[method] = function (...args) {
                    const result = Reflect.apply(original, this, args);
                    notify();
                    return result;
                };
            }
            window.addEventListener('popstate', notify);
            window.addEventListener('hashchange', notify);
        };
        return {
            subscribe(subscriber) {
                install();
                subscribers.add(subscriber);
                if (pollTimer === null) pollTimer = setInterval(notify, Math.max(250, Number(CONFIG.RECORD_INTERVAL) || 5000));
                return () => {
                    subscribers.delete(subscriber);
                    if (!subscribers.size && pollTimer !== null) {
                        clearInterval(pollTimer);
                        pollTimer = null;
                    }
                };
            },
            currentRoute
        };
    })();

    const PageRecorderController = (() => {
        let started = false;
        let unsubscribe = null;
        let cleanupRecorder = null;
        let startTimer = null;
        const stopRecorder = (reason = 'switch') => {
            if (startTimer !== null) clearTimeout(startTimer);
            startTimer = null;
            const cleanup = cleanupRecorder;
            cleanupRecorder = null;
            if (cleanup) cleanup(reason);
        };
        const activate = ({ skipInitialCycle = false } = {}) => {
            const url = new URL(location.href);
            try { PlaybackUI.render(); }
            catch (error) { console.error(`${TAG} [播放悬浮窗] 创建失败：`, error); }
            if (url.hostname === 'live.bilibili.com') {
                cleanupRecorder = startLiveRecorder();
            } else if (url.hostname === 'www.bilibili.com'
                && /^\/(?:video\/|bangumi\/play\/)/.test(url.pathname)) {
                cleanupRecorder = startPlaybackRecorder({ skipInitialCycle });
            }
        };
        const onRoute = () => {
            stopRecorder('switch');
            // 让站点先完成本轮路由更新；连续跳转只启动最后一个页面。
            startTimer = setTimeout(() => {
                startTimer = null;
                activate({ skipInitialCycle: true });
            }, 300);
        };
        const suspend = () => {
            stopRecorder('exit');
            if (unsubscribe) unsubscribe();
            unsubscribe = null;
        };
        const resume = () => {
            if (unsubscribe) return;
            unsubscribe = Router.subscribe(onRoute);
            activate();
        };
        return {
            start() {
                if (started) return;
                started = true;
                window.addEventListener('pagehide', suspend);
                window.addEventListener('pageshow', resume);
                resume();
            },
            stop() {
                suspend();
                window.removeEventListener('pagehide', suspend);
                window.removeEventListener('pageshow', resume);
                started = false;
            }
        };
    })();

    function startPlaybackRecorder({ skipInitialCycle = false } = {}) {
        let disposed = false;
        const recorderUrl = Router.currentRoute();
        const requests = new AbortController();
        const isActive = () => !disposed && Router.currentRoute() === recorderUrl;
        let recordTimer = null;
        let activeRecordKey = null;
        let hasSavedSnapshotThisSession = false;
        let endingWasVisible = false;
        let lastEndingSavedKey = null;
        let lastVideoElement = null;
        let warnedMissingMedia = false;
        // 每个视频首次成功写入记录后最多刷新一次浮窗，不能在 timeupdate 高频循环中反复 render。
        let playbackFloatRefreshedAfterSave = false;

        let sessionId = 0;
        const resetForVideo = key => {
            sessionId++;
            activeRecordKey = key;
            playbackFloatRefreshedAfterSave = false;
            hasSavedSnapshotThisSession = false;
            endingWasVisible = false;
            lastEndingSavedKey = null;
        };

        // 只返回真正具有 HTMLMediaElement 播放属性的对象。
        // 部分新版播放器把 video 放在 bwp-video 的 shadowRoot 中；直接把 bwp-video
        // 自定义元素当 video 使用时，duration/currentTime 可能是 undefined，记录循环会提前退出。
        const getPlayableMediaElement = () => {
            const candidates = [
                document.querySelector('.bpx-player-video-wrap video'),
                document.querySelector('.bpx-player-container video'),
                document.querySelector('.bilibili-player-video video'),
                document.querySelector('video')
            ];
            for (const player of document.querySelectorAll('bwp-video')) {
                candidates.push(
                    player.shadowRoot?.querySelector('video'),
                    player.querySelector?.('video'),
                    player.video,
                    player.$refs?.video
                );
                if (typeof player.currentTime === 'number'
                    && typeof player.duration === 'number'
                    && typeof player.addEventListener === 'function') {
                    candidates.push(player);
                }
            }
            return candidates.find(candidate =>
                candidate
                && typeof candidate.currentTime === 'number'
                && typeof candidate.duration === 'number'
                && typeof candidate.addEventListener === 'function'
            ) || null;
        };

        const getCurrentContext = () => {
            const parsed = RecordKey.parse(window.location.href);
            const isVideoPage = window.location.pathname.includes('/video/');
            const isBangumiPage = window.location.pathname.includes('/bangumi/play/');
            if (!parsed || (!isVideoPage && !isBangumiPage)) return null;
            const video = getPlayableMediaElement();
            if (!video) {
                // 只在视频/番剧播放页提示一次，避免静默跳过导致“完全没有记录”却无从定位。
                if (!warnedMissingMedia) {
                    warnedMissingMedia = true;
                    console.warn(`${TAG} [播放记录诊断] 未找到可读取 currentTime/duration 的 video 元素，当前页面暂时无法记录观看进度。`, {
                        url: window.location.href,
                        videoCount: document.querySelectorAll('video').length,
                        bwpVideoCount: document.querySelectorAll('bwp-video').length,
                        bpxVideoCount: document.querySelectorAll('.bpx-player-video-wrap video, .bpx-player-container video').length
                    });
                }
                return null;
            }
            warnedMissingMedia = false;

            let key = parsed.key;
            let seasonId = null;
            let seasonKey = '';
            let episodeKey = RecordKey.isEpisodeKey(parsed.key) ? parsed.key.toLowerCase() : '';
            if (isBangumiPage) {
                // ss 地址是整季身份的最终来源；ep 地址则必须由当前分集面板或对应 SSR 数据确认归属。
                const sid = RecordKey.isSeasonKey(parsed.key)
                    ? Number(parsed.key.replace(/^ss/i, '')) || 0
                    : PageData.resolveBangumiSeasonId();
                if (sid >= 1000) {
                    seasonId = sid;
                    seasonKey = `ss${sid}`;
                }

                // ss 是整季入口，不是正在观看的分集身份。只有能从当前选中项明确解析出 ep，
                // 才把播放记录写到 ep 对应的 ss.parts[]；无法确认当前集时不写 ss 记录。
                if (RecordKey.isSeasonKey(parsed.key)) {
                    const episodeLinks = Array.from(document.querySelectorAll(
                        '.SectionPanel_panel__rImmk a[href*="/bangumi/play/ep"], a[href*="/bangumi/play/ep"]'
                    ));
                    const isActiveEpisodeLink = link => {
                        const item = link.closest(
                            '.EpisodeVirtualList_listItem__QZXPZ, .EpisodeVirtualList_numberItem__GLWgO, [aria-current="page"], [data-state="active"]'
                        ) || link.parentElement;
                        if (!item) return false;
                        if (link.getAttribute('aria-current') === 'page' || item.getAttribute('aria-current') === 'page') return true;
                        if (item.getAttribute('data-state') === 'active') return true;
                        if (item.classList.contains('active') || item.classList.contains('EpisodeVirtualList_activeNumber__Sm49O')) return true;
                        return !!item.querySelector('.EpisodeVirtualList_activeNumber__Sm49O, [aria-current="page"], [data-state="active"]');
                    };
                    const activeLink = episodeLinks.find(isActiveEpisodeLink);
                    const activeHref = activeLink?.getAttribute('href') || '';
                    const activeEpMatch = activeHref.match(/\/bangumi\/play\/(ep\d+)/i);
                    episodeKey = activeEpMatch ? activeEpMatch[1].toLowerCase() : '';
                    if (!episodeKey) {
                        // 部分页面将“当前集”标记放在集数节点而不是链接自身，沿当前标记的父节点找真实 ep 链接。
                        const activeMarker = document.querySelector(
                            '.SectionPanel_panel__rImmk .EpisodeVirtualList_activeNumber__Sm49O, .SectionPanel_panel__rImmk .EpisodeVirtualList_numberItem__GLWgO[aria-current="page"], .SectionPanel_panel__rImmk .EpisodeVirtualList_listItem__QZXPZ[aria-current="page"]'
                        );
                        const markerItem = activeMarker?.closest(
                            '.EpisodeVirtualList_listItem__QZXPZ, .EpisodeVirtualList_numberItem__GLWgO, li, a'
                        ) || activeMarker?.parentElement;
                        const markerHref = markerItem?.matches?.('a[href*="/bangumi/play/ep"]')
                            ? markerItem.getAttribute('href')
                            : markerItem?.querySelector?.('a[href*="/bangumi/play/ep"]')?.getAttribute('href') || '';
                        const markerMatch = markerHref.match(/\/bangumi\/play\/(ep\d+)/i);
                        episodeKey = markerMatch ? markerMatch[1].toLowerCase() : '';
                    }
                    if (!episodeKey) {
                        console.warn(`${TAG} [播放记录诊断] 当前地址为整季 ss，但无法明确识别当前 ep，跳过写入，避免把整季当成一集记录。`, { url: location.href });
                        return null;
                    }
                    key = episodeKey;
                }
            }
            return { ...parsed, key, seasonId, seasonKey, episodeKey, isBangumi: isBangumiPage, video };
        };

        // B站新版合集列表的 .video-pod__item 常常只有 data-key="数字aid"，没有 BV 链接。
        // 旧代码把这个数字当成 BV 读取，结果所有非当前视频的分集都没有 BV，
        // 后续本地记录匹配自然一个都找不到。这是此前“扫描了但没合并”的核心原因。
        const collectionAidBvidCache = new Map();
        const collectionAidResolveTried = new Set();
        let collectionAidResolvePromise = null;
        // 仅在官方 view.pages 明确证明当前 BV 是多P时，才把数字 data-key 行视为同 BV 的分P。
        // 否则数字 key 只是一条列表内部标识，不能把整张跨BV合集错误地映射到当前 BV。
        let videoPagesCacheBv = '';
        let videoPagesCache = null;
        const resolveCollectionAids = () => {
            if (collectionAidResolvePromise) return collectionAidResolvePromise;
            collectionAidResolvePromise = (async () => {
                // 数字 data-key 既非 aid 也非 BV（实测拿它调 view?aid 会查到无关视频造成错配），
                // 不再反查；只直接读取 href 里的 BV，以及当前播放项用地址栏 BV 建立对照。全集以 ugc_season 为准。
                for (const row of document.querySelectorAll('.video-pod .video-pod__item')) {
                    const rawKey = String(row.getAttribute('data-key') || '').trim();
                    const rowHref = row.querySelector('a[href*="/video/BV"]')?.getAttribute('href') || '';
                    const hrefBv = (rowHref.match(/(BV[a-zA-Z0-9]+)/i) || [])[1] || '';
                    if (hrefBv) { collectionAidBvidCache.set(rawKey, hrefBv); continue; }
                    const currentBv = (location.pathname.match(/\/(BV[a-zA-Z0-9]+)(?:\/|$)/i) || [])[1] || '';
                    if (currentBv && (row.classList.contains('active') || row.getAttribute('data-scrolled') === 'true')) {
                        collectionAidBvidCache.set(rawKey, currentBv);
                    }
                }
                return collectionAidBvidCache;
            })().finally(() => { collectionAidResolvePromise = null; });
            return collectionAidResolvePromise;
        };

        // 5.3.0：用当前页 BV 调官方 view 接口读取 ugc_season 合集全集（每集真实 bvid + 集名）。
        // 新版选集 DOM 只给内部数字 data-key（既非 aid 也非 BV），拿它调 view?aid 会查到无关视频造成错配，
        // 因此合集全集一律以官方 ugc_season 为准，数字 data-key 只作列表顺序参考。
        const fetchUgcSeasonEpisodes = async () => {
            const currentBv = (location.pathname.match(/\/(BV[a-zA-Z0-9]+)(?:\/|$)/i) || [])[1] || '';
            if (!currentBv) return null;
            try {
                const response = await fetch(`${location.origin}/x/web-interface/view?bvid=${encodeURIComponent(currentBv)}`, { credentials: 'include', signal: requests.signal });
                if (!response.ok) return null;
                const json = await response.json();
                if (!isActive()) return null;
                const season = json?.data?.ugc_season;
                if (!season || !Array.isArray(season.sections)) return null;
                const episodes = [];
                season.sections.forEach(section => {
                    (section.episodes || []).forEach(ep => {
                        const bvid = String(ep?.bvid || '').trim();
                        if (!/^BV[a-zA-Z0-9]+$/i.test(bvid)) return;
                        episodes.push({
                            bvid,
                            aid: String(ep?.aid || ''),
                            title: String(ep?.title || '').trim(),
                            sectionTitle: String(section?.title || '').trim()
                        });
                    });
                });
                if (!episodes.length) return null;
                return {
                    seasonTitle: String(season.title || '').trim(),
                    seasonId: String(season.season_id || '').trim(),
                    episodes
                };
            } catch (error) {
                if (isActive()) console.warn(`${TAG} [合集扫描] ugc_season 读取失败：`, error);
                return null;
            }
        };

        // 5.3.0：单 BV 多 P 场景——用 view 接口的 pages[]（分P号 + cid + 分P标题），按分P号匹配本地 BV?p=N 记录并回填集名。
        // 这种页面右侧选集/播放器菜单只给数字 cid（既非 aid 也非 BV），DOM 里拿不到 BV，只能靠接口 pages 与顺序号。
        const fetchVideoPages = async () => {
            const currentBv = (location.pathname.match(/\/(BV[a-zA-Z0-9]+)(?:\/|$)/i) || [])[1] || '';
            if (!currentBv) return null;
            try {
                const response = await fetch(`${location.origin}/x/web-interface/view?bvid=${encodeURIComponent(currentBv)}`, { credentials: 'include', signal: requests.signal });
                if (!response.ok) return null;
                const json = await response.json();
                if (!isActive()) return null;
                const pages = json?.data?.pages;
                if (!Array.isArray(pages) || pages.length < 2) return null;
                const result = {
                    bv: currentBv,
                    title: String(json?.data?.title || '').trim(),
                    pages: pages.map(p => ({
                        page: Number(p.page) || 1,
                        cid: String(p.cid || ''),
                        part: String(p.part || '').trim()
                    }))
                };
                videoPagesCacheBv = currentBv;
                videoPagesCache = result;
                return result;
            } catch (error) {
                if (isActive()) console.warn(`${TAG} [合集扫描] video pages 读取失败：`, error);
                return null;
            }
        };

        // 合集元数据只从合集框本身读取；具体视频标题始终按 BV/分 P 读取。
        // 兼容新版列表仅提供数字 aid 的结构：先把 aid 解析为 BV，再与本地记录逐条匹配。
        const getCurrentCollectionInfo = () => {
            const clean = value => { const text = String(value || '').replace(/_哔哩哔哩_bilibili$/, '').replace(/\s+/g, ' ').trim(); return /^(?:undefined|null)$/i.test(text) ? '' : text; };
            const currentBv = (location.pathname.match(/\/(BV[a-zA-Z0-9]+)(?:\/|$)/i) || [])[1] || '';
            const urlPart = Math.max(1, Number(new URLSearchParams(location.search).get('p')) || 1);
            const pods = Array.from(document.querySelectorAll('.video-pod'));
            if (!pods.length) {
                const bangumiMatch = location.pathname.match(/\/bangumi\/play\/(ss|ep)(\d+)/i);
                if (!bangumiMatch) return null;
                const epKey = /^ep/i.test(bangumiMatch[1]) ? `ep${bangumiMatch[2]}` : '';
                // ss 地址优先确定整季；ep 地址由统一解析器读取当前分集所属季，后续再用当前面板作兜底。
                const urlSeasonId = /^ss$/i.test(bangumiMatch[1]) ? Number(bangumiMatch[2]) || 0 : 0;
                const resolvedSeasonId = urlSeasonId || Number(PageData.resolveBangumiSeasonId()) || 0;
                // 所有分集/季/分区信息都限定在当前 ep 所属的 SectionPanel 内，避免跨面板串数据。
                const panels = Array.from(document.querySelectorAll('.SectionPanel_panel__rImmk'));
                const episodeAnchor = epKey
                    ? panels.map(panel => Array.from(panel.querySelectorAll('a[href*="/bangumi/play/ep"]')).find(link => {
                        const match = String(link.getAttribute('href') || '').match(/\/bangumi\/play\/(ep\d+)/i);
                        return match && match[1].toLowerCase() === epKey;
                    })).find(Boolean) || null
                    : null;
                const activeEpisode = episodeAnchor?.closest('.SectionPanel_panel__rImmk')?.querySelector('.EpisodeVirtualList_activeNumber__Sm49O, .EpisodeVirtualList_numberItem__GLWgO[aria-current="page"], .EpisodeVirtualList_listItem__QZXPZ[aria-current="page"]')
                    || panels.map(panel => panel.querySelector('.EpisodeVirtualList_activeNumber__Sm49O, .EpisodeVirtualList_numberItem__GLWgO[aria-current="page"], .EpisodeVirtualList_listItem__QZXPZ[aria-current="page"]')).find(Boolean)
                    || null;
                // ep 地址是当前集身份的唯一依据。虚拟列表可能暂时还把旧集标成 active，禁止用它给新 ep 取集号。
                const currentEpisode = epKey ? episodeAnchor : activeEpisode;
                const section = currentEpisode?.closest('.SectionPanel_panel__rImmk') || null;
                const sectionTitle = clean(section?.querySelector(':scope > .SectionHeader_header__g7gEL .SectionHeader_titleWrap__n0F38 h3, .SectionHeader_titleWrap__n0F38 h3')?.textContent || '');
                const pageTitle = clean(document.querySelector('.media-title, .media-info-title, .season-title, .media-info .title, h1')?.getAttribute('title') || document.querySelector('.media-title, .media-info-title, .season-title, .media-info .title, h1')?.textContent || document.querySelector('meta[property="og:title"]')?.getAttribute('content') || document.title);
                const episodeTitle = clean(currentEpisode?.querySelector('.EpisodeVirtualList_numberTitle__6SOS6, .EpisodeVirtualList_copy__KYrCH strong + span')?.textContent || currentEpisode?.getAttribute('title') || '');
                const seasonTabs = section ? Array.from(section.querySelectorAll('.SectionTabs_scroller__3Lyhy [data-item-id], .SectionTabs_wrap__wxiTB [data-item-id].SectionTabs_tab__gqNSD')) : [];
                const activeSeasonTab = seasonTabs.find(tab => tab.classList.contains('SectionTabs_active__cms8S') || tab.getAttribute('aria-current') === 'page') || null;
                const activeSeasonId = Number(section?.querySelector('.SectionTabs_wrap__wxiTB[data-active-id]')?.getAttribute('data-active-id') || activeSeasonTab?.getAttribute('data-item-id')) || 0;
                const sid = resolvedSeasonId || activeSeasonId;
                const resolvedSeasonTab = (sid ? seasonTabs.find(tab => Number(tab.getAttribute('data-item-id')) === sid) : null) || activeSeasonTab;
                const seasonTitle = clean(resolvedSeasonTab?.textContent || (sid ? section?.querySelector(`.SectionTabs_wrap__wxiTB [data-item-id="${sid}"]`)?.textContent : '') || '');
                const seasonOrder = resolvedSeasonTab ? seasonTabs.indexOf(resolvedSeasonTab) : 0;
                const seriesInfo = PageData.resolveBangumiSeriesInfo(sid);
                const seriesId = String(seriesInfo?.seriesId || '').trim();
                const seriesTitle = clean(seriesInfo?.seriesTitle || '');
                const resolvedSeasonTitle = clean(seriesInfo?.seasonTitle || '');
                // 番剧没有明确季名时保持为空，不能仅凭 seasonId 显示虚构的“第1季”。
                // 电视剧仍需要在同一系列下按季分组；季名缺失时，先按 SSR 系列 seasons 的真实顺序，
                // 再按当前页面的季标签顺序兜底。旧 ss 容器已明确是电视剧时，也保留电视剧分季显示。
                const seriesSeasonOrder = Array.isArray(seriesInfo?.seasons)
                    ? seriesInfo.seasons.findIndex(item => Number(item?.seasonId) === Number(sid))
                    : -1;
                let savedSeasonMediaType = '';
                if (sid > 0) {
                    try {
                        const savedSeason = RecordNormalizer.normalize(GM_getValue(`ss${sid}`, null));
                        savedSeasonMediaType = String(savedSeason?.mediaType || '').trim();
                    } catch (_) {}
                }
                const currentMediaType = PageData.resolveBangumiMediaType();
                const isTelevisionSeries = currentMediaType === '电视剧' || savedSeasonMediaType === '电视剧';
                const seasonDisplayOrder = seriesSeasonOrder >= 0
                    ? seriesSeasonOrder
                    : Math.max(0, seasonOrder);
                const inferredTelevisionSeasonTitle = isTelevisionSeries && sid > 0
                    ? `第${seasonDisplayOrder + 1}季`
                    : '';
                const displaySeasonTitle = seasonTitle || resolvedSeasonTitle || inferredTelevisionSeasonTitle;
                // 生成的电视剧季名仅用于 UI 分组，不把它标记成 B 站明确提供的原始季名。
                const seasonTitleVerified = !!(seasonTitle || resolvedSeasonTitle);
                const isEpisodeNumber = /^\d+(?:\.\d+)?$/.test(episodeTitle);
                const episodeLabel = episodeTitle ? (isEpisodeNumber ? `第${episodeTitle}集` : episodeTitle) : '';
                // 有明确系列 ID 时跨季归入同一逻辑大合集；没有 ID 时保守地按季归组，绝不靠标题猜测合并。
                const knownSeasonId = sid || activeSeasonId || (/^ss$/i.test(bangumiMatch[1]) ? Number(bangumiMatch[2]) : 0) || 0;
                const seriesCollectionKey = seriesId ? `series:${seriesId}` : (knownSeasonId ? `season:${knownSeasonId}` : '');
                return {
                    collectionTitle: seriesTitle || (episodeAnchor || !epKey ? pageTitle : ''),
                    // 只有官方 series 级名字才算真合集名；episodeAnchor / pageTitle 只是当前分集/季标题。
                    collectionTitleVerified: !!seriesTitle,
                    collectionKey: seriesCollectionKey,
                    smallCollectionTitle: displaySeasonTitle,
                    seasonTitleVerified,
                    // href 精确命中只证明节点属于当前 ep；只有该节点同时给出明确集序号，才允许旧数据按 p 归并。
                    episodeNumberVerified: !!episodeAnchor && Number(episodeTitle) > 0,
                    partTitle: episodeLabel ? (sectionTitle && !/^正片$/i.test(sectionTitle) ? `${sectionTitle} · ${episodeLabel}` : episodeLabel) : '',
                    partNumber: Number(episodeTitle) || 0,
                    partTotal: Number(section?.querySelector('.SectionHeader_titleWrap__n0F38 span')?.textContent?.match(/\/\s*(\d+)/)?.[1]) || 0,
                    collectionOrder: seasonOrder * 10000 + (Number(episodeTitle) || 0),
                    seasonId: sid || 0,
                    seriesId: seriesId || '',
                    seriesSeasons: Array.isArray(seriesInfo?.seasons) ? seriesInfo.seasons : [],
                    sectionTitle,
                    episodeKey: epKey,
                    isBangumi: true
                };
            }

            const parsePod = pod => {
                const list = pod.querySelector(':scope > .video-pod__body .video-pod__list')
                || pod.querySelector('.video-pod__list');
                if (!list) return null;
                // 只取当前列表直属的视频项，避免父合集把子合集的 BV 重复收进去。
                const rows = Array.from(list.children).filter(node => node.matches?.('.video-pod__item'));
                if (!rows.length) return null;

                const headerLink = pod.querySelector(':scope > .video-pod__header .title.jumpable')
                || pod.querySelector('.video-pod__header .title.jumpable');
                // 这个节点的可见文本常常是进度（如 4.0/16.1h），只能把 title 属性当合集名称。
                // 合集框没有明确标题时留空；播放页主标题属于当前视频/分集，不能冒充合集名。
                const officialCollectionTitle = clean(headerLink?.getAttribute('title'));
                const collectionTitle = officialCollectionTitle;
                const href = String(headerLink?.getAttribute('href') || '');
                const sid = (href.match(/[?&]sid=(\d+)/i) || [])[1] || '';
                const seasonId = (href.match(/[?&]season_id=(\d+)/i) || [])[1] || '';

                const videos = rows.map((row, rowIndex) => {
                    const rowHref = row.querySelector('a[href*="/video/BV"]')?.getAttribute('href') || row.getAttribute('data-href') || '';
                    const rawDataKey = clean(row.getAttribute('data-key') || '');
                    const hrefBv = (rowHref.match(/(BV[a-zA-Z0-9]+)/i) || [])[1] || '';
                    const currentBvFallback = (row.classList.contains('active') || row.getAttribute('data-scrolled') === 'true')
                        ? currentBv : '';
                    let bvId = clean(row.getAttribute('data-bvid') || hrefBv
                        || (/^\d+$/.test(rawDataKey) ? (collectionAidBvidCache.get(rawDataKey) || currentBvFallback) : rawDataKey));
                    const multiPod = row.querySelector(':scope > .multi-p');
                    const head = row.querySelector('.multi-p > .head, .simple-base-item.head');
                    const headTitle = clean(head?.querySelector('.title')?.getAttribute('title')
                                            || head?.querySelector('.title-txt')?.textContent
                                            || head?.getAttribute('title'));
                    // 关键兼容：用户提供的真实 DOM 中，单集标题 .title 就是 .video-pod__item 的直接子节点，
                    // 并不存在嵌套的 .simple-base-item.normal 或 .single-p。旧选择器因此读不到任何分集标题，
                    // pages 变成空数组，后续扫描即使解析出了 BV 也没有 part 可迁移。
                    const rowTitleNode = row.querySelector(':scope > .title') || row.querySelector('.title');
                    const rowTitle = clean(rowTitleNode?.getAttribute('title')
                        || rowTitleNode?.querySelector('.title-txt')?.textContent
                        || rowTitleNode?.textContent);
                    // multi-p 的 head 是大合集内的“小合集/课程”名称；普通 video-pod item 自身的标题才是具体视频名。
                    const smallCollectionTitle = multiPod ? (headTitle || rowTitle) : '';
                    const videoTitle = multiPod ? '' : (headTitle || rowTitle
                        || clean(row.querySelector(':scope .single-p .title')?.getAttribute('title')
                            || row.querySelector(':scope .single-p .title-txt')?.textContent));
                    const pageNodes = Array.from(row.querySelectorAll('.page-list .page-item.sub'));
                    const pages = pageNodes.map((node, index) => {
                        const pageHref = node.querySelector('a[href]')?.getAttribute('href') || node.getAttribute('href') || '';
                        const explicitPage = node.getAttribute('data-page') || node.getAttribute('data-p')
                            || node.querySelector('[data-page]')?.getAttribute('data-page')
                            || node.querySelector('[data-p]')?.getAttribute('data-p')
                            || (pageHref.match(/[?&]p=(\d+)/i) || [])[1];
                        return {
                            title: clean(node.querySelector('.title')?.getAttribute('title')
                                         || node.querySelector('.title-txt')?.textContent
                                         || node.getAttribute('title')),
                            pageNumber: Math.max(1, Number(explicitPage) || index + 1),
                            active: node.classList.contains('active')
                            || !!node.querySelector('.simple-base-item.active')
                        };
                    }).filter(page => page.title);

                    // 单 P 视频没有 page-list：它本身就是该 BV 的具体视频标题。
                    if (!pages.length && (videoTitle || headTitle)) {
                        pages.push({
                            title: videoTitle || headTitle,
                            pageNumber: 1,
                            active: row.classList.contains('active')
                            || row.getAttribute('data-scrolled') === 'true'
                            || !!row.querySelector('.simple-base-item.active')
                        });
                    }

                    // 只有官方接口确认当前 BV 存在多个 pages 时，数字 data-key 行才按同 BV 分P处理。
                    // 跨BV合集的数字 key 不能一律映射到当前 BV；否则每集都会被错当成当前视频的分P。
                    // 注意：这里必须是 /^\d+$/。此前多写了一层反斜杠，导致数字 data-key
                    // 永远无法通过判断，单 BV 多 P 的分集映射分支实际不会执行。
                    const isNumericCidRow = /^\d+$/.test(rawDataKey) && !hrefBv && !row.getAttribute('data-bvid');
                    const rowIsCurrent = row.getAttribute('data-scrolled') === 'true'
                        || row.classList.contains('active')
                        || !!row.querySelector('.simple-base-item.active');
                    const confirmedSameBvMultiPage = videoPagesCacheBv === currentBv
                        && Array.isArray(videoPagesCache?.pages)
                        && videoPagesCache.pages.length > 1;
                    // 接口缓存尚未返回时，如果地址栏已有 p>1 且该行被标记为当前项，
                    // 也能立即把当前分集标题与 URL 的 p 对齐；不把其他数字 data-key 猜成 BV。
                    if (isNumericCidRow && currentBv && (confirmedSameBvMultiPage || (rowIsCurrent && urlPart > 1))) {
                        bvId = clean(currentBv);
                        pages.length = 0;
                        pages.push({
                            title: rowTitle,
                            pageNumber: rowIsCurrent && urlPart > 1 ? urlPart : rowIndex + 1,
                            active: rowIsCurrent
                        });
                    }
                    return {
                        bvId,
                        videoTitle,
                        smallCollectionTitle,
                        collectionOrder: rowIndex,
                        pages,
                        active: row.classList.contains('active')
                        || row.getAttribute('data-scrolled') === 'true'
                        || !!row.querySelector('.simple-base-item.active')
                    };
                }).filter(video => video.bvId || video.pages.length);

                if (!videos.length) return null;
                // 不要把分集标题和 DOM 顺序放进合集指纹：标题加载/修正、列表顺序变化会
                // 让同一合集得到不同 key，历史界面就会把它拆成多个合集。优先用官方 ID，
                // 没有官方 ID 时使用当前合集内去重后的 BV 集合，标题仅用于完全没有 BV 的兜底。
                const bvIdentity = [...new Set(videos.map(video => String(video.bvId || '')).filter(Boolean))].sort().join('|');
                const fallbackIdentity = videos.map(video => video.videoTitle || video.pages.map(page => page.title).join('|')).filter(Boolean).sort().join('|');
                const identity = sid ? `sid:${sid}` : seasonId ? `season:${seasonId}` :
                (bvIdentity ? `bvs:${bvIdentity}` : `titles:${fallbackIdentity}`);
                let hash = 2166136261;
                for (let i = 0; i < identity.length; i++) {
                    hash ^= identity.charCodeAt(i);
                    hash = Math.imul(hash, 16777619);
                }
                const collectionKey = `pod-${(hash >>> 0).toString(36)}`;
                const allParts = videos.flatMap(video => video.pages.map(page => ({
                    title: page.title,
                    bvId: video.bvId,
                    smallCollectionTitle: video.smallCollectionTitle || '',
                    collectionOrder: video.collectionOrder,
                    index: page.pageNumber,
                    partTotal: video.pages.length
                })));
                return { pod, collectionTitle, officialCollectionTitle, hasStableId: !!(sid || seasonId), collectionKey, videos, allParts };
            };

            const parsedPods = pods.map(parsePod).filter(Boolean);
            if (!parsedPods.length) return null;

            let currentPod = currentBv
            ? parsedPods.find(info => info.videos.some(video => video.bvId === currentBv))
            : null;
            if (!currentPod) {
                currentPod = parsedPods.find(info => info.videos.some(video => video.active)) || null;
            }
            if (!currentPod) return null;

            // 先按 BV 重叠关系建立 pod 连通组：只要两个 pod 共享一个 BV，就属于同一合集组；
            // 反过来，一个合集也可以包含多个完全不同的 BV。没有标题/ID 的并列 pod 仍作为同一大合集兜底合并。
            const podHasBv = (podInfo, bv) => podInfo.videos.some(video => String(video.bvId || '') === String(bv || ''));
            const relatedPods = new Set([currentPod]);
            let expanded = true;
            while (expanded) {
                expanded = false;
                for (const candidate of parsedPods) {
                    if (relatedPods.has(candidate)) continue;
                    const sharesBv = [...relatedPods].some(existing => existing.videos.some(video => video.bvId && podHasBv(candidate, video.bvId)));
                    if (sharesBv) { relatedPods.add(candidate); expanded = true; }
                }
            }
            if (!currentPod.hasStableId && !currentPod.officialCollectionTitle) {
                for (const candidate of parsedPods) {
                    if (!candidate.hasStableId && !candidate.officialCollectionTitle) relatedPods.add(candidate);
                }
            }
            if (relatedPods.size > 1) {
                const podGroup = [...relatedPods];
                const mergedVideoMap = new Map();
                const allBvs = new Set();
                const mergedPartMap = new Map();
                for (const info of podGroup) {
                    for (const video of info.videos) {
                        const id = String(video.bvId || '');
                        if (id) allBvs.add(id);
                        const videoKey = id || `title:${String(video.videoTitle || '').toLowerCase()}`;
                        const existing = mergedVideoMap.get(videoKey);
                        if (!existing) {
                            mergedVideoMap.set(videoKey, { ...video, pages: [...(video.pages || [])] });
                        } else {
                            const pageMap = new Map((existing.pages || []).map(page => [Number(page.pageNumber) || 1, page]));
                            for (const page of (video.pages || [])) {
                                const pn = Number(page.pageNumber) || 1;
                                const oldPage = pageMap.get(pn);
                                if (!oldPage || (!oldPage.title && page.title)) pageMap.set(pn, page);
                            }
                            existing.pages = [...pageMap.values()].sort((a, b) => (Number(a.pageNumber) || 1) - (Number(b.pageNumber) || 1));
                            if (!existing.videoTitle && video.videoTitle) existing.videoTitle = video.videoTitle;
                            if (!existing.smallCollectionTitle && video.smallCollectionTitle) existing.smallCollectionTitle = video.smallCollectionTitle;
                        }
                    }
                    for (const part of info.allParts) {
                        const partId = `${String(part.bvId || '')}:p${Number(part.index) || 1}`;
                        const old = mergedPartMap.get(partId);
                        if (!old || (!old.title && part.title)) mergedPartMap.set(partId, part);
                    }
                }
                // 同一组中若所有 pod 共用同一个官方 ID，优先官方 ID；否则使用组内完整 BV 集合，避免从不同入口算出不同 key。
                const sidSet = new Set(podGroup.map(info => (info.pod.querySelector('.video-pod__header .title.jumpable')?.getAttribute('href')?.match(/[?&]sid=(\d+)/i) || [])[1] || ''));
                const seasonSet = new Set(podGroup.map(info => (info.pod.querySelector('.video-pod__header .title.jumpable')?.getAttribute('href')?.match(/[?&]season_id=(\d+)/i) || [])[1] || ''));
                const sharedSid = sidSet.size === 1 ? [...sidSet][0] : '';
                const sharedSeason = seasonSet.size === 1 ? [...seasonSet][0] : '';
                const identity = sharedSid ? `sid:${sharedSid}` : sharedSeason ? `season:${sharedSeason}` : `bvs:${[...allBvs].sort().join('|')}`;
                let hash = 2166136261;
                for (let i = 0; i < identity.length; i++) { hash ^= identity.charCodeAt(i); hash = Math.imul(hash, 16777619); }
                currentPod = {
                    ...currentPod,
                    collectionKey: `pod-${(hash >>> 0).toString(36)}`,
                    videos: [...mergedVideoMap.values()],
                    allParts: [...mergedPartMap.values()]
                };
            }
            // 优先选中当前 BV 对应的 active 行。多P列表多条行的 bvId 相同时，也不能误取第一集。
            let currentVideo = currentBv
            ? currentPod.videos.find(video => video.bvId === currentBv && video.active)
                || currentPod.videos.find(video => video.bvId === currentBv)
            : null;
            if (!currentVideo) currentVideo = currentPod.videos.find(video => video.active) || null;
            if (!currentVideo) return null;

            let currentPage = currentVideo.pages.find(page => page.active) || null;
            if (!currentPage) currentPage = currentVideo.pages.find(page => page.pageNumber === urlPart) || null;
            if (!currentPage && currentVideo.pages.length === 1) currentPage = currentVideo.pages[0];

            return {
                collectionKey: currentPod.collectionKey,
                collectionTitle: currentPod.collectionTitle || '',
                // 只有合集框 headerLink 的 title 属性才算“真合集名”；其余来源都只能当视频名补空。
                collectionTitleVerified: !!String(currentPod.officialCollectionTitle || '').trim() && currentPod.collectionTitle === currentPod.officialCollectionTitle,
                partTitle: currentPage?.title || '',
                smallCollectionTitle: currentVideo.smallCollectionTitle || '',
                collectionOrder: currentVideo.collectionOrder || 0,
                partNumber: currentPage?.pageNumber || 0,
                partTotal: currentVideo.pages.length || 0,
                parts: currentPod.allParts,
                videos: currentPod.videos
            };
        };

        // 标题来源分级：合集 DOM 中匹配到的当前 BV/分 P > 播放页标题节点 > 页面标题。
        // document.title 只作为低可信兜底，绝不写入 collectionTitle。
        const getCurrentPlayerTitle = (knownCollectionInfo = null) => {
            const collectionInfo = knownCollectionInfo || getCurrentCollectionInfo();
            if (collectionInfo?.isBangumi) {
                if (collectionInfo.episodeNumberVerified && collectionInfo.partTitle) {
                    return { title: collectionInfo.partTitle, trusted: true, specific: true };
                }
                // 当前 ep 尚未出现在可见选集节点时，页面 H1 可能仍是上一集；宁可不覆盖标题，也不串写。
                return { title: '', trusted: false, specific: false };
            }
            if (collectionInfo?.partTitle) {
                return { title: collectionInfo.partTitle, trusted: true, specific: true };
            }
            const clean = value => String(value || '').replace(/_哔哩哔哩_bilibili$/, '').replace(/\s+/g, ' ').trim();
            const selectors = [
                'h1.video-title',
                '.video-info-title',
                '.video-title-container h1',
                'h1[title].video-title',
                'meta[property="og:title"]'
            ];
            for (const selector of selectors) {
                const node = document.querySelector(selector);
                const value = selector.startsWith('meta[') ? node?.getAttribute('content')
                : (node?.getAttribute('title') || node?.textContent);
                const title = clean(value);
                if (title) return { title, trusted: true, specific: false };
            }
            const pageTitle = clean(document.title);
            if (pageTitle) return { title: pageTitle, trusted: !document.querySelector('.video-pod'), specific: false };
            return { title: '', trusted: false, specific: false };
        };

        // 选集列表中的 active 标题是具体集名，可修复旧版本误写入的合集名。
        // 其他标题来源仅在缺失时补全，或替换明确标记为官方来源的标题。
        const applyPlayerTitle = (record, titleInfo) => {
            const title = String(titleInfo?.title || '').trim();
            if (!title) return;
            const oldTitle = String(record.title || '').trim();
            if (titleInfo.specific) {
                // 具体视频标题只写入记录 title/partTitle；绝不把旧 title 猜成合集主名称。
                record.title = title;
                record.partTitle = title;
                record.titleSource = 'player';
                return;
            }
            if (!oldTitle) {
                record.title = title;
                record.titleSource = titleInfo.trusted ? 'player' : (record.titleSource || 'official');
                return;
            }
            if (title === oldTitle) {
                if (titleInfo.trusted) record.titleSource = 'player';
                return;
            }
            if (titleInfo.trusted && record.titleSource === 'official') {
                // 替换官方历史中的不可靠标题，但绝不把旧标题挪入合集主名称字段。
                record.title = title;
                record.titleSource = 'player';
            }
        };

        // 用当前页面明确的系列关系修复已存在的季度容器；只更新归属元数据，不创建空容器、不改观看事实。
        // 每季仍以 ssNN 为原始存储键，系列通过共同 collectionKey 关联，避免大规模改写旧存储格式。
        const syncKnownSeriesSeasonMetadata = info => {
            if (!info || !String(info.collectionKey || '').startsWith('series:') || !info.collectionTitle) return;
            // seasons 的 ID 本身就是归属依据；标题缺失不代表该季无效。
            const seasonNames = new Map((Array.isArray(info.seriesSeasons) ? info.seriesSeasons : [])
                .filter(item => Number(item?.seasonId) > 0)
                .map(item => [Number(item.seasonId), String(item?.seasonTitle || '').trim()]));
            if (Number(info.seasonId) > 0) {
                const currentSeasonTitle = String(info.smallCollectionTitle || '').trim();
                if (!seasonNames.has(Number(info.seasonId)) || currentSeasonTitle) {
                    seasonNames.set(Number(info.seasonId), currentSeasonTitle || seasonNames.get(Number(info.seasonId)) || '');
                }
            }
            for (const key of GM_listValues()) {
                if (!RecordKey.isSeasonKey(key)) continue;
                const sid = Number(String(key).replace(/^ss/i, '')) || 0;
                const raw = GM_getValue(key, null);
                const container = RecordNormalizer.normalize(raw);
                if (!container || container.type !== 'collection') continue;
                let changed = false;
                const isVerifiedSeason = seasonNames.has(sid);

                // 旧版本若曾把无关 ss 季错误归进当前 series，不能继续显示成这个系列的季。
                // 只拆分归属元数据，不删除容器、分集、观看次数或快照。
                if (!isVerifiedSeason) {
                    if (container.collectionKey !== info.collectionKey) continue;
                    const knownSeasonTitle = (container.parts || [])
                        .map(part => String(part?.smallCollectionTitle || part?.seasonTitle || '').trim())
                        .find(Boolean);
                    container.collectionKey = `season:${sid}`;
                    applyContainerTitle(container, knownSeasonTitle || `ss${sid}`, 'official');
                    RecordStore.set(key, RecordNormalizer.normalize(container));
                    continue;
                }

                if (applyContainerTitle(container, info.collectionTitle, 'collection')) changed = true;
                if (container.collectionKey !== info.collectionKey) { container.collectionKey = info.collectionKey; changed = true; }
                const seasonTitle = seasonNames.get(sid);
                for (const part of container.parts || []) {
                    if (!/^ep\d+$/i.test(String(part.bv || part.epKey || ''))) continue;
                    if (seasonTitle && part.smallCollectionTitle !== seasonTitle) {
                        part.smallCollectionTitle = seasonTitle;
                        part.seasonTitleVerified = true;
                        changed = true;
                    } else if (seasonTitle && part.seasonTitleVerified !== true) {
                        part.seasonTitleVerified = true;
                        changed = true;
                    }
                }
                if (changed) RecordStore.set(key, RecordNormalizer.normalize(container));
            }
        };

        // 每次本地播放记录写入时同步保存合集指纹和集序号；这只增加元数据，不改变 key/快照/次数。
        const applyCollectionInfo = (record, info = getCurrentCollectionInfo(), context = null) => {
            if (!info) return;
            syncKnownSeriesSeasonMetadata(info);
            if (info.collectionKey) record.collectionKey = info.collectionKey;
            if (info.seasonId) record.seasonId = Number(info.seasonId);
            if (info.sectionTitle) record.sectionTitle = String(info.sectionTitle);
            // 播放页 UP 主作为合集及分集共同的作者元数据来源。
            // 番剧/国创/电影/电视剧页面没有“UP 主”，而且整页到处是 space.bilibili.com 链接
            // （右栏推荐、评论区头像、追番列表），旧的全页选择器会抓到路人 UP 写进整季容器，
            // 之后整季所有分集都显示这个错名字。所以番剧一律不取，普通视频也只认明确的视频信息区。
            if (context?.isBangumi !== true) {
                const ownerBlock = document.querySelector('#v_upinfo, .up-panel-container, .up-info-container, .video-owner');
                const authorNode = ownerBlock?.querySelector('.up-name, .username, .name') || null;
                const pageAuthor = String(authorNode?.getAttribute('title') || authorNode?.textContent || '').trim();
                if (pageAuthor && record.authorName !== pageAuthor) record.authorName = pageAuthor;
            }
            record.partTitle = info.partTitle || record.partTitle || '';
            record.smallCollectionTitle = info.smallCollectionTitle || '';
            record.collectionOrder = Number(info.collectionOrder) || 0;
            record.partNumber = info.partNumber || record.partNumber || 0;
            record.partTotal = info.partTotal || record.partTotal || 0;
            // 页面尚未提供合集名时保留已有值，不能把加载中的空结果写回历史。
            if (String(info.collectionTitle || '').trim()) {
                record.collectionTitle = info.collectionTitle;
                record.collectionTitleVerified = info.collectionTitleVerified === true;
            }
        };

        // 扫描到的合集是修复本地数据的依据：按 BV+P 精确匹配；缺 BV 时才用“分集标题+UP 主”唯一匹配。
        // 同一 BV/P 的别名键（BV 与 BV?p=1）合并成一条原始记录；不同 BV/P 的观看记录绝不互相吞并。
        const repairKnownPlaylistPartTitles = async (currentKey, info) => {
            if (!info || !Array.isArray(info.parts) || !info.parts.length) return { changed: 0, merged: 0, matched: 0 };

            const normalizeBv = value => String(value || '').trim();
            const cleanText = value => String(value || '').replace(/\s+/g, ' ').trim();
            const normalizeTitle = value => cleanText(value).toLocaleLowerCase();
            const parseLocalVideoKey = key => {
                const match = String(key || '').match(/^(BV[a-zA-Z0-9]+)(?:\?p=(\d+))?$/i);
                if (!match) return null;
                return { original: String(key), bv: normalizeBv(match[1]), page: Math.max(1, Number(match[2]) || 1) };
            };
            const authorNode = document.querySelector('.up-name, .username, .up-info .name, .video-owner .name, a[href*="space.bilibili.com/"] .name, .up-info-container .username');
            const scannedAuthor = cleanText(authorNode?.getAttribute('title') || authorNode?.textContent || '');
            const containerTitle = cleanText(info.collectionTitle || '');

            // 优先以 BV+P 建立唯一分集表。重复出现在不同 pod 的条目只保留信息更完整的版本。
            const partByIdentity = new Map();
            const noBvParts = [];
            for (const part of info.parts) {
                const bv = normalizeBv(part.bvId);
                const page = Math.max(1, Number(part.index) || 1);
                if (!/^BV[a-zA-Z0-9]+$/.test(bv)) {
                    if (part.title) noBvParts.push(part);
                    continue;
                }
                const id = `${bv}:p${page}`;
                const existing = partByIdentity.get(id);
                if (!existing || (!existing.title && part.title) || ((Number(part.partTotal) || 0) > (Number(existing.partTotal) || 0))) {
                    partByIdentity.set(id, part);
                }
            }

            // 收集本地记录：5.3.0 容器(type=collection)与旧扁平(BV / BV?p=N)。
            const containers = new Map(); // bv -> { key, container }
            const containersByPart = new Map(); // BV+P -> 明确包含该分集的容器；歧义时不自动改写。
            const flatRecords = []; // { key, bv, page, record }
            for (const key of GM_listValues()) {
                const rec = RecordNormalizer.normalize(GM_getValue(key, null));
                if (!rec) continue;
                if (rec.type === 'collection') {
                    const bv = normalizeBv(rec.key || key);
                    if (/^BV[a-zA-Z0-9]+$/.test(bv)) containers.set(bv, { key, container: rec });
                    for (const part of rec.parts) {
                        const identity = collectionPartIdentity(part.bv || part.bvid || bv, part);
                        if (!identity) continue;
                        const candidates = containersByPart.get(identity) || [];
                        candidates.push({ key, container: rec });
                        containersByPart.set(identity, candidates);
                    }
                } else {
                    const parsed = parseLocalVideoKey(key);
                    if (parsed) flatRecords.push({ key, bv: parsed.bv, page: parsed.page, record: rec });
                }
            }

            const matches = new Map();
            for (const [identity, part] of partByIdentity) {
                const bv = normalizeBv(part.bvId);
                const page = Math.max(1, Number(part.index) || 1);
                const flatKeys = flatRecords.filter(item => item.bv === bv && item.page === page).map(item => item.key);
                const candidates = containersByPart.get(collectionPartIdentity(bv, { p: page })) || [];
                if (candidates.length > 1) {
                    console.warn(`${TAG} [合集扫描迁移] 分集存在多个来源容器，保留原数据：${bv}?p=${page}`);
                    continue;
                }
                const container = candidates[0] || containers.get(bv);
                if (container || flatKeys.length) {
                    matches.set(identity, { part, bv, page, flatKeys, containerKey: container?.key || bv });
                }
            }

            // 部分新版选集 DOM 只给 aid。若 aid 转 BV 失败，用标题和当前 UP 主找本地记录；只有唯一命中才修改，避免误认同名视频。
            const usedFallbackKeys = new Set();
            for (const part of noBvParts) {
                const title = normalizeTitle(part.title);
                if (!title) continue;
                const candidates = flatRecords.filter(item => {
                    if (usedFallbackKeys.has(item.key)) return false;
                    const localTitle = normalizeTitle(item.record.partTitle || item.record.title);
                    if (localTitle !== title) return false;
                    const localAuthor = cleanText(item.record.authorName || '');
                    // 无 BV 时只能用“分集标题 + 同一 UP 主”兜底；作者缺失或不一致都不冒险合并，避免同名视频串记录。
                    if (!scannedAuthor || !localAuthor || localAuthor.toLocaleLowerCase() !== scannedAuthor.toLocaleLowerCase()) return false;
                    return true;
                });
                if (candidates.length !== 1) continue;
                const candidate = candidates[0];
                usedFallbackKeys.add(candidate.key);
                const identity = `local:${candidate.key}`;
                matches.set(identity, { part, bv: candidate.bv, page: candidate.page, flatKeys: [candidate.key], fallback: true });
            }

            if (!matches.size) {
                console.warn(`${TAG} [合集扫描迁移] 没有匹配到本地记录：分集=${info.parts.length}，已解析BV=${partByIdentity.size}，无BV待标题匹配=${noBvParts.length}`);
                return { changed: 0, merged: 0, matched: 0 };
            }

            const mergeRecords = async (match) => {
                const { bv, page, part, flatKeys } = match;
                const storageKey = match.containerKey || bv;
                // 读/建同BV容器。
                let container = RecordNormalizer.normalize(GM_getValue(storageKey, null));
                if (!container || container.type !== 'collection') {
                    // 扁平记录的 collectionTitle 才是合集名，title 是视频名。
                    // 多个来源名称冲突时不猜测；来源读取仍受下方提交前的原值核验保护。
                    const localTitles = new Set([container, ...flatKeys.map(key => RecordNormalizer.normalize(GM_getValue(key, null)))]
                        .map(record => cleanText(record?.collectionTitle || '')).filter(Boolean));
                    if (info.collectionTitleFillOnly === true && localTitles.size > 1) {
                        throw new Error('本地合集名称冲突，视频标题不足以确定名称，保留来源记录');
                    }
                    const localTitle = localTitles.size === 1 ? [...localTitles][0] : '';
                    container = { type: 'collection', key: bv, title: localTitle, authorName: scannedAuthor || '', mediaType: '视频', parts: [], schemaVersion: 4 };
                }
                const beforeContainer = JSON.stringify(container);
                // 官方多P接口的 data.title 是视频名，只能补空（按 video 级）；合集页扫描到的是真合集名。
                if (containerTitle) {
                    applyContainerTitle(container, containerTitle,
                        info.collectionTitleFillOnly === true ? 'video' : 'collection');
                }
                // 稳定归属键（sid/season/指纹）：扫描到的合集按它归组，已有值不被空覆盖。
                if (info.collectionKey && container.collectionKey !== info.collectionKey) container.collectionKey = info.collectionKey;
                if (!container.authorName && scannedAuthor) container.authorName = scannedAuthor;
                const incomingTitle = cleanText(part?.title || '');
                const smallTitle = cleanText(part?.smallCollectionTitle || '');
                const order = Number.isFinite(Number(part?.collectionOrder)) ? Math.floor(Number(part?.collectionOrder)) : 0;
                const partTotal = Math.max(1, Number(part?.partTotal) || 1);
                const completePartBv = `${bv}${page > 1 ? `?p=${page}` : ''}`;

                let targetPart = RecordStore.findCollectionPart(container, completePartBv, page);
                // 汇总 flatKeys（旧扁平记录）的快照/次数/时间。
                const allSnap = [];
                let wc = 0, lt = 0, lp = '0%', thr = false;
                const originalSources = new Map();
                for (const fk of flatKeys) {
                    const original = GM_getValue(fk, null);
                    const rec = RecordNormalizer.normalize(original);
                    if (!rec) continue;
                    if (rec.type === 'collection') throw new Error(`源记录已变为容器，保留原键：${fk}`);
                    if (fk !== storageKey) originalSources.set(fk, JSON.stringify(original));
                    wc += Math.max(0, Number(rec.watchCount) || 0);
                    for (const s of (Array.isArray(rec.snapshots) ? rec.snapshots : [])) allSnap.push(s);
                    if (Number(rec.lastTs || 0) > lt) { lt = Number(rec.lastTs || 0); lp = rec.lastProgress || '0%'; }
                    thr = thr || rec.hasReachedWatchThreshold === true;
                }
                if (!targetPart) {
                    targetPart = {
                        p: page, bv: completePartBv,
                        title: incomingTitle || '',
                        partTotal,
                        smallCollectionTitle: smallTitle,
                        collectionOrder: order,
                        lastTs: lt, lastProgress: lp,
                        watchCount: Math.max(1, wc, allSnap.length),
                        snapshots: RecordNormalizer.keepSnapshotsWithinLimit(allSnap),
                        hasReachedWatchThreshold: thr, officialHistorySeen: true, emptyRecord: false
                    };
                    container.parts.push(targetPart);
                } else {
                    targetPart.bv = completePartBv;
                    const snapMap = new Map();
                    for (const s of [...(targetPart.snapshots || []), ...allSnap]) {
                        if (!s || typeof s !== 'object') continue;
                        const sig = `${Number(s.ts) || 0}|${s.pos == null ? '' : Number(s.pos)}|${String(s.progress || '')}|${s.completed === true ? 1 : 0}`;
                        const old = snapMap.get(sig);
                        if (!old || String(s.watchTimeStr || '').length > String(old.watchTimeStr || '').length) snapMap.set(sig, s);
                    }
                    targetPart.snapshots = RecordNormalizer.keepSnapshotsWithinLimit([...snapMap.values()].sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0)));
                    targetPart.watchCount = Math.max(Number(targetPart.watchCount) || 0, wc, targetPart.snapshots.length);
                    if (incomingTitle) targetPart.title = incomingTitle;
                    if (Number(lt) > Number(targetPart.lastTs || 0)) { targetPart.lastTs = lt; targetPart.lastProgress = lp; }
                    targetPart.partTotal = Math.max(Number(targetPart.partTotal) || 0, partTotal);
                    if (smallTitle) targetPart.smallCollectionTitle = smallTitle;
                    targetPart.collectionOrder = order;
                    targetPart.hasReachedWatchThreshold = targetPart.hasReachedWatchThreshold || thr;
                    targetPart.officialHistorySeen = true;
                }
                container.parts.sort((a, b) => a.p - b.p);
                const expectedSources = [...originalSources].map(([key, serialized]) => ({ key, serialized }));
                const committed = await RecordStore.updateCommitted(storageKey, latest => {
                    if (latest?.type === 'collection' && latest.collectionKey && info.collectionKey
                        && latest.collectionKey !== info.collectionKey) {
                        throw new Error('目标合集身份已变化，保留来源记录');
                    }
                    const next = latest?.type === 'collection'
                        ? mergeContainers(latest, container)
                        : container;
                    // 在锁内以最新值为准；扫描期间另一个标签补上的合集名也不能被视频名覆盖。
                    if (info.collectionTitleFillOnly === true) {
                        const latestTitle = cleanText(latest?.type === 'collection' ? latest.title : latest?.collectionTitle);
                        if (latestTitle) {
                            // 保持锁内最新的标题与它的来源等级，只按 video 级补空。
                            next.title = latestTitle;
                            if (latest?.type === 'collection' && CONTAINER_TITLE_SOURCES.includes(latest.titleSource)) {
                                next.titleSource = latest.titleSource;
                            } else {
                                delete next.titleSource;
                            }
                        } else if (containerTitle) {
                            applyContainerTitle(next, containerTitle, 'video');
                        }
                    } else if (containerTitle) {
                        applyContainerTitle(next, containerTitle, 'collection');
                    }
                    if (info.collectionKey) next.collectionKey = info.collectionKey;
                    if (!next.authorName && scannedAuthor) next.authorName = scannedAuthor;
                    const committedPart = RecordStore.findCollectionPart(next, completePartBv, page);
                    if (!committedPart) throw new Error('提交时分集身份不再匹配，保留来源记录');
                    committedPart.bv = completePartBv;
                    if (incomingTitle) committedPart.title = incomingTitle;
                    committedPart.partTotal = Math.max(Number(committedPart.partTotal) || 0, partTotal);
                    if (smallTitle) committedPart.smallCollectionTitle = smallTitle;
                    committedPart.collectionOrder = order;
                    committedPart.hasReachedWatchThreshold = committedPart.hasReachedWatchThreshold === true || thr;
                    committedPart.officialHistorySeen = true;
                    next.parts.sort((a, b) => (Number(a.p) || 0) - (Number(b.p) || 0));
                    // 顺手修掉“分集标题被写成合集名”的老数据（只在同容器存在正常分集时才动）。
                    repairCollectionPartTitles(next);
                    return RecordNormalizer.normalize(next);
                }, expectedSources);
                if (!committed) throw new Error('合集写入未返回已核验记录，来源记录已保留');
                return { changed: JSON.stringify(committed) !== beforeContainer ? 1 : 0, merged: expectedSources.length };
            };

            let changedCount = 0;
            let mergedCount = 0;
            let failedCount = 0;
            for (const match of matches.values()) {
                if (!isActive()) break;
                try {
                    const result = await mergeRecords(match);
                    changedCount += result.changed;
                    mergedCount += result.merged;
                } catch (error) {
                    failedCount++;
                    console.warn(`${TAG} [合集扫描迁移] 此分集整理未完成，其余继续：${match.bv}?p=${match.page}`, error);
                }
            }
            // 冷库通道：只有页面读到“确认过的真合集名”（collectionTitleVerified）时才动手，
            // 且只改当前视频这条记录、它所属的 BV 容器与旧版 #legacy 容器，不逐集扫库（那是体检入口的事）。
            // 不再跳过“热层也有该键”的情况：热层写入删掉的是同键冷库副本，旧版容器键并不受影响。
            let coldChangedCount = 0;
            if (info.collectionTitleVerified === true && containerTitle && isActive()) {
                const currentParsed = parseLocalVideoKey(currentKey);
                const coldKeys = new Set();
                if (currentParsed) {
                    coldKeys.add(currentParsed.page > 1 ? `${currentParsed.bv}?p=${currentParsed.page}` : currentParsed.bv);
                    coldKeys.add(currentParsed.bv);
                    coldKeys.add(`${currentParsed.bv}#legacy`);
                }
                for (const key of coldKeys) {
                    if (!isActive()) break;
                    try {
                        const result = await ColdArchiveStore.applyCollectionTitleToArchived(key, {
                            title: containerTitle,
                            collectionKey: info.collectionKey || '',
                            authorName: scannedAuthor || ''
                        });
                        if (result.changed) coldChangedCount++;
                    } catch (error) {
                        failedCount++;
                        console.warn(`${TAG} [合集冷库纠错] 未完成，保留原值：${key}`, error);
                        reportError('E4002', `冷库合集标题纠错失败：${error?.message || error}`, { where: 'repairCollectionTitle' });
                    }
                }
            }
            if (changedCount || mergedCount || coldChangedCount) {
                HistoryViewIndex.reset();
                RecordStore.clearIndex();
                console.info(`${TAG} [合集扫描迁移] ${containerTitle || '无标题合集'}：扫描分集=${info.parts.length}，匹配本地=${matches.size}，更新=${changedCount}，合并重复原始键=${mergedCount}，冷库纠正=${coldChangedCount}，容器=${containerTitle || '按BV'}`);
            }
            return { changed: changedCount, merged: mergedCount, matched: matches.size, failed: failedCount, coldChanged: coldChangedCount };
        };

        // 独立于播放计数循环：播放页首次打开或选集 DOM 发生变化时才扫描并迁移本地数据，不随进度轮询反复遍历全部记录。
        let collectionRepairTimer = null;
        const scheduleCollectionRepair = (delay = 700) => {
            if (!isActive() || collectionRepairTimer !== null) return;
            collectionRepairTimer = setTimeout(async () => {
                collectionRepairTimer = null;
                if (!isActive()) return;
                try {
                    // 三级来源，按可靠度优先：
                    // 1) ugc_season 独立BV合集全集（每集带真实 bvid+集名）；
                    // 2) 单BV多P的 view.pages（按分P号匹配本地 BV?p=N）；
                    // 3) DOM 解析兜底（data-key=BV 的形态）。
                    const seasonData = await fetchUgcSeasonEpisodes();
                    if (!isActive()) return;
                    let info = null;
                    let sourceLabel = 'DOM';
                    if (seasonData) {
                        sourceLabel = 'ugc_season';
                        const bvIdentity = [...new Set(seasonData.episodes.map(ep => ep.bvid))].sort().join('|');
                        info = {
                            collectionTitle: seasonData.seasonTitle,
                            collectionKey: seasonData.seasonId ? `season:${seasonData.seasonId}` : `bvs:${bvIdentity}`,
                            parts: seasonData.episodes.map((ep, order) => ({
                                bvId: ep.bvid,
                                title: ep.title,
                                index: 1,
                                partTotal: seasonData.episodes.length,
                                smallCollectionTitle: ep.sectionTitle || '',
                                collectionOrder: order
                            }))
                        };
                    } else {
                        const videoPages = await fetchVideoPages();
                        if (!isActive()) return;
                        if (videoPages) {
                            sourceLabel = 'video-pages';
                            info = {
                                collectionTitle: videoPages.title,
                                collectionTitleFillOnly: true,
                                collectionKey: `bvs:${videoPages.bv}`,
                                parts: videoPages.pages.map(ep => ({
                                    bvId: videoPages.bv,
                                    title: ep.part,
                                    index: ep.page,
                                    partTotal: videoPages.pages.length,
                                    smallCollectionTitle: '',
                                    collectionOrder: ep.page
                                }))
                            };
                        } else {
                            await resolveCollectionAids();
                            if (!isActive()) return;
                            info = getCurrentCollectionInfo();
                        }
                    }
                    if (!info) {
                        console.warn(`${TAG} [合集扫描迁移] 暂未识别到当前合集：pods=${document.querySelectorAll('.video-pod').length}, items=${document.querySelectorAll('.video-pod .video-pod__item').length}`);
                        return;
                    }
                    const parsed = RecordKey.parse(window.location.href);
                    const result = await repairKnownPlaylistPartTitles(parsed?.key || location.pathname, info);
                    console.info(`${TAG} [合集扫描诊断] ${info.collectionTitle || '无标题合集'}：来源=${sourceLabel}，扫描分集=${info.parts.length}，已解析BV=${info.parts.filter(part => /^BV/i.test(String(part.bvId || ''))).length}，更新=${result.changed}，合并重复键=${result.merged}`);
                } catch (error) {
                    console.warn(`${TAG} [合集扫描迁移] 扫描失败：`, error);
                }
            }, delay);
        };

        const readRecord = key => {
            // ep 播放写入前只读取当前 ep 的精确原始记录，不能按旧 DOM 上的 p 把另一集当成本集。
            // 普通视频/合集仍走统一 readSyncRecord，兼容原有分P读取行为。
            const sr = RecordKey.isEpisodeKey(String(key || ''))
                ? RecordStore.readEpisodeExact(key)
                : RecordStore.readSyncRecord(key);
            const rec = sr && sr.flat;
            if (!rec || typeof rec !== 'object') {
                return { title: null, lastTs: 0, lastProgress: '0%', watchCount: 0, snapshots: [], hasReachedWatchThreshold: false };
            }
            if (!Array.isArray(rec.snapshots)) rec.snapshots = [];
            if (!Number.isFinite(Number(rec.watchCount))) rec.watchCount = rec.snapshots.length;
            return rec;
        };

        // 只在暂停、切换视频、结束播放或离开页面时保存检查点。
        // 播放中的 timeupdate / DOM 变化 / 定时轮询只用于识别当前视频，不写入记录。
        let lastActiveContext = null;
        let lastSavedCheckpoint = null;
        let isSavingCheckpoint = false;
        const pendingCheckpointSignatures = new Set();
        // 检查点写入失败会在暂停/切换时反复出现；同键同因 60 秒内只记一条，
        // 避免把只有 50 条的运行日志环刷满，把真正需要保留的失败挤掉。
        const checkpointFailureReportedAt = new Map();
        const reportCheckpointFailure = (key, reason) => {
            const bucket = `${key}|${reason}`;
            const now = Date.now();
            const last = checkpointFailureReportedAt.get(bucket) || 0;
            if (last && now - last < 60000) return;
            checkpointFailureReportedAt.set(bucket, now);
            if (checkpointFailureReportedAt.size > 200) {
                for (const [bucketKey, seenAt] of checkpointFailureReportedAt) {
                    if (now - seenAt > 300000) checkpointFailureReportedAt.delete(bucketKey);
                }
            }
            reportError('E6003', `${key}｜${reason}`, { where: 'playbackCheckpoint', silent: true });
        };
        let contextMetadataKey = '';
        let contextMetadataAt = 0;
        let contextCollectionInfo = null;
        let contextTitleInfo = null;

        const savePlaybackCheckpoint = (context, reason = 'pause') => {
            if (!context || isSavingCheckpoint) return false;
            const { key, video } = context;
            if (!key || !video) return false;
            // 切换事件到来时，video DOM 常已被 B 站复用于新集；使用上一轮为旧集缓存的标量位置，不能读新集的 currentTime。
            const useCapturedSample = reason === 'switch'
                && Number.isFinite(Number(context.sampledPos))
                && Number.isFinite(Number(context.sampledDuration))
                && Number(context.sampledDuration) > 0;
            const pos = useCapturedSample ? Number(context.sampledPos) : Number(video.currentTime);
            const duration = useCapturedSample ? Number(context.sampledDuration) : Number(video.duration);
            if (!Number.isFinite(pos) || pos < 0 || !Number.isFinite(duration) || duration <= 0) return false;
            // 刚打开视频但尚未实际播放时不创建记录；退出/暂停时才落盘。
            if (pos <= 0 && reason !== 'ended') return false;

            const completed = reason === 'ended' || (!useCapturedSample && video.ended === true);
            const progress = completed ? '100%' : `${Math.min(99, Math.max(0, Math.floor((pos / duration) * 100)))}%`;
            const checkpointSessionId = sessionId;
            const signature = JSON.stringify([checkpointSessionId, key, Math.round(pos), progress, completed]);
            // pause、ended、beforeunload 可能在同一位置连续触发。相同会话同一进度只保存一次。
            if (lastSavedCheckpoint && lastSavedCheckpoint.key === key
                && lastSavedCheckpoint.sessionId === sessionId
                && Math.abs(lastSavedCheckpoint.pos - pos) < 1
                && lastSavedCheckpoint.progress === progress
                && lastSavedCheckpoint.completed === completed) {
                return false;
            }
            if (pendingCheckpointSignatures.has(signature)) return false;

            isSavingCheckpoint = true;
            try {
                const nowTs = TimeTool.now();
                const liveParsed = RecordKey.parse(window.location.href);
                const isSameRoute = reason !== 'switch' && !!liveParsed && liveParsed.key === key;
                // 当前集保存用当前页面的新鲜节点；切换上一集只用上一轮已采集的元数据，绝不混读新 URL 的 DOM。
                const collectionInfo = isSameRoute
                    ? getCurrentCollectionInfo()
                    : (context.collectionInfo || null);
                const titleInfo = isSameRoute
                    ? getCurrentPlayerTitle(collectionInfo)
                    : (context.titleInfo || { title: '', trusted: false, specific: false });
                const record = readRecord(key);
                if (context.seasonId) record.seasonId = context.seasonId;
                if (context.isBangumi) record.mediaType = (record.mediaType && record.mediaType !== '视频') ? record.mediaType : PageData.resolveBangumiMediaType();

                const snapshots = Array.isArray(record.snapshots) ? record.snapshots : (record.snapshots = []);
                const latestSnapshot = snapshots.reduce((best, snap) =>
                    (!best || Number(snap.ts || 0) > Number(best.ts || 0)) ? snap : best, null);
                const duplicateWatch = !!latestSnapshot
                    && isDuplicateWatchBySettings(latestSnapshot, nowTs, parseFloat(progress) || 0);
                const snapshotData = {
                    ts: nowTs,
                    pos: completed ? duration : pos,
                    progress,
                    watchTimeStr: TimeTool.formatTimestamp(nowTs),
                    ...(completed ? { completed: true } : {}),
                    source: 'player'
                };
                if (duplicateWatch) {
                    // 刷新/重新进入同一视频时，更新最近一次观看快照，不重复追加快照和次数。
                    Object.assign(latestSnapshot, snapshotData);
                } else {
                    record.watchCount = Math.max(0, Number(record.watchCount) || 0) + 1;
                    RecordNormalizer.appendSnapshot(record, snapshotData);
                }
                if (pos >= CONFIG.SHORT_WATCH_MAX_POS_SEC || completed) record.hasReachedWatchThreshold = true;
                applyPlayerTitle(record, titleInfo);
                applyCollectionInfo(record, collectionInfo, context);
                CardDom.mergeAuthorMetadata(record, CardDom.extractAuthorFromVideoPage(context.isBangumi ? 'bangumi' : ''));
                record.lastTs = nowTs;
                record.lastProgress = progress;
                // 封面（5.16.0）：只在“记录封面”开启、且确实是当前这条路由时取。
                // 切换上一集（isSameRoute=false）时不读新页面的 DOM，避免把这一集的封面贴到上一集上。
                if (CONFIG.COVER_RECORD && isSameRoute && !record.pic) {
                    const cover = PageData.resolveCoverUrl();
                    if (cover) record.pic = cover;
                }

                let commitCompletion;
                const writeSucceeded = RecordStore.upsertRecord(key, record, {
                    onCommitted: completion => { commitCompletion = completion; },
                    ...(context.episodeKey ? {
                        episodeKey: context.episodeKey,
                        seasonKey: context.seasonKey || (Number(collectionInfo?.seasonId) > 0 ? `ss${Number(collectionInfo.seasonId)}` : ''),
                        seasonId: Number(context.seasonId) || Number(collectionInfo?.seasonId) || 0,
                        sectionTitle: collectionInfo?.sectionTitle || ''
                    } : {}),
                    partTitle: collectionInfo?.partTitle || '',
                    partNumber: collectionInfo?.partNumber || 0,
                    partTotal: collectionInfo?.partTotal || 0,
                    containerTitle: collectionInfo?.collectionTitle || '',
                    containerTitleVerified: collectionInfo?.collectionTitleVerified === true,
                    collectionKey: collectionInfo?.collectionKey || '',
                    smallCollectionTitle: collectionInfo?.smallCollectionTitle || '',
                    seasonTitleVerified: collectionInfo?.seasonTitleVerified === true,
                    collectionOrder: collectionInfo?.collectionOrder || 0,
                    ...(context.isBangumi && collectionInfo?.episodeNumberVerified !== true ? { disallowLegacyPartFallback: true } : {})
                });
                if (writeSucceeded !== true) {
                    // 写入被拒会让这次观看在面板上“看不见”，必须留在运行日志里。
                    reportCheckpointFailure(key, `检查点未提交（触发=${reason}）`);
                    console.warn(`${TAG} [播放记录] 本次检查点未写入，保留重试机会：${key}`, {
                        episodeKey: context.episodeKey || '',
                        seasonId: Number(context.seasonId) || Number(collectionInfo?.seasonId) || 0,
                        reason
                    });
                    return false;
                }
                pendingCheckpointSignatures.add(signature);
                commitCompletion.then(() => {
                    if (!disposed && activeRecordKey === key && sessionId === checkpointSessionId) {
                        if (!duplicateWatch) StorageApi.checkStorageWarn();
                        lastSavedCheckpoint = { key, pos, progress, completed, sessionId };
                        const playbackFloat = document.getElementById('bvh-status-float');
                        if ((!playbackFloat || playbackFloat.dataset.hasRecord !== 'true') && !playbackFloatRefreshedAfterSave) {
                            playbackFloatRefreshedAfterSave = true;
                            PlaybackUI.render();
                        }
                        if (completed) lastEndingSavedKey = key;
                    }
                }).catch(error => {
                    reportCheckpointFailure(key, `检查点落盘失败：${error?.message || String(error || '未知异常')}`);
                    console.warn(`${TAG} [播放记录] 检查点未完成落盘，保留重试机会：${key}`, error);
                })
                    .finally(() => pendingCheckpointSignatures.delete(signature));
                return true;
            } catch (error) {
                reportCheckpointFailure(String(context?.key || '未知键'), `保存检查点异常：${error?.message || String(error || '未知异常')}`);
                console.warn(`${TAG} [播放记录] 保存检查点失败：`, error);
                return false;
            } finally {
                isSavingCheckpoint = false;
            }
        };

        // 只识别当前视频及切换，不在这里写记录；同时把上一集的元数据和播放位置留在内存快照中。
        // 快照只是切换保护，不替代 GM 原始记录；真正保存时 readRecord 仍直接读当前 GM 存储。
        const loop = (refreshMetadata = false) => {
            if (!isActive()) return;
            if (skipInitialCycle) { skipInitialCycle = false; return; }
            const context = getCurrentContext();
            if (!context) {
                if (lastActiveContext) savePlaybackCheckpoint(lastActiveContext, 'switch');
                lastActiveContext = null;
                activeRecordKey = null;
                hasSavedSnapshotThisSession = false;
                lastSavedCheckpoint = null;
                endingWasVisible = false;
                contextMetadataKey = '';
                contextMetadataAt = 0;
                contextCollectionInfo = null;
                contextTitleInfo = null;
                return;
            }

            const keyChanged = activeRecordKey !== context.key;
            if (keyChanged) {
                if (lastActiveContext && lastActiveContext.key !== context.key) {
                    savePlaybackCheckpoint(lastActiveContext, 'switch');
                }
                resetForVideo(context.key);
                lastSavedCheckpoint = null;
                contextMetadataKey = '';
                contextMetadataAt = 0;
                contextCollectionInfo = null;
                contextTitleInfo = null;
            }

            const now = Date.now();
            if (contextMetadataKey !== context.key || refreshMetadata || now - contextMetadataAt >= Math.max(1000, Number(CONFIG.RECORD_INTERVAL) || 5000)) {
                const routeParsed = RecordKey.parse(window.location.href);
                if (routeParsed && routeParsed.key === context.key) {
                    const currentInfo = getCurrentCollectionInfo();
                    if (!context.episodeKey || currentInfo?.episodeKey === context.episodeKey) {
                        contextCollectionInfo = currentInfo;
                        contextTitleInfo = getCurrentPlayerTitle(currentInfo);
                    } else {
                        contextCollectionInfo = null;
                        contextTitleInfo = null;
                    }
                }
                contextMetadataKey = context.key;
                contextMetadataAt = now;
            }

            // 仅采集数值快照，不进行存储写入；即使 B 站复用同一个 video 节点，切换保存也不会读到新集的 currentTime。
            lastActiveContext = {
                ...context,
                collectionInfo: contextCollectionInfo,
                titleInfo: contextTitleInfo,
                sampledPos: Number(context.video.currentTime),
                sampledDuration: Number(context.video.duration),
                sampledAt: now
            };
            lastVideoElement = context.video;
        };

        const onSeasonResolved = event => {
            if (!isActive()) return;
            const detail = event?.detail || {};
            const episodeKey = String(detail.episodeKey || '').toLowerCase();
            const seasonId = Number(detail.seasonId) || 0;
            if (!RecordKey.isEpisodeKey(episodeKey) || seasonId < 1000) return;
            const active = lastActiveContext;
            if (!active || active.episodeKey !== episodeKey || !active.video?.paused) return;
            const parsed = RecordKey.parse(window.location.href);
            if (!parsed || parsed.key !== episodeKey) return;
            const freshContext = getCurrentContext();
            if (!freshContext || freshContext.episodeKey !== episodeKey) return;
            // 事件到达时 URL 仍指向同一集，使用新鲜季 ID 和播放器状态重试此前失败的暂停保存。
            freshContext.seasonId = seasonId;
            freshContext.seasonKey = `ss${seasonId}`;
            savePlaybackCheckpoint(freshContext, 'pause');
        };
        window.addEventListener('bvh-bangumi-season-resolved', onSeasonResolved);

        let attachedVideo = null;
        const videoHandlers = {
            playing: () => loop(true),
            timeupdate: () => loop(),
            pause: () => {
                if (!isActive()) return;
                const context = getCurrentContext();
                if (context && context.video === attachedVideo && context.key === activeRecordKey) savePlaybackCheckpoint(context, 'pause');
            },
            ended: () => {
                if (!isActive()) return;
                const context = getCurrentContext();
                if (context && context.video === attachedVideo) savePlaybackCheckpoint(context, 'ended');
            }
        };
        const detachVideoEvents = () => {
            if (!attachedVideo) return;
            for (const [event, handler] of Object.entries(videoHandlers)) {
                attachedVideo.removeEventListener(event, handler);
            }
            attachedVideo = null;
        };
        const attachVideoEvents = () => {
            if (!isActive()) return;
            const video = getPlayableMediaElement();
            if (attachedVideo !== video) {
                if (lastActiveContext) savePlaybackCheckpoint(lastActiveContext, 'switch');
                detachVideoEvents();
                if (!video) return;
                attachedVideo = video;
                for (const [event, handler] of Object.entries(videoHandlers)) {
                    video.addEventListener(event, handler);
                }
                lastVideoElement = video;
            }
            if (!video) return;
            loop();
        };

        let mutationFrame = 0;
        let collectionRepairQueued = false;
        const observer = new MutationObserver(mutations => {
            if (!isActive()) return;
            // B 站播放器会连续改写 DOM；同一帧只处理一次，避免每个小节点变化都读播放器元数据。
            const childMutations = mutations.filter(mutation => mutation.type === 'childList');
            if (!childMutations.length) return;
            const collectionChanged = childMutations.some(mutation => {
                const target = mutation.target?.nodeType === 1 ? mutation.target : mutation.target?.parentElement;
                if (target?.closest?.('.video-pod__list, .video-pod__body')) return true;
                return [...(mutation.addedNodes || []), ...(mutation.removedNodes || [])].some(node =>
                    node.nodeType === 1 && (node.matches?.('.video-pod') || node.querySelector?.('.video-pod'))
                );
            });
            collectionRepairQueued = collectionRepairQueued || collectionChanged;
            if (mutationFrame) return;
            mutationFrame = requestAnimationFrame(() => {
                mutationFrame = 0;
                if (!isActive()) return;
                attachVideoEvents();
                loop();
                if (collectionRepairQueued) {
                    collectionRepairQueued = false;
                    scheduleCollectionRepair(500);
                }
            });
        });
        if (document.body) observer.observe(document.body, { childList: true, subtree: true });

        recordTimer = setInterval(() => {
            if (!isActive()) return;
            attachVideoEvents();
            loop(true);
        }, CONFIG.RECORD_INTERVAL);

        const onBeforeUnload = () => {
            if (!disposed && lastActiveContext) savePlaybackCheckpoint(lastActiveContext, 'exit');
        };
        window.addEventListener('beforeunload', onBeforeUnload);

        const cleanup = (reason = 'switch') => {
            if (disposed) return;
            if (lastActiveContext) savePlaybackCheckpoint(lastActiveContext, reason);
            disposed = true;
            requests.abort();
            clearInterval(recordTimer);
            if (collectionRepairTimer !== null) clearTimeout(collectionRepairTimer);
            if (mutationFrame) cancelAnimationFrame(mutationFrame);
            observer.disconnect();
            detachVideoEvents();
            window.removeEventListener('bvh-bangumi-season-resolved', onSeasonResolved);
            window.removeEventListener('beforeunload', onBeforeUnload);
            lastActiveContext = null;
            lastVideoElement = null;
        };
        try {
            attachVideoEvents();
            loop();
            scheduleCollectionRepair(1600);
        } catch (error) {
            cleanup();
            throw error;
        }
        return cleanup;
    }

    // ── 直播记录器：路由变化时记一条进入直播间的快照（直播没有进度概念） ──
    function startLiveRecorder() {
        if (!/^https:\/\/live\.bilibili\.com\//.test(location.href)) return;

        let disposed = false;
        const recorderUrl = location.href;
        let lastKey = null;
        let lastRoute = '';

        const recordOnce = () => {
            if (disposed || location.href !== recorderUrl) return;
            const parsed = RecordKey.parse(window.location.href);
            if (!parsed || !parsed.isLive) return;
            const key = parsed.key;
            const route = location.pathname + location.search;
            if (key === lastKey && route === lastRoute) return;
            lastKey = key;
            lastRoute = route;

            const nowTs = TimeTool.now();
            const record = RecordNormalizer.normalize(GM_getValue(key)) || {
                title: null,
                lastTs: 0,
                lastProgress: '0%',
                watchCount: 0,
                snapshots: [],
                hasReachedWatchThreshold: false
            };
            record.title = document.title.replace('_哔哩哔哩_bilibili', '') || record.title;
            record.mediaType = '直播';
            record.watchCount = Math.max(0, Number(record.watchCount) || 0) + 1;
            record.lastTs = nowTs;
            record.lastProgress = '0%';
            record.hasReachedWatchThreshold = true;

            if (!Array.isArray(record.snapshots)) record.snapshots = [];
            record.snapshots.push({
                ts: nowTs,
                pos: null,
                progress: '0%',
                watchTimeStr: TimeTool.formatTimestamp(nowTs),
                // 直播页与播放页同属"自动获取"，显式标注，不再依赖缺省推断
                source: 'player'
            });
            record.snapshots = RecordNormalizer.keepSnapshotsWithinLimit(record.snapshots);
            // 封面（5.16.0）：直播页没有 og:image，靠 PageData 里的 .room-cover 兜底；
            // 拿不到就留空，等用户点“补齐封面”时走 room_id 接口补。
            if (CONFIG.COVER_RECORD && !record.pic) {
                const cover = PageData.resolveCoverUrl();
                if (cover) record.pic = cover;
            }
            RecordStore.set(key, record);
        };

        const recordTimer = setTimeout(recordOnce, 800);
        return () => {
            if (disposed) return;
            disposed = true;
            clearTimeout(recordTimer);
        };
    }

    // ── 卡片角标：IntersectionObserver 给已看过的视频卡片盖『已观看 ×N』章 ──
    // 【模块 M22 · 采集层：视频卡片观看记录标记】
    // 扫描已适配页面中的视频卡片，匹配本地记录并在卡片上显示相应标记/信息。
    // 页面内容常由前端动态加载，因此需要处理后续新增的卡片；标记操作只改变展示层，不改观看记录。
    function startCardBadgeRenderer() {
        const observerOptions = { root: null, rootMargin: '100px', threshold: 0.1 };
        const cardSelector = '.bili-video-card';
        // 角标只查现有 HistoryViewIndex，不再在主页面/搜索页反复读取全部 GM 存储。
        // 索引每次重建/增量更新都会替换 _index；按索引对象缓存 BV、单集、整季映射。
        // 当前索引里没有对应条目时直接跳过，不为角标查询触发全量读取或扫描。
        const badgeIndexCache = { source: null, byBv: new Map(), byKey: new Map(), bySeason: new Map() };
        const invalidateBadgeIndex = () => { badgeIndexCache.source = null; };
        window.addEventListener(RECORD_CHANGE_EVENT, invalidateBadgeIndex);
        // 每个网页标签都有独立的脚本运行环境，不能假设历史面板已替本页初始化索引。
        // ensure() 优先读取已保存索引；缺失时只启动一次现有的后台分批重建，不在每张卡片查询时重建。
        HistoryViewIndex.ensure();

        const getBadgeIndex = () => {
            const index = HistoryViewIndex._index;
            if (!index || !index.itemsByKey || typeof index.itemsByKey !== 'object') return null;
            if (badgeIndexCache.source === index) return badgeIndexCache;

            const byBv = new Map();
            const byKey = new Map();
            const bySeason = new Map();
            const add = (map, id, item) => {
                if (!id) return;
                const normalizedId = String(id).toLowerCase();
                if (!map.has(normalizedId)) map.set(normalizedId, []);
                map.get(normalizedId).push(item);
            };
            const toBadgeRecord = item => ({
                key: item.key || '',
                title: item.partTitle || item.title || '',
                authorName: item.authorName || '',
                watchCount: Math.max(0, Number(item.watchCount) || 0),
                lastTs: Number(item.lastTs) || 0,
                // 角标必须从索引项读取真实进度；此前漏传 lastProgress，导致所有普通视频都回退成 0%。
                // 兼容旧索引项：若顶层进度缺失，再从最新快照取值。
                lastProgress: item.lastProgress || (Array.isArray(item.snapshots)
                    ? item.snapshots.slice().sort((a, b) => Number(b?.ts || 0) - Number(a?.ts || 0))[0]?.progress
                    : '') || '0%',
                collectionTitle: item.collectionTitle || '',
                collectionKey: item.collectionKey || item.containerKey || item.key || '',
                snapshots: Array.isArray(item.snapshots) ? item.snapshots : [],
                mediaType: item.mediaType || '',
                seasonId: Number(item.seasonId) || 0
            });

            Object.values(index.itemsByKey).forEach(item => {
                if (!item || typeof item !== 'object') return;
                const key = String(item.key || '').toLowerCase();
                if (key) add(byKey, key, toBadgeRecord(item));

                const rawBv = String(item.bvKey || item.key || '').match(/^(BV[a-zA-Z0-9]+)/i);
                if (rawBv) add(byBv, rawBv[1], toBadgeRecord(item));

                const seasonKey = String(item.containerKey || '').match(/^ss\d+$/i)?.[0]
                    || (Number(item.seasonId) > 0 ? `ss${Number(item.seasonId)}` : '');
                if (seasonKey) add(bySeason, seasonKey, toBadgeRecord(item));
            });
            const sortRecords = map => map.forEach(items => items.sort((a, b) => Number(b.lastTs || 0) - Number(a.lastTs || 0)));
            sortRecords(byBv);
            sortRecords(byKey);
            sortRecords(bySeason);
            badgeIndexCache.source = index;
            badgeIndexCache.byBv = byBv;
            badgeIndexCache.byKey = byKey;
            badgeIndexCache.bySeason = bySeason;
            return badgeIndexCache;
        };

        const getBadgeRecordsForBv = bvid => {
            if (!bvid) return [];
            const index = getBadgeIndex();
            return index ? (index.byBv.get(String(bvid).toLowerCase()) || []).slice() : [];
        };
        const videoLinkSelector = 'a[href*="/video/BV"], a[href*="/bangumi/play/ss"], a[href*="/bangumi/play/ep"], a[href*="live.bilibili.com/"]';

        const getVideoLink = target => {
            if (target.matches?.(videoLinkSelector)) return target;
            return target.querySelector(
                '.bili-video-card__image--link[href*="/video/BV"], a[href*="/video/BV"], a[href*="/bangumi/play/ss"], a[href*="/bangumi/play/ep"], a[href*="live.bilibili.com/"]'
            );
        };

        const getCover = target => {
            if (target.matches?.('.bili-video-card__image, .pic, .cover')) return target;
            return target.querySelector('.bili-video-card__image, .pic, .cover');
        };

        const getBadgeRecordsForEpisode = epKey => {
            const index = getBadgeIndex();
            return index ? (index.byKey.get(String(epKey || '').toLowerCase()) || []).slice() : [];
        };

        const getBadgeRecordsForSeason = seasonKey => {
            const index = getBadgeIndex();
            if (!index) return [];
            const wanted = String(seasonKey || '').toLowerCase();
            const parts = (index.bySeason.get(wanted) || []).slice();
            // 兼容旧索引中整季记录本身没有展开为分集条目的情况；只读取该季的直接索引项。
            if (!parts.length) return (index.byKey.get(wanted) || []).slice();
            return parts;
        };

        const renderOneCard = target => {
            const link = getVideoLink(target);
            const parsed = link && RecordKey.parse(link.href);
            const container = getCover(target);
            if (!parsed || !container) return;

            let lookupKey = parsed.isBangumi ? parsed.key : parsed.bvid;
            let displayId = parsed.isBangumi ? parsed.key : parsed.bvid;
            let records = parsed.isBangumi
                ? (parsed.isEpisode ? getBadgeRecordsForEpisode(parsed.key) : parsed.isSeason ? getBadgeRecordsForSeason(parsed.key) : (getBadgeIndex()?.byKey.get(String(lookupKey).toLowerCase()) || []).slice())
                : getBadgeRecordsForBv(parsed.bvid);

            if (!records.length) {
                container.querySelectorAll('.bvh-tag, .bvh-progress-container').forEach(node => node.remove());
                delete target.dataset.bvhRenderSignature;
                return;
            }

            const bestRec = records[0];
            // 普通视频维持“观看次数 + 上次进度 + 封面底部进度条”；
            // 只有同 BV 的 ?p=N 分P、番剧/电视剧条目才仅显示总观看次数。
            const totalWatchCount = records.reduce((sum, item) => sum + Math.max(0, Number(item.watchCount) || 0), 0);
            const isPagedPart = /[?&]p=\d+/i.test(String(link.href || '')) || /\?p=\d+$/i.test(String(parsed.key || ''));
            const isSeriesMedia = records.some(item => /番剧|电视剧/.test(String(item.mediaType || '')))
                || records.some(item => Number(item.seasonId) > 0);
            const totalOnly = !!parsed.isBangumi || isPagedPart || isSeriesMedia;
            const progressText = bestRec.lastProgress || '0%';
            const signature = `${displayId}|${records.map(item => `${item.key}:${item.watchCount}:${item.lastTs || 0}:${item.lastProgress || '0%'}`).join(',')}|${totalWatchCount}|${totalOnly}`;
            if (target.dataset.bvhRenderSignature === signature
                && container.querySelector('.bvh-tag')
                && (totalOnly ? !container.querySelector('.bvh-progress-container') : !!container.querySelector('.bvh-progress-container'))) return;

            container.querySelectorAll('.bvh-tag, .bvh-progress-container').forEach(node => node.remove());
            container.style.position = 'relative';

            const tag = document.createElement('div');
            tag.className = 'bvh-tag';
            tag.textContent = totalOnly ? `总观看 ${totalWatchCount} 次` : `已观看 ×${Math.max(0, Number(bestRec.watchCount) || 0)} ${progressText}`;
            tag.title = totalOnly
                ? `记录：${displayId}，观看总次数：${totalWatchCount} 次${bestRec.authorName ? `，作者：${bestRec.authorName}` : ''}`
                : `记录：${displayId}，作者：${bestRec.authorName || '作者未知'}，观看次数：${Math.max(0, Number(bestRec.watchCount) || 0)}，上次进度：${progressText}`;

            container.append(tag);
            if (!totalOnly) {
                const progress = document.createElement('div');
                progress.className = 'bvh-progress-container';
                const bar = document.createElement('div');
                bar.className = 'bvh-progress-bar';
                bar.style.width = progressText;
                progress.appendChild(bar);
                container.appendChild(progress);
            }
            target.dataset.bvhRenderSignature = signature;
        };

        const refreshAllBadges = () => {
            badgeIndexCache.source = null;
            document.querySelectorAll(cardSelector).forEach(card => renderOneCard(card));
            // 兼容不在 .bili-video-card 容器内、由其他已适配页面单独识别的链接。
            document.querySelectorAll(videoLinkSelector).forEach(link => {
                if (!link.closest(cardSelector)) renderOneCard(link);
            });
        };
        window.addEventListener('bvh-history-index-updated', refreshAllBadges);

        const cardObserver = new IntersectionObserver(entries => {
            entries.forEach(({ target, isIntersecting }) => {
                if (isIntersecting) renderOneCard(target);
            });
        }, observerOptions);

        const observeCards = (root = document) => {
            if (!(root instanceof Element) && root !== document) return;
            const targets = new Set();
            if (root instanceof Element && root.matches(cardSelector)) targets.add(root);
            root.querySelectorAll?.(cardSelector).forEach(card => targets.add(card));
            const anchors = [];
            if (root instanceof Element && root.matches(videoLinkSelector)) anchors.push(root);
            root.querySelectorAll?.(videoLinkSelector).forEach(link => anchors.push(link));
            anchors.forEach(link => { if (!link.closest(cardSelector)) targets.add(link); });

            targets.forEach(target => {
                if (target.dataset.bvhObserved === 'true') return;
                target.dataset.bvhObserved = 'true';
                cardObserver.observe(target);
            });
        };

        observeCards();
        let cardObserveFrame = 0;
        const cardObserveRoots = new Set();
        const cardMutationObserver = new MutationObserver(mutations => {
            mutations.forEach(mutation => mutation.addedNodes.forEach(node => {
                if (node.nodeType === Node.ELEMENT_NODE) cardObserveRoots.add(node);
            }));
            if (cardObserveFrame || !cardObserveRoots.size) return;
            cardObserveFrame = requestAnimationFrame(() => {
                cardObserveFrame = 0;
                const roots = [...cardObserveRoots];
                cardObserveRoots.clear();
                roots.forEach(observeCards);
            });
        });
        cardMutationObserver.observe(document.body, { childList: true, subtree: true });

        const getSeasonKeyFromCard = (card, fallbackKey) => {
            const ssLink = card?.querySelector?.('a[href*="/bangumi/play/ss"]');
            if (ssLink) {
                const m = String(ssLink.getAttribute('href') || '').match(/\/bangumi\/play\/(ss\d+)/i);
                if (m) return m[1].toLowerCase();
            }
            return RecordKey.isSeasonKey(fallbackKey || '') ? String(fallbackKey).toLowerCase() : null;
        };
        const resolveSeasonKeyForChanged = changedKey => {
            if (RecordKey.isSeasonKey(changedKey)) return changedKey.toLowerCase();
            if (!RecordKey.isEpisodeKey(changedKey)) return null;
            const rec = RecordNormalizer.normalize(GM_getValue(changedKey));
            const sid = Number(rec?.seasonId);
            return Number.isFinite(sid) && sid > 0 ? `ss${sid}` : null;
        };
        const cardMatchesChangedKey = (target, link, changedKey) => {
            const parsed = link && RecordKey.parse(link.href);
            if (!parsed) return false;
            const cardKey = String(parsed.key || '').toLowerCase();
            const changed = String(changedKey || '').toLowerCase();
            if (cardKey === changed) return true;
            if (RecordKey.isBangumiKey(cardKey) && RecordKey.isBangumiKey(changed)) {
                const cardSeason = getSeasonKeyFromCard(target.closest?.(cardSelector) || target, parsed.key);
                const changedSeason = resolveSeasonKeyForChanged(changed);
                if (cardSeason && changedSeason && cardSeason === changedSeason) return true;
            }
            return false;
        };

        const onRecordChanged = event => {
            const changedKey = event.detail?.key || event.detail?.bvid;
            if (!changedKey) return;
            document.querySelectorAll(`${cardSelector}, ${videoLinkSelector}`).forEach(target => {
                const link = getVideoLink(target);
                if (link && cardMatchesChangedKey(target, link, changedKey)) renderOneCard(target);
            });
        };
        window.addEventListener(RECORD_CHANGE_EVENT, onRecordChanged);

        window.addEventListener('beforeunload', () => {
            cardMutationObserver.disconnect();
            if (cardObserveFrame) cancelAnimationFrame(cardObserveFrame);
            cardObserver.disconnect();
            window.removeEventListener(RECORD_CHANGE_EVENT, onRecordChanged);
            window.removeEventListener(RECORD_CHANGE_EVENT, invalidateBadgeIndex);
            window.removeEventListener('bvh-history-index-updated', refreshAllBadges);
        }, { once: true });
    }

    // ── 通用拖拽：RAF 缓动 + pointer 事件 + 边界钳制，统一 makeDockableFloat 和 dragBar 的实现。
    //     options:
    //       - margin          边界留白（默认 8）
    //       - easing          缓动系数（默认 0.22）
    //       - threshold       停止缓动的距离阈值（默认 0.45）
    //       - preventDefault  是否在 pointerdown 时 preventDefault（dragBar 用 true）
    //       - animateOnEnd    pointerup 后是否缓动到目标；false 表示吸附（Dock 浮窗用 false）
    //       - suppressClickAfterDrag  拖拽后是否吞掉 click（Dock 浮窗用 true）
    //       - canStart(event, el)  自定义判断是否允许开始拖拽
    //       - onStart(callback)  pointerdown 且未命中按钮时触发
    //       - onEnd(didMove, target, el) pointerup/pointercancel 时触发
    //     返回 { isDragging, getDidMove }
    // 【模块 M23 · 交互层：通用拖动交互】
    // 让指定浮层通过 handle 拖动，并按 options 处理边界、移动状态等交互细节。
    // 拖动起点与点击/跳转行为需要区分，避免用户只是点击悬浮窗时被误判为拖拽。
    function makeDraggable(el, handle, options = {}) {
        const {
            margin = 8,
            allowFlushLeft = false,
            easing = 0.22,
            threshold = 0.45,
            preventDefault = false,
            animateOnEnd = true,
            suppressClickAfterDrag = false,
            transformDuringDrag = false,
            canStart = null,
            onStart = null,
            onEnd = null
        } = options;

        let drag = null;
        let didMove = false;
        let raf = 0;
        let current = null;
        let target = null;

        const clampLeft = (v, width = el.offsetWidth) => Math.max(allowFlushLeft ? 0 : margin, Math.min(window.innerWidth - width - margin, v));
        const clampTop = (v, height = el.offsetHeight) => Math.max(margin, Math.min(window.innerHeight - height - margin, v));

        const animate = () => {
            raf = 0;
            if (!current || !target) return;
            current.left += (target.left - current.left) * easing;
            current.top += (target.top - current.top) * easing;
            if (transformDuringDrag && drag) {
                const original = drag.originalTransform && drag.originalTransform !== 'none' ? `${drag.originalTransform} ` : '';
                el.style.transform = `${original}translate3d(${current.left - drag.left}px, ${current.top - drag.top}px, 0)`;
            } else {
                el.style.left = `${current.left}px`;
                el.style.top = `${current.top}px`;
            }
            const remaining = Math.abs(target.left - current.left) + Math.abs(target.top - current.top);
            if (remaining > threshold) {
                raf = requestAnimationFrame(animate);
            } else {
                current = { ...target };
                if (!(transformDuringDrag && drag)) {
                    el.style.left = `${target.left}px`;
                    el.style.top = `${target.top}px`;
                }
                if (!drag) {
                    current = null;
                    target = null;
                    el.style.transition = '';
                }
            }
        };

        handle.addEventListener('pointerdown', e => {
            if (el.dataset.bvhResizeActive === 'true') return;
            if (e.button !== 0) return;
            if (e.target.closest('button, input, textarea, select, a')) return;
            if (canStart && !canStart(e, el)) return;
            const rect = el.getBoundingClientRect();
            drag = {
                pointerId: e.pointerId,
                x: e.clientX, y: e.clientY,
                left: rect.left, top: rect.top,
                width: rect.width, height: rect.height,
                originalTransform: el.style.transform
            };
            current = { left: rect.left, top: rect.top };
            target = { left: rect.left, top: rect.top };
            didMove = false;
            if (raf) { cancelAnimationFrame(raf); raf = 0; }
            // 先把当前屏幕坐标写回 left/top，再解除 bottom 约束；否则初次拖动时浏览器会重新计算位置，面板会闪跳。
            el.style.transition = 'none';
            el.style.left = `${rect.left}px`;
            el.style.top = `${rect.top}px`;
            el.style.bottom = 'auto';
            // Window-level move/up listeners track the pointer without changing its event target.
            if (preventDefault) e.preventDefault();
            if (onStart) onStart(el);
        });

        const move = e => {
            if (!drag || e.pointerId !== drag.pointerId) return;
            const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
            if (!didMove && Math.abs(dx) + Math.abs(dy) > 4) {
                didMove = true;
                el.classList.add(transformDuringDrag ? 'bvh-compositor-dragging' : 'bvh-dragging');
            }
            if (!didMove) return;
            target.left = clampLeft(drag.left + dx, drag.width);
            target.top = clampTop(drag.top + dy, drag.height);
            if (!raf) raf = requestAnimationFrame(animate);
        };

        const end = e => {
            if (!drag || (e?.pointerId != null && e.pointerId !== drag.pointerId)) return;
            const finishedDrag = drag;
            const completedTarget = target ? { ...target } : null;
            drag = null;
            el.classList.remove('bvh-dragging', 'bvh-compositor-dragging');
            if (transformDuringDrag && target) {
                if (raf) { cancelAnimationFrame(raf); raf = 0; }
                target.left = clampLeft(target.left, finishedDrag.width);
                target.top = clampTop(target.top, finishedDrag.height);
                el.style.left = `${target.left}px`;
                el.style.top = `${target.top}px`;
                el.style.transform = finishedDrag.originalTransform;
                current = null;
                target = null;
                el.style.transition = '';
            } else if (animateOnEnd && target) {
                target.left = clampLeft(target.left);
                target.top = clampTop(target.top);
                if (!raf) raf = requestAnimationFrame(animate);
            } else {
                el.style.transition = 'none';
                if (target) {
                    target.left = clampLeft(target.left);
                    target.top = clampTop(target.top);
                }
            }
            if (onEnd) onEnd(didMove, completedTarget, el);
        };
        // Window-level listeners keep the interaction alive if pointer capture is rejected or lost.
        window.addEventListener('pointermove', move, { passive: !preventDefault });
        window.addEventListener('pointerup', end);
        window.addEventListener('pointercancel', end);
        handle.addEventListener('lostpointercapture', end);
        window.addEventListener('blur', () => end());

        if (suppressClickAfterDrag) {
            el.addEventListener('click', e => {
                if (didMove) {
                    e.preventDefault();
                    e.stopPropagation();
                    didMove = false;
                }
            }, true);
        }

        return {
            isDragging: () => !!drag,
            getDidMove: () => didMove
        };
    }

    function positionSearchHelp(help, button) {
        const rect = button.getBoundingClientRect();
        const margin = 16;
        const left = Math.max(margin, Math.min(window.innerWidth - help.offsetWidth - margin, rect.right - help.offsetWidth));
        const below = rect.bottom + 8;
        const top = below + help.offsetHeight <= window.innerHeight - margin
            ? below : Math.max(margin, rect.top - help.offsetHeight - 8);
        help.style.left = `${left}px`;
        help.style.top = `${top}px`;
    }

    // 为指定卡片提供原生尺寸调整，并把用户最后一次调整的宽高保存到脚本本地设置。
    // 【模块 M24 · 交互层：浮窗尺寸记忆】
    // 小入口卡片与两个历史搜索面板分别保存尺寸，避免不同页面相互覆盖。
    // 仅在用户拖动右下角调整尺寸后写入设置，普通内容变化不会覆盖用户偏好。
    function setupPersistentResize(el, storageKey, options = {}) {
        if (!el) return;
        const {
            minWidth = 240, minHeight = 180,
            maxWidth = Math.max(minWidth, window.innerWidth - 16),
            maxHeight = Math.max(minHeight, window.innerHeight - 16),
            skipWhenDocked = false
        } = options;
        // 不再使用浏览器原生 resize：原生抓手会让超长列表在每一帧跟着重排，且不同浏览器事件表现不一致。
        // 改用独立的轻量抓手；拖动期间隐藏内容树，只更新面板宽高，结束后一次性保存。
        el.style.resize = 'none';
        el.style.overflow = 'hidden';
        el.style.boxSizing = 'border-box';
        el.style.minWidth = `${minWidth}px`;
        el.style.minHeight = `${minHeight}px`;
        el.style.maxWidth = `${Math.max(minWidth, Math.min(maxWidth, window.innerWidth - 16))}px`;
        el.style.maxHeight = `${Math.max(minHeight, Math.min(maxHeight, window.innerHeight - 16))}px`;
        el.dataset.bvhResizable = 'true';

        const clampSize = (width, height) => ({
            width: Math.max(minWidth, Math.min(Number(width) || minWidth, window.innerWidth - 16, maxWidth)),
            height: Math.max(minHeight, Math.min(Number(height) || minHeight, window.innerHeight - 16, maxHeight))
        });
        try {
            const saved = GM_getValue(storageKey, null);
            if (saved && Number(saved.width) > 0 && Number(saved.height) > 0) {
                const size = clampSize(saved.width, saved.height);
                el.style.width = `${size.width}px`;
                el.style.height = `${size.height}px`;
            }
        } catch (_) { /* 读取尺寸设置失败时使用默认尺寸 */ }

        let resizeStarted = false;
        let startX = 0, startY = 0, startWidth = 0, startHeight = 0;
        let startLeft = 0, startTop = 0;
        let resizeRaf = 0;
        let pendingWidth = 0, pendingHeight = 0;
        let resizePointerId = null;
        let resizePreview = null;
        let originalVisibility = '';

        let handle = el.querySelector(':scope > .bvh-resize-handle');
        if (!handle) {
            handle = document.createElement('div');
            handle.className = 'bvh-resize-handle';
            handle.setAttribute('aria-hidden', 'true');
            el.appendChild(handle);
        }

        // 拖动期间只更新独立预览框，不逐帧改变真实面板尺寸；真正宽高只在松开时应用一次。
        const applyPendingSize = () => {
            resizeRaf = 0;
            if (!resizeStarted || !el.isConnected || !resizePreview) return;
            const size = clampSize(pendingWidth, pendingHeight);
            resizePreview.style.width = `${size.width}px`;
            resizePreview.style.height = `${size.height}px`;
            const label = resizePreview.firstElementChild;
            if (label) label.textContent = `${Math.round(size.width)} × ${Math.round(size.height)}`;
        };
        const finishResize = event => {
            if (!resizeStarted || (event?.pointerId != null && resizePointerId != null && event.pointerId !== resizePointerId)) return;
            resizeStarted = false;
            resizePointerId = null;
            if (resizeRaf) {
                cancelAnimationFrame(resizeRaf);
                resizeRaf = 0;
            }
            // pointerup 可能早于下一帧；直接应用最后一次尺寸，避免丢掉最后几像素。
            const finalSize = clampSize(pendingWidth, pendingHeight);
            el.style.width = `${finalSize.width}px`;
            el.style.height = `${finalSize.height}px`;
            el.classList.remove('bvh-resizing');
            el.style.visibility = originalVisibility;
            if (resizePreview) {
                resizePreview.remove();
                resizePreview = null;
            }
            delete el.dataset.bvhResizeActive;
            try { handle.releasePointerCapture?.(event?.pointerId); } catch (_) { /* 指针捕获可能已自动释放 */ }
            el.dispatchEvent(new CustomEvent('bvh-resize-end', { bubbles: false }));
            const rect = el.getBoundingClientRect();
            const size = clampSize(rect.width, rect.height);
            el.style.width = `${size.width}px`;
            el.style.height = `${size.height}px`;
            try { GM_setValue(storageKey, { width: Math.round(size.width), height: Math.round(size.height) }); }
            catch (_) { /* 尺寸记忆失败不影响卡片使用 */ }
        };
        handle.addEventListener('pointerdown', event => {
            if (event.button !== 0 || resizeStarted || (skipWhenDocked && el.classList.contains('bvh-docked'))) return;
            event.preventDefault();
            event.stopPropagation();
            const rect = el.getBoundingClientRect();
            resizeStarted = true;
            resizePointerId = event.pointerId;
            startX = event.clientX;
            startY = event.clientY;
            startWidth = rect.width;
            startHeight = rect.height;
            startLeft = rect.left;
            startTop = rect.top;
            pendingWidth = startWidth;
            pendingHeight = startHeight;
            originalVisibility = el.style.visibility;
            resizePreview = document.createElement('div');
            resizePreview.className = 'bvh-resize-preview';
            Object.assign(resizePreview.style, {
                position: 'fixed', left: `${startLeft}px`, top: `${startTop}px`,
                width: `${startWidth}px`, height: `${startHeight}px`, boxSizing: 'border-box',
                zIndex: '2147483647', pointerEvents: 'none', overflow: 'hidden',
                borderRadius: '12px', boxShadow: 'none',
                backdropFilter: 'none', webkitBackdropFilter: 'none'
            });
            const previewLabel = document.createElement('div');
            previewLabel.textContent = `${Math.round(startWidth)} × ${Math.round(startHeight)}`;
            Object.assign(previewLabel.style, {
                position: 'absolute', left: '12px', top: '10px',
                font: '600 13px/1.4 sans-serif', whiteSpace: 'nowrap'
            });
            resizePreview.appendChild(previewLabel);
            document.body.appendChild(resizePreview);
            el.style.visibility = 'hidden';
            el.classList.add('bvh-resizing');
            if (el.id === 'bvh-history-panel') el.dataset.bvhUserPositioned = 'true';
            el.dataset.bvhResizeActive = 'true';
            handle.setPointerCapture?.(event.pointerId);
            el.dispatchEvent(new CustomEvent('bvh-resize-start', { bubbles: false }));
        });
        handle.addEventListener('pointermove', event => {
            if (!resizeStarted || event.pointerId !== resizePointerId) return;
            event.preventDefault();
            pendingWidth = startWidth + event.clientX - startX;
            pendingHeight = startHeight + event.clientY - startY;
            if (!resizeRaf) resizeRaf = requestAnimationFrame(applyPendingSize);
        });
        handle.addEventListener('pointerup', finishResize);
        handle.addEventListener('pointercancel', finishResize);
        // 兜底处理指针在拖动中离开抓手/面板的情况。
        window.addEventListener('pointerup', finishResize, true);
        window.addEventListener('pointercancel', finishResize, true);
        window.addEventListener('resize', () => {
            if (!el.isConnected || resizeStarted) return;
            const rect = el.getBoundingClientRect();
            const size = clampSize(rect.width, rect.height);
            el.style.maxWidth = `${Math.max(minWidth, Math.min(maxWidth, window.innerWidth - 16))}px`;
            el.style.maxHeight = `${Math.max(minHeight, Math.min(maxHeight, window.innerHeight - 16))}px`;
            if (rect.width > window.innerWidth - 16 || rect.height > window.innerHeight - 16) {
                el.style.width = `${size.width}px`;
                el.style.height = `${size.height}px`;
            }
        });
    }

    // ── 历史页面板底部按钮条：内部框架尺寸 ──
    // 为什么放设置里而不是放面板上：按钮条在面板内部，外面既拖不到也点不准，误触只会改到别的控件。
    // 面板整体宽高不在这里——那个直接拖面板右下角边框就能调。
    const HP_ACTIONS_HEIGHT_KEY = 'BVH_HP_ACTIONS_HEIGHT_V1';
    const HP_ACTIONS_HEIGHT = { min: 24, max: 56, default: 34 };

    // 读取记住的按钮高度；越界或存坏了回默认值。
    function readHpActionsHeight() {
        let saved;
        try { saved = Number(GM_getValue(HP_ACTIONS_HEIGHT_KEY, HP_ACTIONS_HEIGHT.default)); }
        catch (_) { saved = HP_ACTIONS_HEIGHT.default; }
        if (!Number.isFinite(saved)) return HP_ACTIONS_HEIGHT.default;
        return Math.round(Math.max(HP_ACTIONS_HEIGHT.min, Math.min(HP_ACTIONS_HEIGHT.max, saved)));
    }

    // 改一个 CSS 变量就够了：按钮样式里 min-height 读的就是它，历史页与播放页两处共用。
    function applyHpActionsHeight(px) {
        const numeric = Number(px);
        const height = Number.isFinite(numeric)
            ? Math.round(Math.max(HP_ACTIONS_HEIGHT.min, Math.min(HP_ACTIONS_HEIGHT.max, numeric)))
            : HP_ACTIONS_HEIGHT.default;
        document.documentElement.style.setProperty('--bvh-hp-actions-btn-height', `${height}px`);
        return height;
    }

    function writeHpActionsHeight(px) {
        const height = applyHpActionsHeight(px);
        try { GM_setValue(HP_ACTIONS_HEIGHT_KEY, height); }
        catch (_) { /* 记住失败不影响本次显示 */ }
        return height;
    }

    // 预览：把历史页面板半透明地浮到最上层，并对指针“透明”——鼠标点上去会直接穿透到下面的设置窗口。
    // 这样既能看清真实按钮条高度，又不会挡住、拖不动设置页；面板原本关着的，预览结束自动关回去，
    // left/bottom/zIndex/opacity/pointer-events 全部还原，不污染用户自己的布局。
    function beginHistoryPanelPreview(overlay) {
        const panel = document.getElementById('bvh-history-page-panel');
        if (!panel) return null;
        const state = {
            panel,
            overlay: overlay || null,
            wasOpen: panel.classList.contains('bvh-hp-show'),
            openedByUs: false,
            left: panel.style.left,
            bottom: panel.style.bottom,
            zIndex: panel.style.zIndex,
            opacity: panel.style.opacity,
            pointerEvents: panel.style.pointerEvents
        };
        if (!state.wasOpen) {
            const float = document.getElementById('bvh-status-float');
            if (float) float.click();
            else panel.classList.add('bvh-hp-show');
            state.openedByUs = panel.classList.contains('bvh-hp-show');
        }
        panel.style.left = '8px';
        panel.style.zIndex = '10051';
        // 半透明 + 不吃鼠标事件：看得见、点得穿，设置窗口里的滑轨照常拖。
        panel.style.opacity = '0.68';
        panel.style.pointerEvents = 'none';
        panel.dataset.bvhPreview = 'true';
        return state;
    }

    function endHistoryPanelPreview(state) {
        if (!state) return;
        if (state.timer) { clearTimeout(state.timer); state.timer = 0; }
        const panel = state.panel;
        if (panel && panel.isConnected) {
            delete panel.dataset.bvhPreview;
            panel.style.zIndex = state.zIndex;
            panel.style.left = state.left;
            panel.style.bottom = state.bottom;
            panel.style.opacity = state.opacity;
            panel.style.pointerEvents = state.pointerEvents;
            if (state.openedByUs && panel.classList.contains('bvh-hp-show')) {
                const float = document.getElementById('bvh-status-float');
                if (float) float.click();
                else panel.classList.remove('bvh-hp-show');
            }
        }
        state.panel = null;
    }

    // 让状态浮窗能够拖动、靠边停靠，并在鼠标移入时暂时展开。
    // 【模块 M25 · 交互层：悬浮窗停靠与边缘吸附】
    // 在拖动完成后处理浮窗的位置与边缘停靠效果，让悬浮窗既能自由移动，也能保持在可访问的位置。
    // 该模块只负责位置/交互，不负责判断当前视频是否有本地观看记录。
    function makeDockableFloat(dom) {
        let dockTimer = null;
        let draggable = null;

        const dockLeft = () => {
            // 历史面板打开期间保持入口当前状态；不要在面板显示时再次停靠、改写 top。
            if (!dom.isConnected || dom.dataset.bvhPanelOpen === 'true' || dom.matches(':hover') || (draggable && draggable.isDragging())) return;
            const rect = dom.getBoundingClientRect();
            if (rect.left > window.innerWidth * 0.55) {
                dom.classList.remove('bvh-docked', 'bvh-docked-right');
                return;
            }
            // 鼠标悬停时 rect.height 是展开后的高度，不能用它限制停靠位置；否则离开时会把 top 往上挤。
            const savedDockHeight = parseFloat(dom.style.getPropertyValue('--bvh-dock-height'))
                || Number(dom.dataset.bvhDockHeight) || 0;
            const dockHeight = Math.max(48, savedDockHeight || rect.height);
            dom.style.setProperty('--bvh-dock-height', `${dockHeight}px`);
            dom.dataset.bvhDockHeight = String(dockHeight);
            dom.style.transition = '';
            dom.style.bottom = 'auto';
            // 点击展开/收起会暂时改变卡片尺寸；停靠时沿用上次记录的 top，只按折叠高度校验边界。
            const rememberedTop = Number(dom.dataset.bvhDockTop);
            const alreadyDocked = dom.classList.contains('bvh-docked');
            // 已停靠入口不因 hover 展开后的实时 rect 改写坐标；只有首次停靠或视口边界校正才计算 top。
            const desiredTop = alreadyDocked && Number.isFinite(rememberedTop) && dom.dataset.bvhDockTop !== ''
                ? rememberedTop
                : (Number.isFinite(rememberedTop) && dom.dataset.bvhDockTop !== '' ? rememberedTop : rect.top);
            const dockTop = Math.max(8, Math.min(desiredTop, window.innerHeight - dockHeight - 8));
            if (!alreadyDocked || Math.abs((parseFloat(dom.style.top) || 0) - dockTop) > 1) {
                dom.style.top = `${dockTop}px`;
            }
            dom.dataset.bvhDockTop = String(dockTop);
            dom.classList.remove('bvh-docked-right');
            dom.classList.add('bvh-docked');
            dom.style.left = '0px';
        };

        const scheduleDock = (delay = 900) => {
            clearTimeout(dockTimer);
            dockTimer = null;
            if (dom.dataset.bvhPanelOpen === 'true') return;
            dockTimer = setTimeout(dockLeft, delay);
        };
        // 让打开/关闭历史面板的逻辑能暂停或恢复自动停靠计时，不必重建拖拽实例。
        dom._bvhCancelDock = () => {
            clearTimeout(dockTimer);
            dockTimer = null;
        };
        dom._bvhResumeDock = (delay = 900) => scheduleDock(delay);

        draggable = makeDraggable(dom, dom, {
            animateOnEnd: false,
            suppressClickAfterDrag: true,
            allowFlushLeft: true,
            onStart: () => {
                dom.classList.remove('bvh-docked', 'bvh-docked-right');
            },
            onEnd: (didMove, target) => {
                if (!didMove || !target) return;
                const left = target.left, top = target.top;
                dom.style.left = `${left <= window.innerWidth * .45 ? 0 : left}px`;
                dom.style.top = `${top}px`;
                dom.dataset.bvhDockTop = String(top);
                if (left <= window.innerWidth * .45) scheduleDock(700);
            }
        });

        dom.addEventListener('mouseenter', () => {
            clearTimeout(dockTimer);
            if (dom.classList.contains('bvh-docked')) dom.style.left = '0px';
        });
        dom.addEventListener('mouseleave', () => scheduleDock(900));

        scheduleDock(2600);
    }

    // 记录编辑弹窗打开时锁住背景滚轮；关闭弹窗后延迟 200ms 解锁，弹窗自身仍可滚动。
    let recordDialogWheelLocked = false;
    let recordDialogWheelUnlockTimer = null;
    document.addEventListener('wheel', event => {
        const overlay = document.querySelector('.bvh-record-dialog-overlay');
        if (overlay && event.target instanceof Node && event.target !== overlay && overlay.contains(event.target)) return;
        if (!overlay && !recordDialogWheelLocked) return;
        event.preventDefault();
    }, { capture: true, passive: false });

    // 一次性注入脚本使用的样式，避免把样式散落在各个 DOM 创建函数中。
    // 【模块 M26 · 样式层：注入脚本界面样式】
    // 统一添加历史列表、卡片标记、播放页悬浮窗和相关控件的 CSS。
    // 样式与功能逻辑分离；调整视觉效果时应避免改变 DOM 身份识别或记录读写流程。
    function injectStyle() {
        // 片段按原始 CSS 顺序声明；主题覆盖仍在基础规则之后。
        const styleFragments = {
            cardBadges: `
            /* [族 E · 卡片角标] 视频卡片左上角来源标签与底部进度条；由 startCardBadgeRenderer 注入。 */
            .bvh-tag {
                position: absolute; top: 8px; left: 8px; padding: 2px 6px;
                background: rgba(0,0,0,.75); color: #fff; font-size: 11px;
                border-radius: 4px; z-index: 10; border: 1px solid rgba(255,255,0,.2);
                backdrop-filter: blur(4px); pointer-events: none;
            }
            .bvh-progress-container {
                position: absolute; bottom: 0; left: 0; width: 100%; height: 4px;
                background: rgba(255,255,255,.2); z-index: 11;
            }
            .bvh-progress-bar { height: 100%; background: #fb7299; box-shadow: 0 0 5px #fb7299; }
            `,
            playbackFloat: `
            /* [族 A · 玻璃面板] 播放页左下角悬浮卡：毛玻璃外壳、拖拽与缩放过渡、停靠态。 */
            #bvh-status-float {
                position: fixed; bottom: 20px; left: 20px; box-sizing: border-box;
                background: rgba(255,255,255,.76); color: #30323a;
                border: 1px solid rgba(255,255,255,.72); border-left: 4px solid #fb7299;
                border-radius: 16px;
                box-shadow: 0 10px 34px rgba(35,25,40,.15), inset 0 1px 0 rgba(255,255,255,.8);
                backdrop-filter: blur(18px) saturate(1.35);
                -webkit-backdrop-filter: blur(18px) saturate(1.35);
                padding: 14px 16px; z-index: 10000; cursor: grab; user-select: none;
                max-width: 280px; min-width: 210px; overflow: hidden;
                transform-origin: left center;
                transition: left .42s cubic-bezier(.22,1,.36,1), top .42s cubic-bezier(.22,1,.36,1),
                    width .42s cubic-bezier(.22,1,.36,1), min-width .42s ease, max-width .42s ease,
                    padding .42s cubic-bezier(.22,1,.36,1), border-radius .42s ease,
                    transform .42s cubic-bezier(.22,1,.36,1), box-shadow .42s ease, background .42s ease;
                will-change: left, top, width, transform;
            }
            #bvh-status-float:active { cursor: grabbing; }
            #bvh-status-float.bvh-resizing { transition: none !important; cursor: nwse-resize; }
            #bvh-status-float.bvh-docked {
                resize: none;
                width: 5px !important; min-width: 5px; max-width: 5px;
                height: var(--bvh-dock-height, auto); min-height: 48px;
                padding: 0; border: 0; border-radius: 0 12px 12px 0;
                background: #fb7299; box-shadow: 0 4px 18px rgba(251,114,153,.32); cursor: pointer;
            }
            #bvh-status-float.bvh-docked:hover,
            #bvh-status-float.bvh-docked:focus-within {
                /* 展开尺寸按当前视口计算，拖拽边界也使用展开后的实际 offsetWidth。 */
                width: min(250px, calc(100vw - 16px)) !important;
                min-width: min(210px, calc(100vw - 16px)); max-width: calc(100vw - 16px); height: auto;
                padding: 14px 16px; background: rgba(255,255,255,.82);
                border: 1px solid rgba(255,255,255,.72); border-left: 4px solid #fb7299;
                border-radius: 16px; box-shadow: 0 14px 38px rgba(35,25,40,.2);
                transform: none; cursor: grab;
            }
            #bvh-status-float.bvh-docked > * { opacity: 0; pointer-events: none; transition: opacity .16s ease; }
            #bvh-status-float.bvh-docked:hover > *,
            #bvh-status-float.bvh-docked:focus-within > * { opacity: 1; pointer-events: auto; transition-delay: .08s; }

            `,
            playbackMenu: `
            /* [族 A/F · 面板与菜单] 播放悬浮窗的展开菜单与拖动把手。 */
            #bvh-menu-panel {
                position:fixed; bottom:80px; left:20px; width:246px; box-sizing:border-box;
                padding:13px; z-index:10001; display:none; overflow:hidden;
                color:#39343d; border:1px solid rgba(255,255,255,.82); border-radius:17px;
                background:rgba(255,255,255,.82); box-shadow:0 14px 38px rgba(35,25,40,.18),inset 0 1px 0 rgba(255,255,255,.9);
                backdrop-filter:blur(22px) saturate(1.4); -webkit-backdrop-filter:blur(22px) saturate(1.4);
                animation:bvh-panel-in .24s cubic-bezier(.2,1,.3,1) both;
            }
            .bvh-playback-menu-head { display:flex; align-items:center; justify-content:space-between; gap:8px; margin:0 1px 11px; }
            .bvh-playback-menu-head strong { color:#45404a; font-size:13px; letter-spacing:.2px; }
            .bvh-playback-menu-head span { padding:3px 7px; border-radius:20px; color:#d7658b; background:rgba(251,114,153,.10); font-size:9px; letter-spacing:.5px; }
            .bvh-playback-storage { padding:9px 10px 10px; margin-bottom:9px; border:1px solid rgba(120,105,130,.10); border-radius:11px; background:rgba(255,255,255,.46); }
            #bvh-menu-panel .bvh-storage-info { margin:0 0 8px; padding:0; border:0; color:#77717c; font-size:10px; line-height:1.5; }
            .bvh-storage-meter { height:5px; overflow:hidden; border-radius:10px; background:rgba(150,140,155,.15); box-shadow:inset 0 1px 2px rgba(65,55,75,.08); }
            .bvh-storage-meter i { display:block; height:100%; width:0; border-radius:inherit; background:linear-gradient(90deg,#fb7299,#f6a0b9); box-shadow:0 0 8px rgba(251,114,153,.28); transition:width .25s ease; }
            #bvh-menu-panel .bvh-warn-text { margin-top:7px; color:#d7655b; font-size:10px; }
            #bvh-menu-panel .bvh-playback-actions { display:grid; grid-template-columns:1fr; gap:7px; }
            #bvh-menu-panel button {
                display:block; width:100%; margin:0; padding:9px 11px; border:1px solid rgba(220,210,220,.75);
                border-radius:10px; background:rgba(255,255,255,.62); color:#514852; font-size:12px;
                cursor:pointer; transition:background .2s ease,border-color .2s ease,transform .2s ease,box-shadow .2s ease;
            }
            #bvh-menu-panel button:hover { background:#fff0f5; border-color:#ffc2d2; color:#d85e87; transform:translateY(-1px); box-shadow:0 4px 12px rgba(251,114,153,.10); }
            #bvh-menu-panel #bvh-show-history { border-color:rgba(251,114,153,.32); background:linear-gradient(110deg,rgba(251,114,153,.14),rgba(255,255,255,.78)); color:#c85d83; font-weight:650; }


            `,
            settingsBase: `
            /* [族 A · 玻璃面板] 设置窗口骨架与表单：行、说明块、数值滑轨、开关、冷库块；由 createSettingsWindow 生成。 */
            /* 设置窗口：浅色磨砂玻璃面板，B站粉色液体滑轨与数值输入共用同一数值。 */
            #bvh-settings-overlay { position:fixed; inset:0; z-index:10050; display:none; align-items:center; justify-content:center; padding:16px; background:rgba(35,25,40,.25); backdrop-filter:blur(8px) saturate(1.2); -webkit-backdrop-filter:blur(8px) saturate(1.2); }
            .bvh-settings-dialog { width:min(680px,calc(100vw - 24px)); max-height:min(86vh,820px); display:flex; flex-direction:column; overflow:hidden; border:1px solid rgba(255,255,255,.82); border-radius:20px; background:rgba(255,255,255,.82); color:#30323a; box-shadow:0 18px 55px rgba(35,25,40,.22),inset 0 1px 0 rgba(255,255,255,.92); backdrop-filter:blur(24px) saturate(1.4); -webkit-backdrop-filter:blur(24px) saturate(1.4); }
            .bvh-settings-header,.bvh-settings-footer { display:flex; align-items:center; justify-content:space-between; padding:17px 21px; border-bottom:1px solid rgba(80,75,95,.10); }
            .bvh-settings-header { background:linear-gradient(105deg,rgba(251,114,153,.12),rgba(255,255,255,.12) 65%,rgba(130,155,255,.10)); }
            .bvh-settings-heading { display:flex; flex-direction:column; gap:0; }
            .bvh-settings-header strong { color:#30323a; font-size:16px; letter-spacing:.4px; }
            .bvh-settings-header small { color:#8a8490; font-size:10px; letter-spacing:1.5px; text-transform:uppercase; }
            .bvh-settings-header button { border:1px solid rgba(110,100,120,.15); border-radius:10px; width:32px; height:32px; cursor:pointer; background:rgba(255,255,255,.58); color:#6d6671; font-size:20px; transition:.2s ease; box-shadow:inset 0 1px 0 rgba(255,255,255,.8); }
            .bvh-settings-header button:hover { color:#fb7299; background:rgba(255,255,255,.9); border-color:rgba(251,114,153,.35); transform:rotate(90deg); }
            .bvh-settings-body { overflow:auto; padding:12px 21px 18px; scrollbar-width:thin; scrollbar-color:rgba(150,130,155,.4) transparent; }
            .bvh-setting-group { padding:13px 0 16px; border-bottom:1px solid rgba(80,75,95,.10); }
            .bvh-setting-group h4 { display:flex; align-items:center; gap:9px; margin:2px 0 15px; color:#665d6b; font-size:12px; letter-spacing:1px; }
            .bvh-setting-group h4:before { content:""; width:3px; height:13px; border-radius:3px; background:linear-gradient(#fb7299,#9c8bff); box-shadow:0 0 9px rgba(251,114,153,.28); }
            .bvh-setting-row { display:grid; grid-template-columns:minmax(155px, .9fr) minmax(230px,1.1fr); align-items:center; gap:20px; margin:17px 0; font-size:12px; }
            .bvh-setting-row > span { display:flex; align-items:center; gap:7px; color:#45404a; }
            .bvh-setting-row small { color:#d7658b; cursor:help; font-size:12px; transition:color .2s; }
            .bvh-setting-row small:hover { color:#a94c70; }
            .bvh-setting-row b { margin-left:auto; color:#c75e83; white-space:nowrap; font-variant-numeric:tabular-nums; }
            .bvh-setting-control { display:grid; grid-template-columns:minmax(0,1fr) 78px; align-items:center; gap:13px; min-width:0; }
            /* ── 数值滑轨本体（族 B） ── */
            .bvh-liquid-slider { position:relative; height:46px; display:flex; align-items:center; min-width:0; isolation:isolate; padding:0 2px; touch-action:none; }
            .bvh-liquid-track { position:absolute; left:2px; right:2px; top:15px; height:12px; transform:translateY(-50%); overflow:hidden; border-radius:99px; background:linear-gradient(180deg,rgba(120,112,130,.19),rgba(150,140,155,.12)); border:1px solid rgba(120,112,135,.13); box-shadow:inset 0 2px 4px rgba(65,55,75,.12),0 1px 0 rgba(255,255,255,.85); }
            .bvh-liquid-fill { position:absolute; inset:0 auto 0 0; width:50%; border-radius:99px; background:linear-gradient(90deg,#fb7299 0%,#ff8eaa 58%,#f7a4bd 100%); box-shadow:0 0 10px rgba(251,114,153,.30); transition:width .12s cubic-bezier(.22,.8,.24,1),filter .2s ease; }
            .bvh-liquid-fill:before { content:""; position:absolute; inset:1px 2px auto 2px; height:42%; border-radius:99px; background:linear-gradient(90deg,rgba(255,255,255,.72),rgba(255,255,255,.22),rgba(255,255,255,.55)); opacity:.82; }
            .bvh-liquid-fill:after { content:""; position:absolute; top:-5px; right:-10px; width:26px; height:24px; border-radius:50%; background:rgba(255,255,255,.32); filter:blur(5px); }
            .bvh-liquid-slider:after { content:""; position:absolute; left:var(--bvh-thumb-position,50%); top:15px; width:19px; height:19px; transform:translate(-50%,-50%); border:2px solid rgba(255,255,255,.98); border-radius:50%; background:linear-gradient(145deg,#fff 0%,#ffe4ec 38%,#fb7299 100%); box-shadow:0 2px 7px rgba(190,75,115,.25),0 0 0 3px rgba(251,114,153,.13),inset 0 1px 2px rgba(255,255,255,.95); pointer-events:none; transition:transform .18s cubic-bezier(.2,.8,.2,1),box-shadow .18s ease; z-index:3; }
            .bvh-liquid-slider:active:after { transform:translate(-50%,-50%) scale(1.12); box-shadow:0 3px 10px rgba(190,75,115,.3),0 0 0 5px rgba(251,114,153,.13),inset 0 1px 2px rgba(255,255,255,.95); }
            .bvh-liquid-slider input[type=range] { position:absolute; inset:0; z-index:2; width:100%; height:100%; margin:0; opacity:0; cursor:grab; pointer-events:none; appearance:none; -webkit-appearance:none; }
            .bvh-liquid-slider input[type=range]:active { cursor:grabbing; }
            .bvh-liquid-slider input[type=range]::-webkit-slider-thumb { appearance:none; -webkit-appearance:none; width:28px; height:28px; }
            .bvh-liquid-slider input[type=range]::-moz-range-thumb { width:28px; height:28px; border:0; background:transparent; }
            .bvh-slider-markers { position:absolute; inset:0; z-index:4; pointer-events:none; }
            .bvh-slider-node { position:absolute; top:15px; width:16px; height:16px; padding:0; border:0; border-radius:50%; transform:translate(-50%,-50%); background:transparent; cursor:pointer; pointer-events:auto; }
            .bvh-slider-node:after { content:""; position:absolute; left:50%; top:50%; width:5px; height:5px; transform:translate(-50%,-50%); border:1px solid rgba(255,255,255,.95); border-radius:50%; background:#d8cbd1; box-shadow:0 1px 2px rgba(80,50,65,.18); transition:all .16s ease; }
            .bvh-slider-node span { position:absolute; left:50%; top:13px; transform:translateX(-50%); color:#92838b; font-size:9px; line-height:12px; white-space:nowrap; font-variant-numeric:tabular-nums; pointer-events:none; }
            .bvh-slider-node:hover:after,.bvh-slider-node.is-active:after { width:8px; height:8px; border-color:#fff; background:#fb7299; box-shadow:0 0 0 2px rgba(251,114,153,.16),0 0 7px rgba(251,114,153,.42); }
            .bvh-slider-node.is-active span { color:#d95f87; font-weight:700; }
            .bvh-setting-number { width:78px; box-sizing:border-box; padding:8px 7px; border:1px solid rgba(120,105,130,.18); border-radius:11px; outline:none; background:rgba(255,255,255,.58); color:#39333d; text-align:center; font-size:12px; font-variant-numeric:tabular-nums; box-shadow:inset 0 1px 3px rgba(75,60,85,.06),0 1px 0 rgba(255,255,255,.8); transition:border-color .2s,box-shadow .2s,background .2s; }
            .bvh-setting-number:focus { border-color:rgba(251,114,153,.65); background:rgba(255,255,255,.92); box-shadow:0 0 0 3px rgba(251,114,153,.12),0 3px 12px rgba(80,60,90,.08); }
            .bvh-setting-row select { width:100%; padding:9px 11px; border:1px solid rgba(120,105,130,.18); border-radius:10px; outline:none; background:rgba(255,255,255,.65); color:#39333d; transition:border-color .2s,box-shadow .2s; }
            .bvh-setting-row select:focus { border-color:rgba(251,114,153,.65); box-shadow:0 0 0 3px rgba(251,114,153,.12); }
            .bvh-setting-note { margin:8px 0 0; padding:10px 12px; border:1px solid rgba(120,105,130,.12); border-radius:10px; background:rgba(255,255,255,.38); color:#77717c; font-size:11px; line-height:1.7; }
            .bvh-settings-footer { justify-content:flex-end; gap:9px; border-top:1px solid rgba(80,75,95,.10); border-bottom:0; background:rgba(255,255,255,.22); }
            .bvh-settings-footer button { padding:9px 17px; border:1px solid rgba(120,105,130,.16); border-radius:10px; background:rgba(255,255,255,.58); cursor:pointer; color:#655d68; transition:.2s ease; }
            .bvh-settings-footer button:hover { background:rgba(255,255,255,.92); color:#38313b; }
            /* ── 开关行（族 C） ── */
            .bvh-setting-row:has(> .bvh-toggle-input) { position:relative; cursor:pointer; }
            .bvh-setting-row > .bvh-toggle-input { position:absolute; right:0; width:48px; height:28px; opacity:0; cursor:pointer; z-index:1; }
            .bvh-setting-row > .bvh-toggle-track { justify-self:end; width:48px; height:28px; border-radius:20px; border:1px solid var(--bvh-theme-border,#eadfe5); background:var(--bvh-theme-card,#fff); transition:background .2s,border-color .2s; box-sizing:border-box; }
            .bvh-toggle-track::after { content:''; display:block; width:20px; height:20px; margin:3px; border-radius:50%; background:var(--bvh-theme-muted,#77717c); transition:transform .2s,background .2s; }
            .bvh-toggle-input:checked + .bvh-toggle-track { background:var(--bvh-theme-accent,#fb7299); border-color:var(--bvh-theme-accent,#fb7299); }
            .bvh-toggle-input:checked + .bvh-toggle-track::after { transform:translateX(20px); background:#fff; }
            .bvh-toggle-input:focus-visible + .bvh-toggle-track { outline:2px solid var(--bvh-theme-accent,#fb7299); outline-offset:2px; }
            /* ── 冷库管理块 ── */
            .bvh-cold-management { display:flex; flex-wrap:wrap; align-items:center; gap:9px; }
            .bvh-cold-management button { padding:9px 17px; border:1px solid var(--bvh-theme-border,#eadfe5); border-radius:10px; background:var(--bvh-theme-card,#fff); color:var(--bvh-theme-settings-text,#624b54); cursor:pointer; transition:transform .2s,background .2s; }
            .bvh-cold-management button:hover { transform:translateY(-1px); background:color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 12%,var(--bvh-theme-card,#fff)); }
            .bvh-cold-inventory { width:100%; min-width:0; padding:12px; border:1px solid var(--bvh-theme-border,#eadfe5); border-radius:8px; background:color-mix(in srgb,var(--bvh-theme-card,#fff) 88%,transparent); }
            .bvh-cold-inventory-header { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px; color:var(--bvh-theme-settings-text,#624b54); }
            .bvh-cold-inventory-header button { padding:6px 10px; }
            .bvh-cold-database { padding:9px 0; border-top:1px solid var(--bvh-theme-border,#eadfe5); overflow-wrap:anywhere; }
            .bvh-cold-database:first-child { border-top:0; }
            .bvh-cold-database strong { display:block; margin-bottom:3px; }
            .bvh-cold-database small { display:block; color:var(--bvh-theme-muted,#77717c); line-height:1.6; }
            .bvh-cold-database button { margin-top:7px; padding:5px 9px; font-size:12px; }
            /* ── 不可用状态族 ── */
            /* 用于 DB 主存模式下被停用的控件：保留形状、降低存在感、给出禁止光标，避免“看着能点其实不能用”。 */
            .bvh-cold-management button:disabled, .bvh-setting-group button:disabled { color:color-mix(in srgb,var(--bvh-theme-muted,#77717c) 78%,transparent); border-color:color-mix(in srgb,var(--bvh-theme-border,#eadfe5) 60%,transparent); background:color-mix(in srgb,var(--bvh-theme-border,#eadfe5) 30%,var(--bvh-theme-card,#fff)); cursor:not-allowed; transform:none; }
            .bvh-cold-management button:disabled:hover, .bvh-setting-group button:disabled:hover { transform:none; background:color-mix(in srgb,var(--bvh-theme-border,#eadfe5) 30%,var(--bvh-theme-card,#fff)); }
            .bvh-setting-row:has(input:disabled) { opacity:.48; cursor:not-allowed; }
            .bvh-setting-row > .bvh-toggle-input:disabled + .bvh-toggle-track { opacity:.5; filter:grayscale(1); }
            .bvh-setting-row > .bvh-toggle-input:disabled { cursor:not-allowed; }
            .bvh-primary-note { padding:10px 12px; border-radius:9px; border:1px dashed color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 40%,transparent); background:color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 7%,var(--bvh-theme-card,#fff)); }
            /* ── 忙碌遮罩族 ── */
            /* 长任务期间盖住整个设置窗口：转圈 + 一句“在等什么”，同时拦截全部点击，避免重复触发。 */
            .bvh-settings-dialog { position:relative; }
            .bvh-settings-busy { position:absolute; inset:0; z-index:9; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:12px; border-radius:inherit; background:linear-gradient(rgba(18,14,22,.12),rgba(18,14,22,.12)),color-mix(in srgb,var(--bvh-theme-card,#fff) 78%,transparent); backdrop-filter:blur(4px) saturate(1.2); -webkit-backdrop-filter:blur(4px); cursor:progress; }
            .bvh-settings-busy[hidden] { display:none; }
            .bvh-settings-spinner { width:36px; height:36px; border-radius:50%; border:3px solid color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 22%,transparent); border-top-color:color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 92%,transparent); animation:bvh-busy-spin .85s linear infinite; }
            .bvh-settings-busy p { margin:0; padding:0 24px; color:var(--bvh-theme-settings-text,#624b54); font-size:13px; line-height:1.7; text-align:center; }
            @keyframes bvh-busy-spin { to { transform:rotate(360deg); } }
            .bvh-toast-host { position:fixed; left:0; right:0; bottom:28px; z-index:2147483000; display:flex; flex-direction:column; align-items:center; gap:8px; pointer-events:none; }
            .bvh-toast { max-width:min(760px,86vw); padding:12px 18px; border-radius:12px; background:rgba(28,22,30,.96); color:#fff; font-size:13px; line-height:1.75; box-shadow:0 8px 24px rgba(0,0,0,.3); animation:bvh-toast-in .18s ease-out; }
            @keyframes bvh-toast-in { from { opacity:0; transform:translateY(8px); } to { opacity:1; transform:translateY(0); } }
            /* ── 设置页新增族：分组导航 / 备份闸门 / 日期范围 / 运行日志 ── */
            /* 这些元素只为“功能可见、可解释”服务，沿用同一套主题变量，不引入独立配色。 */
            .bvh-settings-nav { display:flex; flex-wrap:wrap; gap:6px; margin:0 0 6px; }
            .bvh-settings-nav button { padding:6px 12px; border:1px solid var(--bvh-theme-border,#eadfe5); border-radius:999px; background:var(--bvh-theme-card,#fff); color:var(--bvh-theme-muted,#77717c); font-size:12px; cursor:pointer; transition:color .2s,border-color .2s,background .2s; }
            .bvh-settings-nav button:hover { color:var(--bvh-theme-accent,#fb7299); border-color:var(--bvh-theme-accent,#fb7299); background:color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 10%,var(--bvh-theme-card,#fff)); }
            .bvh-setting-group h5 { margin:14px 0 8px; color:var(--bvh-theme-settings-text,#624b54); font-size:13px; letter-spacing:.6px; }
            .bvh-setting-date-range { display:flex; flex-wrap:wrap; gap:8px; }
            .bvh-setting-date-range input { flex:1 1 120px; min-width:0; padding:7px 9px; border:1px solid var(--bvh-theme-border,#eadfe5); border-radius:9px; background:var(--bvh-theme-card,#fff); color:var(--bvh-theme-settings-text,#624b54); font:inherit; }
            /* 默认保存目录：目录名 + 两个小按钮，放在与日期范围相同的控件列里。 */
            .bvh-backup-dir { display:flex; flex-wrap:wrap; align-items:center; gap:8px; min-width:0; }
            .bvh-backup-dir b { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:100%; padding:5px 9px; border-radius:8px; background:color-mix(in srgb,var(--bvh-theme-border,#eadfe5) 30%,var(--bvh-theme-card,#fff)); color:var(--bvh-theme-muted,#77717c); font-size:12px; font-weight:600; }
            .bvh-backup-dir button { padding:6px 11px; font-size:12px; }
            /* 三重确认面板：设置窗口内的独立遮罩，连续三步点击；任何一步取消都不改动任何设置。 */
            /* 危险操作的统一视觉：红色横幅 + 红色风险行 + 红色最终按钮；与普通粉色强调区分开。 */
            .bvh-triple-mask { position:fixed; inset:0; z-index:60; display:flex; align-items:center; justify-content:center; padding:20px; background:rgba(18,14,22,.55); }
            .bvh-triple-panel { width:min(560px,100%); max-height:84vh; overflow:auto; padding:0 22px 20px; border-radius:16px; border:2px solid #e0324b; background:var(--bvh-theme-panel,#fffafd); color:var(--bvh-theme-settings-text,#624b54); box-shadow:0 24px 60px rgba(150,20,40,.35); font-size:13px; }
            .bvh-triple-banner { position:sticky; top:0; margin:0 -22px 14px; padding:12px 22px; border-radius:13px 13px 0 0; background:linear-gradient(100deg,#d81b38,#ef5b6f); color:#fff; font-size:13px; font-weight:800; letter-spacing:.4px; display:flex; gap:8px; align-items:center; }
            .bvh-triple-banner span { font-size:18px; line-height:1; }
            .bvh-triple-panel h5 { margin:12px 0 8px; font-size:16px; font-weight:800; color:#c81d33; }
            .bvh-triple-progress { margin:0 0 12px; font-size:12px; color:var(--bvh-theme-muted,#77717c); }
            .bvh-triple-progress b { color:#d81b38; font-weight:800; }
            .bvh-triple-body p { margin:0 0 9px; line-height:1.65; }
            .bvh-triple-body p.bvh-triple-lead { font-weight:800; color:var(--bvh-theme-record-text,#39343a); }
            .bvh-triple-body p.bvh-triple-warn { padding:9px 11px; border-left:4px solid #e0324b; border-radius:0 8px 8px 0; background:color-mix(in srgb,#e0324b 12%,transparent); color:#8f1026; font-weight:700; }
            .bvh-triple-actions { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:10px; margin-top:18px; }
            .bvh-triple-panel button { padding:8px 14px; border:1px solid var(--bvh-theme-border,#eadfe5); border-radius:9px; background:var(--bvh-theme-card,#fff); color:inherit; font:inherit; cursor:pointer; }
            .bvh-triple-panel button.bvh-triple-next, .bvh-triple-panel button.is-danger { background:linear-gradient(100deg,#d81b38,#ef5b6f); border-color:#b3122c; color:#fff; font-weight:800; }
            .bvh-triple-panel button.is-danger { box-shadow:0 5px 16px rgba(200,29,51,.32); }
            /* 最后一步的附加选项：同样是“执行”，但走的是另一种口径（例如连时间不明的记录一起清）。 */
            .bvh-triple-panel button.bvh-triple-extra { border-color:#e0324b; color:#c81d33; font-weight:800; background:color-mix(in srgb,#e0324b 10%,var(--bvh-theme-card,#fff)); }
            .bvh-triple-panel button.bvh-triple-extra:hover { background:color-mix(in srgb,#e0324b 18%,var(--bvh-theme-card,#fff)); }
            /* 设置页里的危险按钮（清空、重置、迁移、清空冷库、退出主存）：红字红边，和普通按钮区分。 */
            .bvh-cold-management button.bvh-danger, .bvh-setting-group button.bvh-danger { border-color:#e0324b; color:#c81d33; font-weight:800; background:color-mix(in srgb,#e0324b 8%,var(--bvh-theme-card,#fff)); }
            .bvh-cold-management button.bvh-danger:hover, .bvh-setting-group button.bvh-danger:hover { background:color-mix(in srgb,#e0324b 16%,var(--bvh-theme-card,#fff)); }
            .bvh-cold-management button.bvh-danger:disabled, .bvh-setting-group button.bvh-danger:disabled { border-color:color-mix(in srgb,#e0324b 30%,var(--bvh-theme-border,#eadfe5)); color:color-mix(in srgb,#c81d33 45%,var(--bvh-theme-muted,#77717c)); background:color-mix(in srgb,var(--bvh-theme-border,#eadfe5) 30%,var(--bvh-theme-card,#fff)); }
            /* 红色警示段落：用于整组操作前的风险说明，和普通灰色说明区分开。 */
            .bvh-danger-note { padding:10px 12px; border-left:4px solid #e0324b; border-radius:0 9px 9px 0; background:color-mix(in srgb,#e0324b 9%,transparent); color:#8f1026; font-weight:700; }
            .bvh-backup-state { margin-top:10px; padding:11px 13px; border:1px solid var(--bvh-theme-border,#eadfe5); border-radius:11px; background:color-mix(in srgb,var(--bvh-theme-card,#fff) 86%,transparent); }
            .bvh-backup-state .bvh-setting-note { margin:0 0 8px; }
            .bvh-backup-state .bvh-setting-note:last-child { margin-bottom:0; }
            .bvh-error-list { display:flex; flex-direction:column; gap:5px; max-height:210px; overflow-y:auto; margin-top:8px; }
            .bvh-error-row { padding:6px 9px; border-radius:8px; background:color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 12%,var(--bvh-theme-card,#fff)); color:var(--bvh-theme-settings-text,#624b54); font-size:12px; overflow-wrap:anywhere; }
            .bvh-error-entry { color:var(--bvh-theme-muted,#77717c); font-size:11.5px; line-height:1.6; overflow-wrap:anywhere; }
            .bvh-settings-footer [data-save] { border-color:rgba(251,114,153,.55); background:linear-gradient(110deg,#fb7299,#e98db0); color:#fff; box-shadow:0 5px 18px rgba(251,114,153,.22); }
            .bvh-settings-footer [data-save]:hover { filter:brightness(1.04); transform:translateY(-1px); box-shadow:0 8px 22px rgba(251,114,153,.28); }
            @media (max-width:560px) { .bvh-settings-dialog { border-radius:17px; } .bvh-settings-header,.bvh-settings-footer { padding-left:15px; padding-right:15px; } .bvh-settings-body { padding:9px 15px 14px; } .bvh-setting-row { grid-template-columns:1fr; gap:8px; margin:14px 0; } .bvh-setting-control { grid-template-columns:minmax(0,1fr) 72px; } .bvh-setting-number { width:72px; } }

            `,
            settingsLayoutOverrides: `
            /* [族 A/B · 覆盖层] 设置窗口放大版排版，覆盖上方骨架尺寸与滑轨比例；依赖行序，勿移动。 */
            /* 5.7.19：整体放大设置排版；粗滑轨作为主体，节点刻度浮在轨道上方，点击后由弹性过渡缓慢归位。 */
            .bvh-settings-dialog { width:min(820px,calc(100vw - 28px)); max-height:min(90vh,920px); border-radius:24px; }
            .bvh-settings-header,.bvh-settings-footer { padding:21px 27px; }
            .bvh-settings-header strong { font-size:20px; letter-spacing:.2px; }
            .bvh-settings-header button { width:38px; height:38px; font-size:23px; }
            .bvh-settings-body { padding:18px 28px 24px; }
            .bvh-settings-intro { display:flex; align-items:flex-start; gap:15px; margin:2px 0 20px; padding:17px 19px; border:1px solid rgba(251,114,153,.20); border-radius:16px; background:linear-gradient(115deg,rgba(255,235,242,.82),rgba(255,255,255,.62) 62%,rgba(244,240,255,.60)); box-shadow:inset 0 1px 0 rgba(255,255,255,.9),0 5px 18px rgba(180,125,150,.07); }
            .bvh-settings-intro-mark { display:flex; flex:0 0 34px; width:34px; height:34px; align-items:center; justify-content:center; border-radius:11px; color:#fff; font-size:19px; background:linear-gradient(145deg,#fb7299,#e88bb0); box-shadow:0 5px 14px rgba(251,114,153,.25); }
            .bvh-settings-intro strong { display:block; margin:0 0 5px; color:#51404a; font-size:15px; font-weight:750; }
            .bvh-settings-intro p { margin:0; color:#756a74; font-size:13px; line-height:1.8; }
            .bvh-setting-group { padding:17px 0 20px; }
            .bvh-setting-group h4 { margin:3px 0 19px; font-size:15px; letter-spacing:.5px; }
            .bvh-setting-group h4:before { width:4px; height:17px; }
            .bvh-setting-row { grid-template-columns:minmax(190px,.85fr) minmax(310px,1.15fr); gap:25px; margin:23px 0; font-size:14px; }
            .bvh-setting-row > span { gap:9px; color:#403943; font-size:14px; font-weight:600; }
            .bvh-setting-row small { font-size:14px; }
            .bvh-setting-row b { font-size:14px; }
            .bvh-setting-control { grid-template-columns:minmax(0,1fr) 88px; gap:16px; }
            .bvh-liquid-slider { height:64px; padding:0 3px; }
            .bvh-liquid-track { left:0; right:0; top:22px; height:20px; border-width:1px; box-shadow:inset 0 3px 6px rgba(65,55,75,.13),0 1px 0 rgba(255,255,255,.9); }
            .bvh-liquid-fill { transition:width .58s cubic-bezier(.16,1.22,.3,1),filter .35s ease; }
            .bvh-liquid-slider:after { top:22px; width:24px; height:24px; left:var(--bvh-thumb-position,50%); transition:left .58s cubic-bezier(.16,1.22,.3,1),transform .25s cubic-bezier(.2,1.5,.35,1),box-shadow .25s ease; z-index:7; }
            .bvh-liquid-slider:active:after { transform:translate(-50%,-50%) scale(1.16,.94); }
            .bvh-liquid-slider input[type=range] { cursor:grab; }
            .bvh-liquid-slider.bvh-pointer-dragging .bvh-liquid-fill,
            .bvh-liquid-slider.bvh-pointer-dragging:after { transition:none; }
            .bvh-slider-markers { z-index:8; }
            .bvh-slider-node { top:22px; width:22px; height:22px; z-index:9; }
            .bvh-slider-node:after { width:7px; height:7px; border:1.5px solid rgba(255,255,255,.98); background:#d66c91; box-shadow:0 0 0 1px rgba(255,255,255,.7),0 1px 3px rgba(80,50,65,.22); }
            .bvh-slider-node span { top:20px; color:#82747d; font-size:11px; line-height:15px; }
            .bvh-slider-node:hover:after,.bvh-slider-node.is-active:after { width:10px; height:10px; background:#fff; border-color:#fb7299; box-shadow:0 0 0 3px rgba(251,114,153,.25),0 0 10px rgba(251,114,153,.48); }
            .bvh-slider-node.is-active span { color:#d65380; font-size:11px; }
            .bvh-setting-number { width:88px; padding:10px 8px; border-radius:12px; font-size:14px; }
            .bvh-setting-row select { padding:11px 13px; font-size:14px; }
            .bvh-setting-note { margin:13px 0 3px; padding:15px 17px; border-radius:14px; background:linear-gradient(110deg,rgba(255,240,245,.78),rgba(255,255,255,.62)); color:#655b66; font-size:13px; line-height:1.85; box-shadow:inset 0 1px 0 rgba(255,255,255,.85); }
            .bvh-settings-footer button { padding:11px 20px; font-size:14px; border-radius:12px; }
            .bvh-settings-dialog { --bvh-setting-font-size: 16px; }
            .bvh-setting-row, .bvh-setting-row > span, .bvh-setting-row select, .bvh-setting-group h4, .bvh-settings-intro strong, .bvh-settings-intro p, .bvh-setting-note { font-size: var(--bvh-setting-font-size) !important; }
            .bvh-setting-row b, .bvh-setting-row small { font-size: calc(var(--bvh-setting-font-size) * .9) !important; }
            .bvh-settings-intro p, .bvh-setting-note { line-height: 1.75; }
            .bvh-setting-tooltip { position:fixed; z-index:2147483001; box-sizing:border-box; width:min(440px,calc(100vw - 32px)); margin:0; padding:15px 18px; pointer-events:auto; }
            .bvh-setting-tooltip[hidden] { display:none !important; }
            .bvh-setting-tooltip .bvh-settings-intro-mark { flex-basis:30px; width:30px; height:30px; font-size:16px; }
            .bvh-setting-tooltip p { font-size:calc(var(--bvh-ui-font-size, 16px) * .9375); line-height:1.75; }
            .bvh-playback-menu-head { min-height:25px; cursor:grab; user-select:none; touch-action:none; }
            #bvh-menu-panel.bvh-dragging .bvh-playback-menu-head { cursor:grabbing; }
            .bvh-menu-drag-hint { padding:4px 8px !important; border:1px solid rgba(251,114,153,.16); border-radius:8px !important; color:#d7658b !important; background:rgba(251,114,153,.09) !important; font-size:10px !important; letter-spacing:0 !important; }
            @media (max-width:560px) {
                .bvh-settings-dialog { width:calc(100vw - 20px); max-height:92vh; }
                .bvh-settings-header,.bvh-settings-footer { padding:15px 17px; }
                .bvh-settings-body { padding:13px 17px 18px; }
                .bvh-setting-row { grid-template-columns:1fr; gap:8px; margin:18px 0; }
                .bvh-setting-control { grid-template-columns:minmax(0,1fr) 78px; }
                .bvh-setting-number { width:78px; }
            }

            `,
            historyPanelAndSearch: `
            /* [族 A/D · 面板与列表] 播放页历史面板、搜索行与帮助卡、列表容器、加载态。 */
            .bvh-storage-info {
                font-size: 12px; color: #555; margin-bottom: 6px;
                border-bottom: 1px solid #eee; padding-bottom: 4px;
            }

            #bvh-history-panel {
                position: fixed; bottom: 80px; left: 360px;
                width: min(480px, calc(100vw - 40px)); height: 460px; resize: both; min-width: 300px; min-height: 220px; max-width: calc(100vw - 16px);
                background: rgba(255,255,255,.80); color: #30323a;
                border: 1px solid rgba(255,255,255,.76); border-radius: 18px;
                box-shadow: 0 14px 42px rgba(35,25,40,.18);
                backdrop-filter: blur(20px) saturate(1.35);
                -webkit-backdrop-filter: blur(20px) saturate(1.35);
                padding: 42px 12px 12px; z-index: 10002; display: none; overflow: hidden;
                box-sizing: border-box; flex-direction: column;
                max-height: calc(100vh - 16px);
                animation: bvh-panel-in .32s cubic-bezier(.2,1.2,.35,1);
            }
            #bvh-history-panel:before {
                content: ""; position: absolute; left: 15px; top: 13px;
            }
            .bvh-playback-history-dragbar { position:absolute; top:7px; left:12px; right:42px; height:30px; display:flex; align-items:center; gap:9px; cursor:grab; user-select:none; touch-action:none; }
            .bvh-playback-history-dragbar strong { color:#e95f89; font-size:13px; font-weight:700; }
            .bvh-playback-history-dragbar:active { cursor:grabbing; }
            .bvh-playback-history-dragbar:after { content:"⠿ 拖动"; color:#c75e83; font-size:11px; font-weight:600; padding:3px 7px; border:1px solid rgba(251,114,153,.18); border-radius:7px; background:rgba(251,114,153,.08); }
            #bvh-history-close {
                position: absolute; top: 9px; right: 10px; width: 25px; height: 25px;
                border: 0; border-radius: 50%; background: rgba(251,114,153,.14);
                color: #d94f7b; font-size: 15px; line-height: 1; cursor: pointer;
                transition: background .2s ease, transform .28s cubic-bezier(.2,1.4,.4,1);
            }
            #bvh-history-close:hover { background: rgba(251,114,153,.28); transform: rotate(90deg) scale(1.08); }
            @keyframes bvh-panel-in {
                from { opacity: 0; transform: translateY(9px) scale(.985); }
                to { opacity: 1; transform: none; }
            }

            /* ── 搜索行与帮助卡 ── */
            .bvh-search-row { position: relative; display: flex; align-items: center; gap: 6px; width: 100%; margin-bottom: 8px; flex: 0 0 auto; }
            #bvh-history-search, #bvh-hp-search {
                flex: 1 1 auto; min-width: 0; width: 0; box-sizing: border-box; padding: 9px 11px; margin-bottom: 0;
                border: 1px solid rgba(225,220,228,.85); border-radius: 11px; outline: none;
                background: rgba(255,255,255,.68); color: #30323a;
                transition: border-color .2s, box-shadow .2s;
            }
            #bvh-history-search:focus, #bvh-hp-search:focus {
                border-color: #fb7299; box-shadow: 0 0 0 3px rgba(251,114,153,.12);
            }
            .bvh-search-help-btn { flex: 0 0 28px; width: 28px; height: 28px; padding: 0; border: 1px solid #fb7299; border-radius: 50%; background: rgba(251,114,153,.12); color: #d94f7b; font-weight: 700; cursor: pointer; }
            .bvh-search-help { position: fixed; z-index: 2147483000; top: 0; left: 0; box-sizing:border-box; width: min(600px, calc(100vw - 32px)); max-height: min(64vh, 520px); overflow:auto; padding: 18px 20px; border: 1px solid rgba(225,220,228,.95); border-radius: 13px; background: rgba(255,255,255,.99); color: #30323a; box-shadow: 0 12px 32px rgba(35,25,40,.22); font-size:calc(var(--bvh-ui-font-size, 16px) * .9375); line-height: 1.8; white-space: normal; user-select: text; }
            .bvh-search-help[hidden] { display:none !important; }
            .bvh-search-help-head { position:sticky; top:-18px; z-index:1; display:flex; justify-content:space-between; align-items:center; margin:-18px -20px 12px; padding:13px 18px; border-bottom:1px solid rgba(225,220,228,.8); background:rgba(255,255,255,.98); color:#b44f75; font-size:calc(var(--bvh-ui-font-size, 16px) * 1.0625); font-weight:700; }
            .bvh-search-help-head button { width:30px; height:30px; border:0; border-radius:8px; background:rgba(251,114,153,.10); color:#b44f75; font-size:20px; cursor:pointer; }
            .bvh-search-help-head button:hover { background:rgba(251,114,153,.2); }
            .bvh-search-help-section + .bvh-search-help-section { margin-top:12px; padding-top:11px; border-top:1px solid rgba(225,220,228,.72); }
            .bvh-search-help-section strong { display:block; margin-bottom:4px; color:#51404a; font-size:calc(var(--bvh-ui-font-size, 16px) * .9375); }
            .bvh-search-help-section p { margin:0; color:#625b65; }

            #bvh-history-list, #bvh-hp-list {
                overflow-y: auto; border: 1px solid rgba(235,228,235,.8);
                border-radius: 12px; padding: 5px; background: rgba(255,255,255,.38);
                list-style: none; margin: 0;
            }
            #bvh-history-list { flex: 1 1 auto; min-height: 0; height: auto; }

            /* ── 加载态与转圈 ── */
            .bvh-history-loading {
                display: flex; flex-direction: column; align-items: center; justify-content: center;
                gap: 9px; min-height: 112px; padding: 18px 12px; color: #777; list-style: none;
                text-align: center; font-size: 13px;
            }
            .bvh-history-loading small { color: #999; font-size: 11px; }
            .bvh-history-loading-inline { flex-direction: row; justify-content: flex-start; min-height: 0; padding: 8px 10px; font-size: 12px; color: #999; }
            .bvh-history-loading-inline .bvh-loading-spinner { width: 13px; height: 13px; border-width: 2px; }
            .bvh-loading-spinner {
                width: 22px; height: 22px; border: 2px solid rgba(251,114,153,.22);
                border-top-color: #fb7299; border-right-color: #fb7299; border-radius: 50%;
                animation: bvh-loading-spin .78s linear infinite;
            }
            @keyframes bvh-loading-spin { to { transform: rotate(360deg); } }

            `,
            recordMenusAndDialogs: `
            /* [族 F · 菜单与对话框] 右键记录菜单与「调整观看次数」对话框。 */
            .bvh-record-context-menu {
                position: fixed; z-index: 2147483647; min-width: 188px; padding: 7px;
                box-sizing: border-box; border: 1px solid rgba(255,255,255,.78);
                border-radius: 14px; color: #30323a; background: rgba(255,255,255,.84);
                box-shadow: 0 12px 34px rgba(35,25,40,.2), inset 0 1px 0 rgba(255,255,255,.85);
                backdrop-filter: blur(18px) saturate(1.35);
                -webkit-backdrop-filter: blur(18px) saturate(1.35);
                animation: bvh-panel-in .16s cubic-bezier(.2,1.2,.35,1) both;
            }
            .bvh-record-context-title {
                padding: 5px 9px 7px; margin-bottom: 4px; color: #e95f89;
                font-size: 12px; font-weight: 700; border-bottom: 1px solid rgba(235,228,235,.8);
            }
            .bvh-record-context-action {
                display: block; width: 100%; padding: 9px 10px; border: 1px solid transparent;
                border-radius: 9px; text-align: left; font-size: 13px; color: #3a3940;
                background: transparent; cursor: pointer;
                transition: background .18s ease, border-color .18s ease, transform .18s ease;
            }
            .bvh-record-context-action:hover {
                background: rgba(255,240,245,.95); border-color: rgba(255,194,210,.8); transform: translateX(2px);
            }
            .bvh-record-context-action.is-danger { color: #d94f68; }
            .bvh-record-context-action.is-danger:hover {
                background: rgba(255,235,238,.95); border-color: rgba(244,170,180,.75);
            }
            /* ── 调整次数对话框 ── */
            .bvh-record-dialog-overlay {
                position: fixed; inset: 0; z-index: 2147483647; display: flex; align-items: flex-start;
                justify-content: center; padding: 20px; box-sizing: border-box;
                overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch;
                background: rgba(35,25,40,.22); backdrop-filter: blur(5px);
                -webkit-backdrop-filter: blur(5px); animation: bvh-record-fade-in .16s ease both;
            }
            .bvh-record-dialog {
                width: min(360px, calc(100vw - 36px)); box-sizing: border-box; padding: 20px;
                border: 1px solid rgba(255,255,255,.82); border-radius: 18px;
                color: #30323a; background: rgba(255,255,255,.92);
                box-shadow: 0 18px 55px rgba(35,25,40,.24), inset 0 1px 0 rgba(255,255,255,.9);
                margin: auto 0; flex-shrink: 0;
                backdrop-filter: blur(22px) saturate(1.35); -webkit-backdrop-filter: blur(22px) saturate(1.35);
                animation: bvh-record-dialog-in .22s cubic-bezier(.2,1.2,.35,1) both;
            }
            .bvh-record-dialog-title { color: #e95f89; font-size: 16px; font-weight: 700; }
            .bvh-record-dialog-desc { margin: 8px 0 16px; color: #77727b; font-size: 12px; line-height: 1.6; }
            .bvh-record-count-label { display: block; margin-bottom: 7px; color: #514b55; font-size: 12px; }
            .bvh-record-count-input {
                display: block; width: 100%; box-sizing: border-box; padding: 10px 12px;
                border: 1px solid #e8dce3; border-radius: 10px; outline: none;
                color: #30323a; background: rgba(255,255,255,.8); font-size: 15px;
                transition: border-color .18s ease, box-shadow .18s ease;
            }
            .bvh-record-count-input:focus { border-color: #fb7299; box-shadow: 0 0 0 3px rgba(251,114,153,.14); }
            .bvh-record-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 18px; }
            .bvh-record-dialog-btn {
                padding: 8px 15px; border: 1px solid #e8dce3; border-radius: 10px;
                color: #625b65; background: rgba(255,255,255,.7); font-size: 13px; cursor: pointer;
                transition: background .18s ease, transform .18s ease;
            }
            .bvh-record-dialog-btn:hover { background: #fff0f5; transform: translateY(-1px); }
            .bvh-record-dialog-btn.is-primary { border-color: #fb7299; color: #fff; background: #fb7299; }
            .bvh-record-dialog-btn.is-primary:hover { background: #ed648c; }
            /* [开发者模式] 写回对话框：红色警告 + 等宽 JSON 编辑区，明确“这是直接改库”。 */
            .bvh-dev-edit-dialog { width: min(720px, calc(100vw - 32px)); border-color: #e0324b; box-shadow: 0 18px 48px rgba(200,29,51,.22); }
            .bvh-dev-edit-dialog .bvh-record-dialog-title { color: #c81d33; }
            .bvh-dev-edit-note {
                margin: 0 0 10px; padding: 8px 11px; border-left: 4px solid #e0324b; border-radius: 0 8px 8px 0;
                background: color-mix(in srgb, #e0324b 9%, transparent); color: #8f1026; font-size: 12px; font-weight: 700;
            }
            .bvh-dev-edit-json {
                display: block; width: 100%; box-sizing: border-box; min-height: 300px; max-height: 52vh;
                padding: 10px 12px; border: 1px solid #e8dce3; border-radius: 10px; outline: none; resize: vertical;
                color: #30323a; background: rgba(255,255,255,.86); font-size: 12px; line-height: 1.55;
                font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; tab-size: 2;
            }
            .bvh-dev-edit-json:focus { border-color: #e0324b; box-shadow: 0 0 0 3px rgba(224,50,75,.14); }
            .bvh-dev-edit-hint { min-height: 18px; margin-top: 8px; color: #c81d33; font-size: 12px; font-weight: 700; }
            .bvh-record-dialog-btn.is-danger {
                border-color: #b3122c; color: #fff; font-weight: 800;
                background: linear-gradient(100deg, #d81b38, #ef5b6f); box-shadow: 0 5px 16px rgba(200,29,51,.28);
            }
            .bvh-record-dialog-btn.is-danger:hover { background: linear-gradient(100deg, #c4152f, #e04a5e); }
            @keyframes bvh-record-fade-in { from { opacity: 0; } to { opacity: 1; } }
            @keyframes bvh-record-dialog-in { from { opacity: 0; transform: translateY(8px) scale(.98); } to { opacity: 1; transform: translateY(0) scale(1); } }

            `,
            historyRecordsAndGroups: `
            /* [族 D · 列表] 单条记录、合集分组卡、分集子列表与快照条目。 */
            .bvh-history-item {
                font-size: calc(var(--bvh-ui-font-size, 16px) * .75); padding: 7px 5px; border-radius: 10px;
                line-height: 1.5; cursor: pointer; list-style: none;
                transition: background-color .24s ease, box-shadow .28s ease, transform .28s cubic-bezier(.2,.75,.25,1), border-color .24s ease;
            }
            .bvh-history-item:not(.bvh-history-group-item):hover { background: rgba(245,242,246,.72); }
            /* [族 D · 封面] 缩略图（5.16.0）。
               只有拿到合法地址时才加 bvh-has-cover；没有封面、或图片加载失败（onerror 会把
               这个类撤掉并删掉节点）时，下面这些规则一律不生效，排版与没有这功能时一致。
               三条硬约束，决定这块能不能稳、会不会把条目顶高：
               1) 图必须绝对定位、且高度跟着条目走（min() + calc(100%)），绝不参与纵向布局。
                  原先写死 50px 再加 min-height:64px，同一列表里带图/不带图的条目高度不同，
                  任何一次重渲染之后总高度都变，恢复滚动位置就会来回跳。
               2) 比例固定 16:9（aspect-ratio），宽度由高度推出来，所以条目矮的时候图自然变窄，
                  不会拉成竖长条，也不会把文字挤到下一行。
               3) 占位宽度要克制：条目首行是"[观看N次] [类型] BV号 | 进度"，左右一挤就会折行，
                  一折行整条就高出一截。图按 40px 高（约 71px 宽）、文字从 84px 起排，首行放得下。 */
            .bvh-cover {
                position: absolute; left: 7px; top: 50%; transform: translateY(-50%);
                height: min(40px, calc(100% - 8px)); width: auto; aspect-ratio: 16 / 9;
                display: block; object-fit: cover;
                overflow: hidden; border-radius: 5px;
                background: rgba(0, 0, 0, .05); pointer-events: none;
            }
            .bvh-history-item.bvh-has-cover:not(.bvh-compact) { position: relative; padding-left: 84px; }
            /* 合集组头与分集行的封面（5.16.1 适配）：有图才套 bvh-group-cover / bvh-part-cover。
               这两处原来是"绝对定位图 + padding-left 让位"，图只有 30–40px 高、文字被挤窄。
               现在统一改成 flex 横排：图是普通子项，宽度由内容决定；组头标题限两行，
               分集行标题单行省略，完整信息仍走「详情⌄」展开，不会因为加图丢掉。 */
            .bvh-group-head.bvh-group-cover { padding-left: 8px; }
            .bvh-group-head.bvh-group-cover > .bvh-cover {
                position: static; left: auto; top: auto; transform: none;
                flex: 0 0 auto; height: 54px; width: auto; aspect-ratio: 16 / 9;
                border-radius: 6px; object-fit: cover;
            }
            .bvh-group-head.bvh-group-cover .bvh-group-title {
                display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
                overflow: hidden; word-break: break-word;
            }
            .bvh-part-row.bvh-part-cover {
                display: flex; align-items: center; gap: 8px; padding-left: 8px;
            }
            .bvh-part-row.bvh-part-cover > .bvh-cover {
                position: static; left: auto; top: auto; transform: none;
                flex: 0 0 auto; height: 40px; width: auto; aspect-ratio: 16 / 9;
                border-radius: 5px; object-fit: cover;
            }
            .bvh-part-row.bvh-part-cover > .bvh-part-body { flex: 1 1 auto; min-width: 0; }
            .bvh-part-row.bvh-part-cover .bvh-part-title {
                overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
            }
            .bvh-part-row.bvh-part-cover .bvh-part-quick-meta {
                display: block; margin-left: 0;
                white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
            }
            .bvh-part-row.bvh-part-cover .bvh-part-quick-time { white-space: nowrap; }
            .bvh-part-row.bvh-part-cover .bvh-part-details { margin-left: 0; }
            /* [族 D · 紧凑条目] 5.16.1。只在"这条真有封面图"时套上 bvh-compact：
               有图走紧凑三行「图 + 标题两行 + 次数·作者」，没图仍用原来的多行完整排版
               （编号、进度、UP、快照照旧摆在面上），两套形态由 renderer 按 coverTag 决定。
               为什么紧凑形态这么排：
               1) 标题 -webkit-line-clamp:2 把高度钉死。之前是自由换行，标题长短不同就让条目
                  时高时矮，一条顶两三条，面板里能看到的记录数少一半。
               2) 图从绝对定位改成 flex 子项，固定 54px 高（16:9 约 96px 宽）。条目高度因此
                  只由"图高 + 内边距"决定，重渲染后恢复滚动位置不会再因图片加载而漂移。
               3) 文字块 flex:1 + min-width:0，面板拉宽就把宽度让给标题，省略号自然减少——
                  面板窄时才截断，不是硬写死字数。 */
            .bvh-history-item.bvh-compact {
                position: relative; display: flex; align-items: center; gap: 10px;
                min-height: 78px; padding: 8px 8px; box-sizing: border-box;
            }
            .bvh-compact > .bvh-cover {
                position: static; left: auto; top: auto; transform: none; pointer-events: none;
                flex: 0 0 auto; height: 54px; width: auto; aspect-ratio: 16 / 9;
                border-radius: 6px; object-fit: cover;
            }
            .bvh-compact > .bvh-item-body { flex: 1 1 auto; min-width: 0; }
            .bvh-compact .bvh-item-title {
                display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
                overflow: hidden; word-break: break-word;
                line-height: 1.4; min-height: 2.8em; font-weight: 500;
            }
            .bvh-compact .bvh-item-meta {
                margin-top: 3px; line-height: 1.35;
                white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
            }
            .bvh-compact .bvh-item-meta .bvh-exp-mark,
            .bvh-compact .bvh-item-meta .bvh-cold-origin { margin-right: 4px; }
            /* [族 D · 悬停详情] 5.16.1。全脚本共用一个 #bvh-item-detail 节点，
               挂在 body 上、position: fixed，所以必须走主题 token 才能跟上面板配色。 */
            #bvh-item-detail {
                position: fixed; z-index: 2147483647; width: 330px; max-width: calc(100vw - 16px);
                max-height: 62vh; overflow: auto; box-sizing: border-box;
                padding: 12px 13px; border-radius: 14px;
                border: 1px solid var(--bvh-theme-border, #eadfe5);
                background: var(--bvh-theme-panel, #fffafd);
                color: var(--bvh-theme-record-text, #39343a);
                box-shadow: 0 14px 38px rgba(35, 25, 40, .22), inset 0 1px 0 rgba(255, 255, 255, .55);
                font-size: calc(var(--bvh-ui-font-size, 16px) * .8); line-height: 1.55;
                animation: bvh-panel-in .16s cubic-bezier(.2, 1.2, .35, 1) both;
            }
            #bvh-item-detail .bvh-item-detail-title {
                margin-bottom: 7px; font-weight: 700; word-break: break-word;
                color: var(--bvh-theme-accent, #fb7299);
            }
            #bvh-item-detail .bvh-item-detail-row { display: flex; gap: 8px; margin: 2px 0; }
            #bvh-item-detail .bvh-item-detail-key {
                flex: 0 0 auto; min-width: 46px; color: var(--bvh-theme-muted, #77717c);
            }
            #bvh-item-detail .bvh-item-detail-val { flex: 1 1 auto; min-width: 0; word-break: break-word; }
            #bvh-item-detail .bvh-item-detail-actions {
                display: flex; flex-wrap: wrap; gap: 8px; margin-top: 11px;
            }
            #bvh-item-detail button {
                flex: 1 1 auto; min-height: 30px; padding: 5px 10px; cursor: pointer;
                border: 1px solid var(--bvh-theme-border, #eadfe5); border-radius: 9px;
                background: var(--bvh-theme-card, #fff); color: inherit; font-size: inherit;
                transition: background .18s ease, border-color .18s ease, color .18s ease;
            }
            #bvh-item-detail button:hover {
                border-color: var(--bvh-theme-accent, #fb7299); color: var(--bvh-theme-accent, #fb7299);
                background: color-mix(in srgb, var(--bvh-theme-accent, #fb7299) 10%, var(--bvh-theme-card, #fff));
            }
            #bvh-item-detail .bvh-item-detail-hint {
                margin-top: 9px; color: var(--bvh-theme-muted, #77717c); font-size: .92em;
            }
            /* [族 A · 封面补齐面板] 5.16.0。独立浮层，不进设置窗口的滚动区。 */
            .bvh-cover-fill-mask {
                position: fixed; inset: 0; z-index: 999999; display: flex;
                align-items: center; justify-content: center;
                background: rgba(20, 16, 22, .38);
            }
            .bvh-cover-fill-panel {
                width: min(560px, 92vw); max-height: 78vh; display: flex; flex-direction: column;
                background: var(--bvh-theme-panel, #fffafd); color: var(--bvh-theme-record-text, #39343a);
                border: 1px solid var(--bvh-theme-border, #eadfe5); border-radius: 14px;
                box-shadow: 0 18px 48px rgba(48, 30, 52, .28);
                font-size: calc(var(--bvh-ui-font-size, 16px) * .8); overflow: hidden;
            }
            .bvh-cover-fill-head {
                display: flex; align-items: center; justify-content: space-between;
                padding: 12px 14px; font-weight: 650; border-bottom: 1px solid var(--bvh-theme-border, #eadfe5);
            }
            .bvh-cover-fill-head button { border: 0; background: transparent; cursor: pointer; font-size: 1.1em; color: inherit; }
            .bvh-cover-fill-note { margin: 10px 14px 0; color: var(--bvh-theme-muted, #77717c); line-height: 1.6; }
            .bvh-cover-fill-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 10px 14px; }
            .bvh-cover-fill-actions button {
                padding: 4px 10px; border-radius: 8px; cursor: pointer; font-size: .95em;
                border: 1px solid var(--bvh-theme-border, #eadfe5); background: var(--bvh-theme-card, #fff); color: inherit;
            }
            .bvh-cover-fill-actions button[data-start] { border-color: var(--bvh-theme-accent, #fb7299); color: var(--bvh-theme-accent, #fb7299); }
            .bvh-cover-fill-picked { margin-left: auto; color: var(--bvh-theme-muted, #77717c); }
            .bvh-cover-fill-progress { margin: 0 14px 8px; padding: 6px 9px; border-radius: 8px; background: rgba(0, 0, 0, .04); }
            .bvh-cover-fill-list { list-style: none; margin: 0; padding: 0 8px 12px; overflow-y: auto; }
            .bvh-cover-fill-list li { padding: 3px 6px; border-radius: 7px; }
            .bvh-cover-fill-list li:hover { background: rgba(0, 0, 0, .035); }
            .bvh-cover-fill-list li.is-done { opacity: .45; }
            .bvh-cover-fill-list label { display: flex; align-items: center; gap: 7px; cursor: pointer; }
            .bvh-cover-fill-key { font-variant-numeric: tabular-nums; color: var(--bvh-theme-muted, #77717c); min-width: 78px; }
            .bvh-cover-fill-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
            /* 冷库来源标记：这条热层已经没有副本，补写要走数据库那条路径。 */
            .bvh-cover-fill-cold {
                flex: 0 0 auto; margin-right: 6px; padding: 1px 5px; border-radius: 5px;
                border: 1px solid color-mix(in srgb, var(--bvh-theme-accent, #fb7299) 45%, transparent);
                background: color-mix(in srgb, var(--bvh-theme-accent, #fb7299) 12%, transparent);
                color: var(--bvh-theme-accent, #fb7299); font-size: .86em; white-space: nowrap;
            }
            /* [族 D · 同步明细] 本次同步“新增 + 更新”的临时卡片：默认收起，刷新页面即消失。 */
            .bvh-sync-changes-card {
                border: 1px dashed rgba(214,198,215,.9); border-radius: 10px; padding: 8px 10px;
                background: color-mix(in srgb, var(--bvh-theme-accent,#fb7299) 6%, transparent);
                cursor: default;
            }
            .bvh-sync-changes-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; cursor: pointer; }
            .bvh-sync-changes-title { font-weight: 650; color: var(--bvh-theme-settings-text,#624b54); }
            .bvh-sync-changes-count { font-size: .92em; color: var(--bvh-theme-muted,#77717c); }
            .bvh-sync-changes-toggle {
                margin-left: auto; padding: 3px 9px; font-size: .85em; border-radius: 8px; cursor: pointer;
                border: 1px solid var(--bvh-theme-border,#eadfe5); background: var(--bvh-theme-card,#fff);
                color: var(--bvh-theme-settings-text,#624b54);
            }
            .bvh-sync-changes-note { margin-top: 4px; font-size: .82em; color: var(--bvh-theme-muted,#77717c); }
            .bvh-sync-changes-list { list-style: none; margin: 8px 0 0; padding: 0; max-height: 220px; overflow-y: auto; }
            .bvh-sync-change-row { display: flex; gap: 6px; align-items: baseline; padding: 3px 0; font-size: .86em; border-top: 1px solid rgba(224,216,227,.5); }
            .bvh-sync-change-row:first-child { border-top: 0; }
            .bvh-sync-change-kind {
                flex: 0 0 auto; padding: 0 5px; border-radius: 6px; font-size: .92em;
                background: color-mix(in srgb, var(--bvh-theme-accent,#fb7299) 18%, transparent);
                color: var(--bvh-theme-settings-text,#624b54);
            }
            .bvh-sync-change-key { flex: 0 1 auto; min-width: 0; overflow-wrap: anywhere; color: var(--bvh-theme-settings-text,#624b54); }
            .bvh-sync-change-detail { flex: 1 1 auto; min-width: 0; text-align: right; color: var(--bvh-theme-muted,#77717c); }
            .bvh-sync-change-empty { padding: 6px 0; font-size: .86em; color: var(--bvh-theme-muted,#77717c); }
            .bvh-sync-changes-actions { display: flex; gap: 8px; margin-top: 8px; }
            .bvh-sync-changes-actions button {
                padding: 4px 10px; font-size: .85em; border-radius: 8px; cursor: pointer;
                border: 1px solid var(--bvh-theme-border,#eadfe5); background: var(--bvh-theme-card,#fff);
                color: var(--bvh-theme-settings-text,#624b54);
            }
            .bvh-sync-changes-actions button:hover { background: color-mix(in srgb, var(--bvh-theme-accent,#fb7299) 12%, var(--bvh-theme-card,#fff)); }
            .bvh-history-group-item {
                position: relative; padding: 0; margin: 0 1px 9px; overflow: hidden;
                border: 1px solid rgba(224,216,227,.82); border-radius: 12px;
                background: rgba(255,255,255,.84);
                box-shadow: 0 2px 5px rgba(52,39,58,.045), 0 1px 0 rgba(255,255,255,.9) inset;
                transform: translateY(0);
            }
            .bvh-history-group-item:hover {
                background: rgba(255,255,255,.98); border-color: rgba(214,198,215,.95);
                box-shadow: 0 7px 16px rgba(52,39,58,.09), 0 2px 4px rgba(52,39,58,.035);
                transform: translateY(-2px); z-index: 1;
            }
            /* ── 合集分组头 ── */
            .bvh-group-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 9px 11px 8px; cursor: pointer; transition: background-color .22s ease; }
            .bvh-group-head:hover { background: rgba(251,239,249,.72); }
            .bvh-group-main { min-width: 0; flex: 1 1 auto; }
            .bvh-group-title-line { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; }
            .bvh-group-title { font-size: calc(var(--bvh-ui-font-size, 16px) * .75); font-weight: 650; color: #393640; line-height: 1.55; overflow-wrap: anywhere; transition: color .2s ease; }
            .bvh-group-head:hover .bvh-group-title { color: #b44f83; }
            .bvh-group-latest { margin-top: 6px; color: #88818d; font-size: calc(var(--bvh-ui-font-size, 16px) * .6875); line-height: 1.65; overflow-wrap: anywhere; }
            .bvh-group-toggle { flex: 0 0 auto; border: 1px solid rgba(220,211,223,.9); border-radius: 8px; padding: 5px 8px; background: rgba(247,244,249,.9); color: #766a7c; font-size: 11px; cursor: pointer; transition: background .22s ease, border-color .22s ease, transform .22s ease; }
            .bvh-group-toggle:hover { background: #f0eaf3; border-color: #d6c8dc; transform: translateY(-1px); }
            .bvh-group-actions { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }
            .bvh-part-label { display: inline-flex; align-items: center; padding: 2px 7px; border: 1px solid rgba(220,207,223,.9); border-radius: 6px; background: rgba(247,242,249,.95); color: #806d88; font-size: 10px; line-height: 1.45; white-space: nowrap; }
            /* ── 分集子列表 ── */
            .bvh-group-children { padding: 0 10px 10px 15px; }
            .bvh-group-children[hidden] { display: none !important; }
            .bvh-small-collection-box {
                margin: 10px 0 8px; overflow: hidden; border: 1px solid rgba(220,207,230,.92);
                border-left: 3px solid #c28fce; border-radius: 10px; background: rgba(248,243,251,.76);
                box-shadow: 0 1px 3px rgba(66,42,75,.035);
                transition: background-color .24s ease, border-color .24s ease, box-shadow .28s ease, transform .28s cubic-bezier(.2,.75,.25,1);
            }
            .bvh-small-collection-box:hover { background: rgba(252,247,255,.98); border-color: rgba(194,143,206,.78); border-left-color: #a965bd; box-shadow: 0 5px 13px rgba(101,62,115,.10); transform: translateY(-1px); }
            .bvh-small-collection-head { display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 6px 9px; cursor: pointer; user-select: none; transition: background-color .2s ease, color .2s ease; }
            .bvh-small-collection-head:hover { background: rgba(229,207,239,.42); }
            .bvh-small-collection-mark { flex: 0 0 7px; width: 7px; height: 7px; border-radius: 2px; background: #bd7dce; box-shadow: 0 0 0 3px rgba(189,125,206,.12); }
            .bvh-small-collection-name { min-width: 0; flex: 1 1 auto; color: #63466f; font-size: 11px; font-weight: 700; line-height: 1.5; overflow-wrap: anywhere; }
            .bvh-small-collection-count { flex: 0 0 auto; color: #9b83a5; font-size: 10px; white-space: nowrap; }
            .bvh-small-collection-chevron { flex: 0 0 auto; color: #a27caf; font-size: 14px; transition: transform .22s ease; }
            .bvh-small-collection-box.is-collapsed .bvh-small-collection-chevron { transform: rotate(-90deg); }
            .bvh-small-collection-body { padding: 0 7px 6px 9px; }
            .bvh-small-collection-box.is-collapsed .bvh-small-collection-body { display: none; }
            .bvh-part-row {
                padding: 6px 8px 6px 9px; margin-top: 4px; border: 1px solid transparent;
                border-left: 2px solid rgba(196,177,207,.58); border-radius: 7px;
                background: rgba(255,255,255,.56); cursor: pointer;
                transition: background-color .2s ease, border-color .2s ease, box-shadow .22s ease, transform .22s cubic-bezier(.2,.75,.25,1);
            }
            .bvh-part-row:hover { background: #fff; border-color: rgba(220,185,231,.92); border-left-color: #bd79ce; box-shadow: 0 3px 9px rgba(91,56,104,.085); transform: translateX(2px) scale(1.003); }
            .bvh-part-row.is-detail-open { background: rgba(255,255,255,.96); border-color: rgba(220,185,231,.8); }
            .bvh-part-main-line { display: flex; align-items: center; gap: 7px; min-width: 0; }
            .bvh-part-title { min-width: 0; flex: 1 1 auto; color: #393640; font-size: calc(var(--bvh-ui-font-size, 16px) * .6875); font-weight: 550; line-height: 1.55; overflow-wrap: anywhere; }
            .bvh-part-row:hover .bvh-part-title { color: #a54ebd; }
            .bvh-part-detail-toggle { flex: 0 0 auto; padding: 2px 5px; border: 1px solid transparent; border-radius: 5px; background: transparent; color: #9b8ba2; font-size: 10px; cursor: pointer; transition: background .18s ease, color .18s ease, border-color .18s ease; }
            .bvh-part-detail-toggle:hover { color: #a54ebd; border-color: #e7c9ef; background: #fbf1ff; }
            .bvh-part-quick-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 12px; margin: 3px 0 0 28px; color: #928896; font-size: 10px; line-height: 1.5; }
            .bvh-part-quick-meta strong { color: #74617d; font-weight: 650; }
            .bvh-part-quick-time { min-width: 0; overflow-wrap: anywhere; }
            .bvh-part-details { margin: 7px 0 2px 28px; padding: 6px 8px; border-top: 1px solid rgba(226,210,233,.8); border-radius: 0 0 5px 5px; background: rgba(248,242,251,.52); cursor: default; }
            .bvh-part-details[hidden] { display: none !important; }
            .bvh-part-detail-line { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 6px; color: #8f8394; font-size: 10px; line-height: 1.6; }
            .bvh-part-snapshots { margin-top: 6px; padding-top: 6px; border-top: 1px dashed rgba(228,220,232,.85); font-size: 10px; line-height: 1.55; }
            .bvh-part-section-title { margin-bottom: 6px; color: #8c8191; font-size: 10px; letter-spacing: .04em; }
            .bvh-snapshot-item { display: flex; align-items: baseline; flex-wrap: wrap; gap: 8px; padding: 4px 0; color: #766d7b; }
            .bvh-snapshot-item + .bvh-snapshot-item { border-top: 1px dashed rgba(226,218,230,.72); }
            .bvh-snapshot-time { min-width: 0; flex: 1 1 130px; overflow-wrap: anywhere; }
            .bvh-snapshot-progress { flex: 0 0 auto; color: #8b7b94; }
            .bvh-snapshot-empty { color: #aaa2ad; padding: 3px 0; }
            .bvh-history-header {
                font-weight: bold; color: #fb7299; background: #fef4f7;
                border-radius: 9px; padding: 7px 6px; list-style: none;
            }
            .bvh-history-header-green { color: #27ae60; background: #f0f9f3; }
            .bvh-history-divider {
                height: 2px; background: #f1f1f1; margin: 8px 4px;
                border-radius: 2px; pointer-events: none; list-style: none;
            }

            .bvh-exp-mark { color: #f56c6c; }
            .bvh-count-mark { color: #27ae60; font-weight: bold; }
            .bvh-warn-text { color: #e67e22; font-weight: bold; }

            `,
            historyPagePanel: `
            /* [族 A · 面板] 历史记录页左下角入口卡与主面板。 */
            #bvh-history-page-entry { position: fixed; left: 24px; bottom: 24px; z-index: 9999; }
            /* 历史页入口卡片只增加高度，不开放尺寸拖拽，保持与视频页相同的收起/展开逻辑。 */
            #bvh-history-page-entry #bvh-status-float {
                min-height: 66px; padding-top: 17px; padding-bottom: 17px;
                display: flex; flex-direction: column; justify-content: center;
            }
            #bvh-history-page-panel {
                position: fixed; left: 24px; bottom: 92px;
                width: 480px; height: 440px; resize: both; min-width: 320px; min-height: 240px; max-width: calc(100vw - 16px); max-height: calc(100vh - 16px); border-radius: 20px;
                background: rgba(255,255,255,.78); color: #30323a;
                box-shadow: 0 18px 48px rgba(35,25,40,.18), inset 0 1px 0 rgba(255,255,255,.8);
                backdrop-filter: blur(22px) saturate(1.35);
                -webkit-backdrop-filter: blur(22px) saturate(1.35);
                z-index: 9998; display: none; overflow: hidden; box-sizing: border-box;
                border: 1px solid rgba(255,255,255,.78);
                transition: opacity .32s ease, transform .52s cubic-bezier(.22,1,.36,1);
            }
            #bvh-history-page-panel.bvh-hp-show {
                display: block; animation: bvh-panel-in .38s cubic-bezier(.22,1,.36,1);
            }
            `,
            panelDragAndResize: `
            /* [族 H · 状态修饰] 拖动 / 调整尺寸时的降级绘制与预览提示。 */
            /* 调整尺寸时暂停昂贵的毛玻璃与子树绘制；半透明遮罩只负责遮住内容，不再执行 backdrop-filter。 */
            #bvh-history-panel.bvh-resizing,
            #bvh-history-page-panel.bvh-resizing {
                transition: none !important;
                animation: none !important;
                backdrop-filter: none !important;
                -webkit-backdrop-filter: none !important;
                box-shadow: none !important;
                background: color-mix(in srgb,var(--bvh-theme-panel,#fffafd) 96%,transparent) !important;
                contain: strict !important;
                isolation: isolate !important;
            }
            /* 拖动搜索面板时临时切换为轻量预览：不让超长结果列表和毛玻璃每帧重绘；松手后完整恢复。 */
            #bvh-history-panel.bvh-dragging,
            #bvh-history-page-panel.bvh-dragging {
                transition: none !important;
                animation: none !important;
                backdrop-filter: none !important;
                -webkit-backdrop-filter: none !important;
                box-shadow: 0 8px 24px rgba(35,25,40,.14) !important;
                background: color-mix(in srgb,var(--bvh-theme-panel,#fffafd) 94%,transparent) !important;
                contain: strict !important;
                isolation: isolate !important;
                will-change: left, top;
            }
            #bvh-history-panel.bvh-compositor-dragging,
            #bvh-history-page-panel.bvh-compositor-dragging {
                transition: none !important;
                animation: none !important;
                backdrop-filter: none !important;
                -webkit-backdrop-filter: none !important;
                box-shadow: 0 8px 24px rgba(35,25,40,.14) !important;
                background: color-mix(in srgb,var(--bvh-theme-panel,#fffafd) 96%,transparent) !important;
                contain: strict !important;
                isolation: isolate !important;
                will-change: transform;
            }
            #bvh-history-panel.bvh-dragging > *,
            #bvh-history-page-panel.bvh-dragging > *,
            #bvh-history-panel.bvh-compositor-dragging > *,
            #bvh-history-page-panel.bvh-compositor-dragging > * { visibility: hidden !important; }
            #bvh-history-panel.bvh-dragging::before,
            #bvh-history-page-panel.bvh-dragging::before,
            #bvh-history-panel.bvh-compositor-dragging::before,
            #bvh-history-page-panel.bvh-compositor-dragging::before {
                content: "移动搜索卡片";
                position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
                color: var(--bvh-theme-accent,#fb7299); font-size: 13px; font-weight: 600; pointer-events: none;
            }
            #bvh-history-panel.bvh-compositor-dragging,
            #bvh-history-page-panel.bvh-compositor-dragging {
                transition:none !important; animation:none !important; backdrop-filter:none !important;
                -webkit-backdrop-filter:none !important; background:color-mix(in srgb,var(--bvh-theme-panel,#fffafd) 96%,transparent) !important;
                box-shadow:0 8px 24px rgba(35,25,40,.14) !important; will-change:transform;
            }
            /* 调整期间直接移除列表与控件子树，避免超长列表继续参与每一帧布局；结束后自动恢复。 */
            #bvh-history-panel.bvh-resizing > *,
            #bvh-history-page-panel.bvh-resizing > * { display: none !important; }
            .bvh-resize-handle {
                position: absolute; right: 2px; bottom: 2px; z-index: 2147483001;
                width: 18px; height: 18px; cursor: nwse-resize; touch-action: none;
                border-radius: 4px 0 12px 0;
                background: linear-gradient(135deg, transparent 0 42%, color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 55%,transparent) 43% 49%, transparent 50% 61%, color-mix(in srgb,var(--bvh-theme-accent,#fb7299) 72%,transparent) 62% 68%, transparent 69%);
            }
            .bvh-resize-preview { border:2px dashed var(--bvh-theme-accent,#fb7299); background:color-mix(in srgb,var(--bvh-theme-panel,#fffafd) 96%,transparent); }
            .bvh-resize-preview > div { color:var(--bvh-theme-accent,#fb7299); }
            .bvh-resizing > .bvh-resize-handle { display: block !important; }
            #bvh-history-panel.bvh-resizing > .bvh-resize-handle,
            #bvh-history-page-panel.bvh-resizing > .bvh-resize-handle { display: block !important; }
            #bvh-history-panel.bvh-resizing::before, #bvh-history-page-panel.bvh-resizing::before { content: "正在调整大小…"; position:absolute; left:14px; top:13px; color:var(--bvh-theme-accent,#fb7299); font-size:13px; font-weight:700; }
            #bvh-history-panel.bvh-resizing::after,
            #bvh-history-page-panel.bvh-resizing::after {
                content: ""; position: absolute; inset: 0; z-index: 2147483000;
                border-radius: inherit; pointer-events: none;
                background: color-mix(in srgb,var(--bvh-theme-panel,#fffafd) 8%,transparent);
                backdrop-filter: none !important; -webkit-backdrop-filter: none !important;
            }
            `,
            historyPageControls: `
            /* [族 D · 控件] 历史页顶栏、操作按钮、存储信息与列表渲染遮罩。 */
            #bvh-hp-drag-bar {
                display: flex; align-items: center; justify-content: space-between;
                padding: 10px 14px;
                background: linear-gradient(135deg, rgba(251,114,153,.94) 0%, rgba(255,158,187,.88) 100%);
                color: #fff; border-radius: 18px 18px 0 0; font-size: 13px; font-weight: 600;
                cursor: grab; user-select: none; touch-action:none;
            }
            #bvh-hp-drag-bar:active { cursor: grabbing; }
            #bvh-hp-close-btn {
                background: rgba(255,255,255,.28); color: #fff; border: none;
                width: 22px; height: 22px; border-radius: 50%; cursor: pointer;
                font-size: 12px; line-height: 1;
            }
            #bvh-hp-close-btn:hover { background: rgba(255,255,255,.48); }
            #bvh-hp-inner {
                padding: 12px; height: calc(100% - 44px); box-sizing: border-box;
                display: flex; flex-direction: column; gap: 10px;
            }
            #bvh-hp-storage { margin: 0; padding-bottom: 5px; font-size: 11px; }
            .bvh-hp-actions { display: flex; gap: 8px; }
            /* 按钮高度走变量：这个值在设置页“面板尺寸”组里调，默认 34px（见 HP_ACTIONS_HEIGHT）。
               用 flex 居中，改 min-height 就能真正决定高度，不会被内边距顶回去。 */
            .bvh-hp-actions button {
                flex: 1; display: flex; align-items: center; justify-content: center;
                min-height: var(--bvh-hp-actions-btn-height, 34px); padding: 4px 7px;
                border: 1px solid rgba(225,220,228,.8);
                border-radius: 11px; background: rgba(255,255,255,.64); color: #3a3940;
                transition: transform .22s ease, background .22s ease, border-color .22s ease;
                font-size: 11px; line-height: 1.35; cursor: pointer;
            }
            .bvh-hp-actions button:hover {
                background: rgba(255,240,245,.9); border-color: #ffc2d2; transform: translateY(-1px);
            }
            .bvh-hp-actions button:focus { outline: none; }
            #bvh-hp-list { flex: 1; }
            #bvh-history-list.bvh-list-rendering,
            #bvh-hp-list.bvh-list-rendering {
                position: relative;
            }
            #bvh-history-list.bvh-list-rendering::before,
            #bvh-hp-list.bvh-list-rendering::before {
                content: "";
                position: absolute;
                inset: 0;
                z-index: 2;
                border-radius: 12px;
                background: color-mix(in srgb,var(--bvh-theme-panel,#fffafd) 82%,transparent);
                pointer-events: none; touch-action: pan-y;
            }
            `,
            themeVariablesAndOverrides: `
            /* [族 G · 主题变量] 主题 token 定义 + 各组件对 token 的映射；默认 B 站粉。 */
            :root {
                --bvh-theme-accent:#fb7299; --bvh-theme-accent-2:#f6a0b9;
                --bvh-theme-panel:#fffafd; --bvh-theme-card:#fff; --bvh-theme-text:#624b54;
                --bvh-theme-settings-text:#624b54; --bvh-theme-record-text:#39343a;
                --bvh-theme-muted:#77717c; --bvh-theme-border:#eadfe5;
                --bvh-theme-progress-start:#fb7299; --bvh-theme-progress-end:#f7a4bd;
                --bvh-theme-header-start:#f45f8b; --bvh-theme-header-end:#ffb4ca;
                --bvh-theme-header-text:#fff; --bvh-theme-search-border:#eadfe5;
                --bvh-theme-slider-dot:#d65b80;
                --bvh-theme-accent-text:#fff; --bvh-theme-watch-count-text:#27ae60;
            }
            /* ── 面板壳统一映射到主题 token ── */
            #bvh-history-page-panel, #bvh-history-panel, #bvh-menu-panel, .bvh-settings-dialog {
                background-color:var(--bvh-theme-panel) !important; color:var(--bvh-theme-text);
                border-color:var(--bvh-theme-border) !important;
            }
            #bvh-status-float { background:color-mix(in srgb,var(--bvh-theme-card) 90%,transparent); color:var(--bvh-theme-record-text); border-left-color:var(--bvh-theme-accent); }
            .bvh-float-accent { color:var(--bvh-theme-accent) !important; }
            .bvh-float-accent-2 { color:var(--bvh-theme-watch-count-text,#27ae60) !important; }
            .bvh-count-mark { color:var(--bvh-theme-watch-count-text,#27ae60) !important; }
            .bvh-float-record { color:var(--bvh-theme-record-text) !important; }
            .bvh-float-muted { color:var(--bvh-theme-muted) !important; }
            .bvh-settings-dialog, .bvh-settings-dialog .bvh-setting-row > span,
            .bvh-settings-dialog .bvh-setting-group h4, .bvh-settings-dialog .bvh-setting-note,
            .bvh-settings-header strong, .bvh-settings-footer button, .bvh-setting-number,
            .bvh-setting-row select, .bvh-settings-intro strong, .bvh-settings-intro p,
            .bvh-hp-actions button, #bvh-hp-search, .bvh-storage-info,
            .bvh-search-help, .bvh-setting-tooltip { color:var(--bvh-theme-settings-text) !important; }
            .bvh-history-item, .bvh-history-group-item, .bvh-part-row, .bvh-group-title,
            .bvh-part-title, #bvh-status-float { color:var(--bvh-theme-record-text); }
            .bvh-history-item small, .bvh-group-latest, .bvh-part-quick-meta,
            .bvh-part-detail-line, .bvh-snapshot-item { color:var(--bvh-theme-muted); }
            #bvh-status-float.bvh-docked { background:var(--bvh-theme-accent); }
            #bvh-status-float.bvh-docked:hover, #bvh-status-float.bvh-docked:focus-within { background:var(--bvh-theme-card); border-left-color:var(--bvh-theme-accent); }
            #bvh-status-float.bvh-docked { box-shadow:0 4px 18px color-mix(in srgb,var(--bvh-theme-accent) 35%,transparent); }
            #bvh-status-float [style*="color:#666"], #bvh-status-float [style*="color: #666"],
            #bvh-status-float [style*="color:#555"], #bvh-status-float [style*="color: #555"],
            #bvh-status-float [style*="color:#888"] { color:var(--bvh-theme-muted) !important; }
            #bvh-status-float [style*="color:#fb7299"] { color:var(--bvh-theme-accent) !important; }
            #bvh-status-float [style*="color:#27ae60"] { color:var(--bvh-theme-accent-2) !important; }
            #bvh-hp-drag-bar { color:var(--bvh-theme-header-text) !important; background:linear-gradient(135deg,var(--bvh-theme-header-start),var(--bvh-theme-header-end)) !important; }
            #bvh-menu-panel button:hover { background:color-mix(in srgb,var(--bvh-theme-accent) 12%,var(--bvh-theme-card)) !important; border-color:color-mix(in srgb,var(--bvh-theme-accent) 45%,var(--bvh-theme-border)) !important; color:var(--bvh-theme-accent) !important; box-shadow:0 4px 12px color-mix(in srgb,var(--bvh-theme-accent) 12%,transparent) !important; }
            #bvh-menu-panel #bvh-show-history { border-color:color-mix(in srgb,var(--bvh-theme-accent) 35%,transparent) !important; background:linear-gradient(110deg,color-mix(in srgb,var(--bvh-theme-accent) 18%,transparent),var(--bvh-theme-card)) !important; color:var(--bvh-theme-accent) !important; }
            .bvh-settings-header button:hover, .bvh-setting-row small, .bvh-setting-row b,
            .bvh-setting-group h4:before { color:var(--bvh-theme-accent) !important; }
            .bvh-settings-header button:hover { background:color-mix(in srgb,var(--bvh-theme-accent) 12%,var(--bvh-theme-card)) !important; border-color:color-mix(in srgb,var(--bvh-theme-accent) 40%,var(--bvh-theme-border)) !important; }
            .bvh-slider-node.is-active span { color:var(--bvh-theme-slider-dot) !important; }
            .bvh-setting-group h4:before { background:linear-gradient(var(--bvh-theme-accent),var(--bvh-theme-accent-2)) !important; }
            .bvh-settings-footer [data-save] { border-color:var(--bvh-theme-accent) !important; background:linear-gradient(110deg,var(--bvh-theme-accent),var(--bvh-theme-accent-2)) !important; box-shadow:0 5px 18px color-mix(in srgb,var(--bvh-theme-accent) 24%,transparent) !important; }
            .bvh-setting-number:focus, .bvh-setting-row select:focus, .bvh-record-count-input:focus { border-color:var(--bvh-theme-accent) !important; box-shadow:0 0 0 3px color-mix(in srgb,var(--bvh-theme-accent) 18%,transparent) !important; }
            .bvh-playback-history-dragbar strong, .bvh-record-context-title, .bvh-record-dialog-title,
            .bvh-group-head:hover .bvh-group-title, .bvh-part-row:hover .bvh-part-title,
            .bvh-part-detail-toggle:hover, .bvh-search-help-head, .bvh-playback-menu-head span { color:var(--bvh-theme-accent) !important; }
            .bvh-playback-history-dragbar:after, #bvh-history-close, #bvh-history-close:hover,
            .bvh-search-help-head button { color:var(--bvh-theme-accent) !important; background:color-mix(in srgb,var(--bvh-theme-accent) 12%,var(--bvh-theme-card)) !important; border-color:color-mix(in srgb,var(--bvh-theme-accent) 28%,var(--bvh-theme-border)) !important; }
            .bvh-search-help-head button:hover, .bvh-record-dialog-btn:hover,
            .bvh-group-toggle:hover, .bvh-part-detail-toggle:hover { background:color-mix(in srgb,var(--bvh-theme-accent) 12%,var(--bvh-theme-card)) !important; border-color:color-mix(in srgb,var(--bvh-theme-accent) 40%,var(--bvh-theme-border)) !important; }
            .bvh-record-dialog-btn.is-primary, .bvh-record-dialog-btn.is-primary:hover { background:var(--bvh-theme-accent) !important; border-color:var(--bvh-theme-accent) !important; }
            .bvh-menu-drag-hint { color:var(--bvh-theme-accent) !important; background:color-mix(in srgb,var(--bvh-theme-accent) 10%,var(--bvh-theme-card)) !important; border-color:color-mix(in srgb,var(--bvh-theme-accent) 28%,var(--bvh-theme-border)) !important; }
            #bvh-history-panel.bvh-resizing:before, #bvh-history-page-panel.bvh-resizing:before,
            #bvh-history-panel.bvh-dragging:before, #bvh-history-page-panel.bvh-dragging:before,
            #bvh-history-panel.bvh-compositor-dragging:before, #bvh-history-page-panel.bvh-compositor-dragging:before { color:var(--bvh-theme-accent) !important; }
            #bvh-history-page-entry [style*="color:#fb7299"], #bvh-status-float [style*="color:#fb7299"] { color:var(--bvh-theme-accent) !important; }
            #bvh-history-page-entry #bvh-status-float { color:var(--bvh-theme-record-text); }
            .bvh-page-entry-content { display:flex; align-items:center; gap:11px; }
            .bvh-page-entry-icon { flex:0 0 auto; font-size:23px; line-height:1; }
            .bvh-page-entry-copy { display:flex; min-width:0; flex-direction:column; gap:3px; }
            .bvh-page-entry-title { color:var(--bvh-theme-accent) !important; font-size:14px; font-weight:700; line-height:1.25; }
            .bvh-page-entry-subtitle { color:var(--bvh-theme-muted) !important; font-size:11px; line-height:1.3; }
            .bvh-settings-header { background:linear-gradient(105deg,color-mix(in srgb,var(--bvh-theme-accent) 14%,transparent),color-mix(in srgb,var(--bvh-theme-accent-2) 10%,transparent) 65%,transparent) !important; }
            .bvh-settings-intro { border-color:color-mix(in srgb,var(--bvh-theme-accent) 25%,transparent); background:linear-gradient(115deg,color-mix(in srgb,var(--bvh-theme-accent) 12%,var(--bvh-theme-panel)),var(--bvh-theme-card) 62%,color-mix(in srgb,var(--bvh-theme-accent-2) 10%,var(--bvh-theme-panel))) !important; }
            .bvh-setting-note { background:linear-gradient(110deg,color-mix(in srgb,var(--bvh-theme-accent) 8%,var(--bvh-theme-panel)),color-mix(in srgb,var(--bvh-theme-card) 78%,transparent)) !important; }
            .bvh-settings-intro-mark { background:linear-gradient(145deg,var(--bvh-theme-accent),var(--bvh-theme-accent-2)) !important; box-shadow:0 5px 14px color-mix(in srgb,var(--bvh-theme-accent) 25%,transparent) !important; }
            .bvh-setting-group h4:before { box-shadow:0 0 9px color-mix(in srgb,var(--bvh-theme-accent) 28%,transparent) !important; }
            #bvh-playback-history-dragbar strong, .bvh-playback-history-dragbar strong,
            .bvh-record-context-title, .bvh-record-dialog-title, .bvh-settings-header button:hover,
            .bvh-setting-row b { color:var(--bvh-theme-accent) !important; }
            #bvh-history-close, #bvh-history-close:hover { background:color-mix(in srgb,var(--bvh-theme-accent) 18%,transparent); color:var(--bvh-theme-accent); }
            /* ── 列表与条目映射 ── */
            #bvh-history-list, #bvh-hp-list { background:color-mix(in srgb,var(--bvh-theme-card) 62%,transparent); border-color:var(--bvh-theme-border); }
            .bvh-history-item:not(.bvh-history-header):not(.bvh-history-group-item), .bvh-history-group-item,
            .bvh-part-row { background:var(--bvh-theme-card); color:var(--bvh-theme-record-text); border-color:var(--bvh-theme-border); }
            .bvh-group-title, .bvh-part-title { color:var(--bvh-theme-record-text); }
            .bvh-group-latest, .bvh-part-quick-meta, .bvh-part-detail-line,
            .bvh-snapshot-item, .bvh-snapshot-progress { color:var(--bvh-theme-muted); }
            .bvh-history-item:not(.bvh-history-group-item):hover, .bvh-part-row:hover { background:color-mix(in srgb,var(--bvh-theme-accent) 10%,var(--bvh-theme-card)); }
            .bvh-hp-actions button:hover { background:color-mix(in srgb,var(--bvh-theme-accent) 10%,var(--bvh-theme-card)); border-color:color-mix(in srgb,var(--bvh-theme-accent) 52%,var(--bvh-theme-border)); }
            .bvh-history-header { color:var(--bvh-theme-accent); background:color-mix(in srgb,var(--bvh-theme-accent) 10%,var(--bvh-theme-card)); }
            .bvh-hp-actions button, #bvh-history-search, #bvh-hp-search,
            .bvh-setting-row select, .bvh-setting-number { border-color:var(--bvh-theme-border); }
            #bvh-history-search:focus, #bvh-hp-search:focus, .bvh-setting-row select:focus,
            .bvh-setting-number:focus { border-color:var(--bvh-theme-accent); box-shadow:0 0 0 3px color-mix(in srgb,var(--bvh-theme-accent) 16%,transparent); }
            #bvh-history-search, #bvh-hp-search { border-color:var(--bvh-theme-search-border) !important; }
            #bvh-history-search:focus, #bvh-hp-search:focus { border-color:var(--bvh-theme-accent) !important; }
            .bvh-search-help-btn { border-color:var(--bvh-theme-accent) !important; background:var(--bvh-theme-accent) !important; color:var(--bvh-theme-header-text) !important; }
            .bvh-hp-actions button:focus-visible { outline:2px solid var(--bvh-theme-accent) !important; outline-offset:2px; border-color:var(--bvh-theme-accent) !important; }
            .bvh-record-dialog-btn.is-primary, .bvh-settings-footer [data-save] {
                border-color:var(--bvh-theme-accent) !important; background:var(--bvh-theme-accent) !important; color:var(--bvh-theme-accent-text) !important;
            }
            .bvh-progress-bar, .bvh-storage-meter i, .bvh-liquid-fill {
                background:linear-gradient(90deg,var(--bvh-theme-progress-start),var(--bvh-theme-progress-end)) !important;
            }
            .bvh-liquid-slider:after { background:linear-gradient(145deg,#fff 0%,color-mix(in srgb,var(--bvh-theme-accent) 18%,#fff) 38%,var(--bvh-theme-accent) 100%) !important; box-shadow:0 2px 7px color-mix(in srgb,var(--bvh-theme-accent) 38%,transparent),0 0 0 3px color-mix(in srgb,var(--bvh-theme-accent) 16%,transparent),inset 0 1px 2px rgba(255,255,255,.95) !important; }
            .bvh-liquid-track { border-color:var(--bvh-theme-border) !important; box-shadow:inset 0 2px 5px rgba(0,0,0,.12) !important; }
            .bvh-liquid-fill { box-shadow:0 0 9px color-mix(in srgb,var(--bvh-theme-accent) 32%,transparent) !important; }
            .bvh-liquid-slider:active:after { box-shadow:0 3px 10px color-mix(in srgb,var(--bvh-theme-accent) 42%,transparent),0 0 0 5px color-mix(in srgb,var(--bvh-theme-accent) 20%,transparent),inset 0 1px 2px rgba(255,255,255,.95) !important; }
            .bvh-slider-node:after { background:var(--bvh-theme-slider-dot) !important; }
            .bvh-slider-node:hover:after, .bvh-slider-node.is-active:after { background:var(--bvh-theme-slider-dot) !important; border-color:var(--bvh-theme-border) !important; box-shadow:0 0 0 3px color-mix(in srgb,var(--bvh-theme-slider-dot) 22%,transparent),0 0 9px color-mix(in srgb,var(--bvh-theme-slider-dot) 40%,transparent) !important; }
            .bvh-loading-spinner { border-color:color-mix(in srgb,var(--bvh-theme-accent) 22%,transparent); border-top-color:var(--bvh-theme-accent) !important; border-right-color:var(--bvh-theme-accent) !important; }
            `,
            darkThemeOverrides: `
            /* [族 G · 主题变量] 黑金主题的 token 覆盖。 */
            :root[data-bvh-theme="dark"] #bvh-history-page-panel,
            :root[data-bvh-theme="dark"] #bvh-history-panel,
            :root[data-bvh-theme="dark"] #bvh-menu-panel { background:color-mix(in srgb,var(--bvh-theme-panel) 94%,transparent) !important; }
            :root[data-bvh-theme="dark"] #bvh-history-page-panel, :root[data-bvh-theme="dark"] #bvh-history-panel,
            :root[data-bvh-theme="dark"] #bvh-menu-panel, :root[data-bvh-theme="dark"] .bvh-settings-dialog { border:1px solid var(--bvh-theme-border) !important; box-shadow:0 14px 38px rgba(0,0,0,.42) !important; }
            :root[data-bvh-theme="dark"] #bvh-status-float:not(.bvh-docked) { border-color:var(--bvh-theme-border) !important; border-left:4px solid var(--bvh-theme-accent) !important; box-shadow:0 10px 30px rgba(0,0,0,.38) !important; }
            :root[data-bvh-theme="dark"] .bvh-history-group-item,
            :root[data-bvh-theme="dark"] .bvh-history-group-item:hover { border-color:var(--bvh-theme-border) !important; box-shadow:0 2px 7px rgba(0,0,0,.3) !important; }
            :root[data-bvh-theme="dark"] #bvh-status-float.bvh-docked { background:var(--bvh-theme-accent) !important; border-color:var(--bvh-theme-accent) !important; }
            :root[data-bvh-theme="dark"] #bvh-history-list, :root[data-bvh-theme="dark"] #bvh-hp-list,
            :root[data-bvh-theme="dark"] .bvh-settings-dialog { color:var(--bvh-theme-settings-text); }
            :root[data-bvh-theme="dark"] .bvh-history-item, :root[data-bvh-theme="dark"] .bvh-history-group-item,
            :root[data-bvh-theme="dark"] .bvh-part-row, :root[data-bvh-theme="dark"] #bvh-status-float { color:var(--bvh-theme-record-text); }
            :root[data-bvh-theme="dark"] .bvh-history-item, :root[data-bvh-theme="dark"] .bvh-part-row,
            :root[data-bvh-theme="dark"] .bvh-hp-actions button, :root[data-bvh-theme="dark"] #bvh-history-search,
            :root[data-bvh-theme="dark"] #bvh-hp-search, :root[data-bvh-theme="dark"] .bvh-setting-row select,
            :root[data-bvh-theme="dark"] .bvh-setting-number,
            :root[data-bvh-theme="dark"] #bvh-status-float.bvh-docked:hover,
            :root[data-bvh-theme="dark"] #bvh-status-float.bvh-docked:focus-within { background:var(--bvh-theme-card) !important; color:var(--bvh-theme-record-text) !important; border-color:var(--bvh-theme-border) !important; }
            :root[data-bvh-theme="dark"] .bvh-hp-actions button, :root[data-bvh-theme="dark"] #bvh-hp-search,
            :root[data-bvh-theme="dark"] #bvh-history-search, :root[data-bvh-theme="dark"] .bvh-setting-row select,
            :root[data-bvh-theme="dark"] .bvh-setting-number { color:var(--bvh-theme-settings-text) !important; }
            :root[data-bvh-theme="dark"] .bvh-group-title, :root[data-bvh-theme="dark"] .bvh-part-title { color:var(--bvh-theme-record-text) !important; }
            :root[data-bvh-theme="dark"] .bvh-settings-dialog .bvh-setting-row > span,
            :root[data-bvh-theme="dark"] .bvh-settings-dialog .bvh-setting-group h4 { color:var(--bvh-theme-settings-text); }
            :root[data-bvh-theme="dark"] .bvh-hp-storage, :root[data-bvh-theme="dark"] .bvh-storage-info,
            :root[data-bvh-theme="dark"] .bvh-history-loading { color:var(--bvh-theme-muted) !important; }
            :root[data-bvh-theme="dark"] .bvh-settings-intro, :root[data-bvh-theme="dark"] .bvh-setting-note,
            :root[data-bvh-theme="dark"] .bvh-settings-header, :root[data-bvh-theme="dark"] .bvh-settings-footer { background:var(--bvh-theme-card); color:var(--bvh-theme-settings-text); }
            :root[data-bvh-theme="dark"] .bvh-settings-intro strong, :root[data-bvh-theme="dark"] .bvh-settings-intro p,
            :root[data-bvh-theme="dark"] .bvh-settings-header strong, :root[data-bvh-theme="dark"] .bvh-setting-note { color:var(--bvh-theme-settings-text); }
            :root[data-bvh-theme="dark"] .bvh-group-toggle, :root[data-bvh-theme="dark"] .bvh-part-label,
            :root[data-bvh-theme="dark"] .bvh-small-collection-box, :root[data-bvh-theme="dark"] .bvh-part-details,
            :root[data-bvh-theme="dark"] .bvh-record-context-menu, :root[data-bvh-theme="dark"] .bvh-record-dialog,
            :root[data-bvh-theme="dark"] .bvh-search-help { background:var(--bvh-theme-card) !important; color:var(--bvh-theme-settings-text) !important; border-color:var(--bvh-theme-border) !important; }
            :root[data-bvh-theme="dark"] .bvh-small-collection-name, :root[data-bvh-theme="dark"] .bvh-search-help-section strong,
            :root[data-bvh-theme="dark"] .bvh-search-help-section p, :root[data-bvh-theme="dark"] .bvh-record-context-action,
            :root[data-bvh-theme="dark"] .bvh-record-count-label, :root[data-bvh-theme="dark"] .bvh-record-dialog-desc { color:var(--bvh-theme-settings-text) !important; }
            :root[data-bvh-theme="dark"] .bvh-search-help-head { background:var(--bvh-theme-card) !important; border-color:var(--bvh-theme-border) !important; }
            :root[data-bvh-theme="dark"] #bvh-menu-panel button, :root[data-bvh-theme="dark"] .bvh-record-count-input,
            :root[data-bvh-theme="dark"] .bvh-record-dialog-btn { background:var(--bvh-theme-card) !important; color:var(--bvh-theme-settings-text) !important; border-color:var(--bvh-theme-border) !important; }
            :root[data-bvh-theme="dark"] #bvh-menu-panel #bvh-show-history,
            :root[data-bvh-theme="dark"] .bvh-record-dialog-btn.is-primary { background:var(--bvh-theme-accent) !important; color:var(--bvh-theme-accent-text) !important; border-color:var(--bvh-theme-accent) !important; }
            :root[data-bvh-theme="dark"] .bvh-dev-edit-json { background:rgba(24,24,30,.92) !important; color:#e9e3ec !important; border-color:var(--bvh-theme-border) !important; }
            :root[data-bvh-theme="dark"] .bvh-dev-edit-dialog .bvh-record-dialog-title { color:#ff8fa3 !important; }
            :root[data-bvh-theme="dark"] .bvh-dev-edit-note { color:#ffb3bf !important; }
            .bvh-resize-handle { background:linear-gradient(135deg,transparent 0 42%,color-mix(in srgb,var(--bvh-theme-accent) 55%,transparent) 43% 49%,transparent 50% 61%,color-mix(in srgb,var(--bvh-theme-accent) 72%,transparent) 62% 68%,transparent 69%) !important; }
            :root[data-bvh-theme="dark"] #bvh-hp-drag-bar { color:var(--bvh-theme-header-text) !important; background:linear-gradient(120deg,var(--bvh-theme-header-start),var(--bvh-theme-header-end)) !important; }
            #bvh-hp-close-btn { background:color-mix(in srgb,var(--bvh-theme-header-text) 12%,transparent) !important; color:var(--bvh-theme-header-text) !important; }
            :root[data-bvh-theme="dark"] .bvh-hp-actions { display:flex !important; }
            :root[data-bvh-theme="dark"] .bvh-hp-actions button { min-width:0; min-height:var(--bvh-hp-actions-btn-height,34px); padding:4px 6px; border:1px solid var(--bvh-theme-border) !important; border-radius:10px; background:#242321 !important; color:var(--bvh-theme-settings-text) !important; font-size:12px; line-height:1.3; white-space:normal; overflow-wrap:anywhere; }
            :root[data-bvh-theme="dark"] .bvh-hp-actions button:hover { border-color:var(--bvh-theme-accent) !important; background:color-mix(in srgb,var(--bvh-theme-accent) 18%,#242321) !important; color:var(--bvh-theme-settings-text) !important; transform:translateY(-1px); }
            :root[data-bvh-theme="dark"] #bvh-history-page-panel { border:0 !important; box-shadow:0 18px 48px rgba(0,0,0,.48) !important; }
            :root[data-bvh-theme="dark"] #bvh-hp-list { border:1px solid #343537 !important; background:#1b1c1f !important; scrollbar-color:#77736a #222326; scrollbar-width:thin; }
            :root[data-bvh-theme="dark"] #bvh-hp-list::-webkit-scrollbar { width:10px; }
            :root[data-bvh-theme="dark"] #bvh-hp-list::-webkit-scrollbar-track { border-radius:8px; background:#222326; }
            :root[data-bvh-theme="dark"] #bvh-hp-list::-webkit-scrollbar-thumb { border:2px solid #222326; border-radius:8px; background:#716d63; }
            :root[data-bvh-theme="dark"] #bvh-hp-search { border:1px solid var(--bvh-theme-search-border) !important; background:#202124 !important; }
            :root[data-bvh-theme="dark"] #bvh-hp-search:focus { border-color:var(--bvh-theme-accent) !important; }
            #bvh-history-search, #bvh-hp-search { border-color:var(--bvh-theme-search-border) !important; }
            #bvh-history-search:focus, #bvh-hp-search:focus { border-color:var(--bvh-theme-accent) !important; }
            :root[data-bvh-theme="dark"] .bvh-history-group-item, :root[data-bvh-theme="dark"] .bvh-part-row { border-color:#38393a !important; }
            :root[data-bvh-theme="dark"] .bvh-history-header { background:#292722 !important; color:#e4c368 !important; }
            :root[data-bvh-theme="dark"] #bvh-hp-list::-webkit-scrollbar-thumb:hover { background:#a28c58; }
            :root[data-bvh-theme="dark"] .bvh-resize-handle { background:linear-gradient(135deg,transparent 0 42%,color-mix(in srgb,var(--bvh-theme-accent) 30%,transparent) 43% 49%,transparent 50% 61%,color-mix(in srgb,var(--bvh-theme-accent) 44%,transparent) 62% 68%,transparent 69%) !important; }
            `,
            themeEditorAndPreview: `
            /* [族 G · 主题变量] 预设主题卡、高级取色与配色预览卡。 */
            .bvh-theme-presets { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:9px; margin:4px 0 12px; }
            .bvh-theme-option { display:flex; min-width:0; flex-direction:column; gap:5px; }
            .bvh-theme-presets button[data-theme-preset] { display:flex; align-items:center; gap:9px; min-width:0; padding:9px 11px; border:1px solid var(--bvh-theme-border); border-radius:11px; background:var(--bvh-theme-card); color:var(--bvh-theme-text); cursor:pointer; }
            .bvh-theme-presets button[data-theme-preset].is-active { border-color:var(--bvh-theme-accent); box-shadow:0 0 0 2px color-mix(in srgb,var(--bvh-theme-accent) 18%,transparent); }
            .bvh-theme-reset-row { display:flex; flex-wrap:wrap; gap:7px; margin:0 11px 11px; }
            .bvh-theme-reset-row button { display:none; padding:6px 9px; border:1px solid var(--bvh-theme-border); border-radius:8px; background:var(--bvh-theme-panel); color:var(--bvh-theme-muted); font-size:11px; cursor:pointer; }
            .bvh-theme-reset-row button.is-active { display:inline-flex; }
            .bvh-theme-reset-row button:hover { border-color:var(--bvh-theme-accent); color:var(--bvh-theme-accent); }
            .bvh-theme-presets i { display:block; flex:0 0 25px; width:25px; height:25px; border-radius:8px; box-shadow:inset 0 0 0 1px rgba(0,0,0,.08); }
            .bvh-theme-advanced { margin:8px 0 12px; border:1px solid var(--bvh-theme-border); border-radius:11px; background:color-mix(in srgb,var(--bvh-theme-card) 80%,transparent); color:var(--bvh-theme-text); }
            .bvh-theme-advanced summary { padding:10px 12px; color:var(--bvh-theme-accent); cursor:pointer; font-weight:650; }
            .bvh-theme-color-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(130px,1fr)); gap:8px; padding:0 11px 11px; }
            .bvh-theme-color-section + .bvh-theme-color-section { margin-top:8px; padding-top:8px; border-top:1px solid var(--bvh-theme-border); }
            .bvh-theme-color-section h5 { margin:4px 11px 8px; color:var(--bvh-theme-settings-text); font-size:12px; font-weight:700; }
            .bvh-theme-color-grid label { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:6px 8px; border:1px solid var(--bvh-theme-border); border-radius:9px; color:var(--bvh-theme-text); font-size:12px; }
            .bvh-theme-color-grid input { width:34px; height:28px; padding:2px; border:1px solid var(--bvh-theme-border); border-radius:6px; background:transparent; cursor:pointer; }
            .bvh-theme-preview { overflow:hidden; border:1px solid var(--bvh-theme-border); border-radius:12px; background:var(--bvh-theme-panel); color:var(--bvh-theme-text); box-shadow:0 5px 16px rgba(30,25,35,.08); }
            .bvh-theme-preview-head { display:flex; justify-content:flex-start; align-items:center; gap:10px; padding:9px 12px; background:linear-gradient(110deg,var(--bvh-theme-header-start),var(--bvh-theme-header-end)); color:var(--bvh-theme-header-text); font-weight:700; font-size:12px; }
            .bvh-theme-preview-head span { opacity:.82; font-weight:500; }
            .bvh-theme-preview-body { padding:11px 12px; background:var(--bvh-theme-card); }
            .bvh-theme-preview-body strong { display:block; color:var(--bvh-theme-record-text); }
            .bvh-theme-preview-body small { display:block; color:var(--bvh-theme-muted); }
            .bvh-theme-preview-body small { margin-top:3px; color:var(--bvh-theme-muted); }
            .bvh-theme-preview-help { margin-left:8px; width:22px; height:22px; border:0; border-radius:50%; background:var(--bvh-theme-accent); color:var(--bvh-theme-header-text); font-weight:700; }
            .bvh-theme-preview-track { height:9px; margin:10px 0; overflow:hidden; border-radius:99px; background:var(--bvh-theme-border); }
            .bvh-theme-preview-track i { display:block; width:68%; height:100%; border-radius:inherit; background:linear-gradient(90deg,var(--bvh-theme-progress-start),var(--bvh-theme-progress-end)); }
            .bvh-theme-preview-track b { position:absolute; top:50%; left:45%; width:9px; height:9px; transform:translate(-50%,-50%); border:1px solid var(--bvh-theme-card); border-radius:50%; background:var(--bvh-theme-slider-dot); box-shadow:0 0 0 2px color-mix(in srgb,var(--bvh-theme-slider-dot) 22%,transparent); }
            .bvh-theme-preview-track { position:relative; }
            .bvh-theme-preview-body button { padding:5px 10px; border:0; border-radius:8px; background:var(--bvh-theme-accent); color:var(--bvh-theme-accent-text); }
            .bvh-theme-contrast { margin:8px 0 0; color:#b35b28; font-size:11px; }
            .bvh-theme-contrast button { margin:5px 0 0; padding:6px 9px; border:1px solid var(--bvh-theme-border); border-radius:8px; background:var(--bvh-theme-card); color:var(--bvh-theme-text); cursor:pointer; }
            `
        };
        GM_addStyle(Object.values(styleFragments).join(''));
    }

    // 播放页浮窗内容：existingFloat 分支和新建分支共用同一份 HTML 生成
    // 【模块 M27 · 界面层：构建播放页悬浮窗内容】
    // 根据传入的历史信息生成悬浮窗的展示结构，包括记录状态和可供用户操作的内容。
    // 这里负责生成界面，不单独决定记录是否存在；记录判断应由统一的解析/读取逻辑提供。
    function buildPlaybackFloatHtml(history) {
        const snapshots = Array.isArray(history.snapshots) ? history.snapshots : [];
        const latest = snapshots.reduce((best, snap) => !best || Number(snap.ts || 0) > Number(best.ts || 0) ? snap : best, null);
        const lastWatchDate = latest?.watchTimeStr || '无记录';
        const mediaType = String(history.mediaType || '').trim();
        const collectionTitle = String(history.collectionTitle || '').trim();
        const partTitle = String(history.partTitle || history.title || '').trim();
        const partNumber = Number(history.partNumber || history.p) || 0;
        const contextTitle = collectionTitle && collectionTitle !== partTitle ? collectionTitle : '';
        const detailTitle = partTitle || (partNumber ? `第${partNumber}集` : '当前分集');
        return `
            ${mediaType ? `<div class="bvh-float-muted" style="font-size:11px;">${escapeHtml(mediaType)}</div>` : ''}
            ${contextTitle ? `<div class="bvh-float-muted" style="font-size:12px;">${escapeHtml(contextTitle)}</div>` : ''}
            <div class="bvh-float-record" style="font-size:12px;">${escapeHtml(detailTitle)}</div>
            <div class="bvh-float-accent" style="font-weight:bold;">上次进度: ${escapeHtml(history.lastProgress || '0%')}</div>
            <div class="bvh-float-accent-2" style="font-size:12px;">观看次数: ${Number(history.watchCount) || 0}</div>
            <div class="bvh-float-muted" style="font-size:12px;">UP：${escapeHtml(history.authorName || '作者未知')}</div>
            <div class="bvh-float-muted" style="font-size:12px;">上次观看：${escapeHtml(lastWatchDate)}</div>
        `;
    }

    // 根据当前真实播放地址解析悬浮窗记录。番剧必须以 ep 为单集身份，不能把 ss 的第 1 个 part 当成当前集。
    // 【模块 M28 · 界面层：解析当前播放视频对应的本地历史】
    // 根据当前 URL 解析结果，从统一存储中找到普通视频、合集分集或番剧分集的正确记录。
    // 重点是让悬浮窗读取身份与写入身份保持一致，避免因 ep/ss、BV 分 P 或合集键格式不同而误报无记录。
    function resolvePlaybackHistory(parsed) {
        if (!parsed) return null;
        const p = Math.max(1, Number(parsed.p) || 1);
        const asPlaybackRecord = (part, container = null) => {
            if (!part) return null;
            return {
                ...part,
                key: part.bv || part.key || '',
                title: part.title || part.partTitle || (Number(part.p) > 0 ? `第${Number(part.p)}集` : container?.title || ''),
                partTitle: part.title || part.partTitle || (Number(part.p) > 0 ? `第${Number(part.p)}集` : ''),
                partNumber: Number(part.p || part.partNumber || 0) || 0,
                collectionTitle: part.collectionTitle || container?.title || '',
                collectionKey: part.collectionKey || container?.collectionKey || '',
                authorName: part.authorName || container?.authorName || '',
                mediaType: part.mediaType || container?.mediaType || '视频'
            };
        };

        // ss 地址本身只代表整季，无法确定正在看的哪一集。
        // 只有选集面板明确标出当前集时，才从该集 ep 地址读取记录；并排除“预告”等其他面板。
        if (parsed.type === 'bangumi' && RecordKey.isSeasonKey(parsed.key)) {
            const panels = Array.from(document.querySelectorAll('.SectionPanel_panel__rImmk'));
            for (const panel of panels) {
                const heading = String(panel.querySelector('.SectionHeader_titleWrap__n0F38 h3')?.textContent || '').trim();
                if (/预告|预览|预热视频|PV/i.test(heading)) continue;
                const active = panel.querySelector(
                    '.EpisodeVirtualList_activeNumber__Sm49O, .EpisodeVirtualList_numberItem__GLWgO[aria-current="page"], .EpisodeVirtualList_listItem__QZXPZ[aria-current="page"], .EpisodeVirtualList_numberItem__GLWgO.active, .EpisodeVirtualList_listItem__QZXPZ.active'
                );
                const activeLink = active?.matches?.('a[href*="/bangumi/play/ep"]')
                    ? active
                    : active?.closest?.('a[href*="/bangumi/play/ep"]') || active?.querySelector?.('a[href*="/bangumi/play/ep"]');
                const epMatch = String(activeLink?.getAttribute('href') || '').match(/\/bangumi\/play\/(ep\d+)/i);
                if (epMatch) {
                    const epKey = epMatch[1].toLowerCase();
                    return resolvePlaybackHistory({ ...parsed, key: epKey, bvid: epKey, isEpisode: true, isSeason: false });
                }
            }
            // 没有明确的当前集时不显示 ss 的浮窗，避免误把第一集记录显示成当前记录。
            return null;
        }

        const direct = RecordNormalizer.normalize(GM_getValue(parsed.key, null));
        if (parsed.type === 'bangumi' && RecordKey.isEpisodeKey(parsed.key)) {
            const wantedEp = String(parsed.key).trim().toLowerCase();

            // 悬浮窗必须实时读取当前 ep 的精确身份；不能在渲染阶段调用会按 p 回填并改写存储的 readSyncRecord。
            let exactStored = null;
            try { exactStored = RecordStore.readEpisodeExact(wantedEp); } catch (_) {}
            if (exactStored?.flat) {
                return asPlaybackRecord({
                    ...exactStored.flat,
                    key: wantedEp,
                    title: exactStored.flat.title || exactStored.part?.title || '',
                    collectionTitle: exactStored.container?.title || exactStored.container?.collectionTitle || '',
                    collectionKey: exactStored.container?.collectionKey || exactStored.flat.collectionKey || exactStored.seasonKey || ''
                }, exactStored.container || null);
            }

            // 兼容仅保存在 ep 顶层键中的旧扁平记录，不把 ss 或 p 序号猜成当前 ep。
            if (direct && direct.type !== 'collection' && (
                Number(direct.watchCount) > 0 || Number(direct.lastTs) > 0 ||
                (Array.isArray(direct.snapshots) && direct.snapshots.length > 0) ||
                direct.officialHistorySeen === true || direct.hasReachedWatchThreshold === true
            )) {
                return asPlaybackRecord({ ...direct, key: wantedEp });
            }
            return null;
        }
        if (direct && direct.type === 'collection') {
            const exact = direct.parts.find(part => Number(part.p) === p);
            if (exact) return asPlaybackRecord(exact, direct);
        } else if (direct) {
            return direct;
        }

        if (parsed.type === 'video' && parsed.bvid) {
            const base = RecordNormalizer.normalize(GM_getValue(parsed.bvid, null));
            if (base && base.type === 'collection') {
                const exact = base.parts.find(part => Number(part.p) === p && (!part.bv || String(part.bv).split('?')[0].toUpperCase() === parsed.bvid.toUpperCase()));
                if (exact) return asPlaybackRecord(exact, base);
            }

            // 跨BV合集的存储键可能是标题或合集标识，不能用 BV 正则反推出容器键。
            // 逐个检查容器的真实分集元数据，先匹配 BV+p，再在该 BV 只有一项时降级匹配 BV。
            for (const key of GM_listValues()) {
                if (!RecordKey.isRecordKey(key) || key === parsed.bvid) continue;
                const rec = RecordNormalizer.normalize(GM_getValue(key, null));
                if (!rec || rec.type !== 'collection') continue;
                const matching = rec.parts.filter(part => String(part.bv || '').trim().split('?')[0].toUpperCase() === String(parsed.bvid).toUpperCase());
                const exact = matching.find(part => Number(part.p) === p);
                if (exact) return asPlaybackRecord(exact, rec);
                if (matching.length === 1) return asPlaybackRecord(matching[0], rec);
            }
        }
        return null;
    }

    // 根据视口和锚点位置自动安排播放页历史面板；空间不足时压缩面板高度，由列表内部滚动。
    function autoPositionPlaybackPanel(panel, anchor) {
        if (!panel?.isConnected || panel.style.display === 'none' || !panel.style.display) return;
        // 用户拖动或调整过尺寸后保留用户位置，避免列表 MutationObserver/浮窗 ResizeObserver 再把面板推回左侧。
        if (panel.dataset.bvhUserPositioned === 'true') return;
        const margin = 8;
        const gap = 12;
        const viewportW = Math.max(1, window.innerWidth);
        const viewportH = Math.max(1, window.innerHeight);
        const maxWidth = Math.max(220, Math.min(480, viewportW - margin * 2));
        const desiredHeight = Math.max(160, Math.min(460, viewportH - margin * 2));
        const anchorRect = anchor?.getBoundingClientRect();
        const candidates = [];
        const blockers = [...document.querySelectorAll('[role="dialog"], .bpx-player-dialog, .bpx-player-popup, .bpx-player-toast-wrap')]
            .filter(el => el !== panel && !panel.contains(el) && !el.contains(panel))
            .map(el => {
                const style = getComputedStyle(el);
                const rect = el.getBoundingClientRect();
                return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0
                    && rect.width > 0 && rect.height > 0 ? rect : null;
            }).filter(Boolean);

        // 左右位置可使用完整视口高度；上下位置受锚点与视口边缘之间的实际空间限制。
        if (anchorRect) {
            const rightSpace = viewportW - margin - (anchorRect.right + gap);
            const leftSpace = anchorRect.left - gap - margin;
            const aboveSpace = anchorRect.top - gap - margin;
            const belowSpace = viewportH - margin - (anchorRect.bottom + gap);
            if (rightSpace >= 220) candidates.push({ side: 'right', left: anchorRect.right + gap, top: margin, width: Math.min(maxWidth, rightSpace), maxHeight: viewportH - margin * 2, availableArea: rightSpace * (viewportH - margin * 2) });
            if (leftSpace >= 220) candidates.push({ side: 'left', left: anchorRect.left - gap - Math.min(maxWidth, leftSpace), top: margin, width: Math.min(maxWidth, leftSpace), maxHeight: viewportH - margin * 2, availableArea: leftSpace * (viewportH - margin * 2) });
            if (aboveSpace >= 160) candidates.push({ side: 'above', left: anchorRect.left, top: margin, width: maxWidth, maxHeight: aboveSpace, availableArea: maxWidth * aboveSpace });
            if (belowSpace >= 160) candidates.push({ side: 'below', left: anchorRect.left, top: anchorRect.bottom + gap, width: maxWidth, maxHeight: belowSpace, availableArea: maxWidth * belowSpace });
        }

        // 锚点周围没有足够空间时，回退到视口四角，避免面板被固定在狭小缝隙里。
        candidates.push(
            { side: 'top-left', left: margin, top: margin, width: maxWidth, maxHeight: viewportH - margin * 2, availableArea: maxWidth * (viewportH - margin * 2) },
            { side: 'top-right', left: viewportW - maxWidth - margin, top: margin, width: maxWidth, maxHeight: viewportH - margin * 2, availableArea: maxWidth * (viewportH - margin * 2) },
            { side: 'bottom-left', left: margin, top: viewportH - desiredHeight - margin, width: maxWidth, maxHeight: viewportH - margin * 2, availableArea: maxWidth * (viewportH - margin * 2) },
            { side: 'bottom-right', left: viewportW - maxWidth - margin, top: viewportH - desiredHeight - margin, width: maxWidth, maxHeight: viewportH - margin * 2, availableArea: maxWidth * (viewportH - margin * 2) }
        );

        const scoreCandidate = candidate => {
            const width = Math.max(220, Math.min(maxWidth, candidate.width));
            const availableHeight = Math.max(120, Math.min(viewportH - margin * 2, candidate.maxHeight));
            const height = Math.min(desiredHeight, availableHeight);
            const left = Math.max(margin, Math.min(viewportW - width - margin, candidate.left));
            const top = Math.max(margin, Math.min(viewportH - height - margin, candidate.top));
            const overlap = anchorRect
                ? Math.max(0, Math.min(left + width, anchorRect.right) - Math.max(left, anchorRect.left))
                    * Math.max(0, Math.min(top + height, anchorRect.bottom) - Math.max(top, anchorRect.top))
                : 0;
            const blockerOverlap = blockers.reduce((area, rect) => area
                + Math.max(0, Math.min(left + width, rect.right) - Math.max(left, rect.left))
                * Math.max(0, Math.min(top + height, rect.bottom) - Math.max(top, rect.top)), 0);
            const fitsDesiredHeight = availableHeight >= desiredHeight;
            const fitsDesiredWidth = width >= maxWidth - 1;
            const clipped = Math.max(0, desiredHeight - height);
            const score = (fitsDesiredHeight ? 1000000 : 0)
                + (fitsDesiredWidth ? 100000 : width * 100)
                + height * width
                - overlap * 20
                - blockerOverlap * 40
                - clipped * 1000;
            return { ...candidate, left, top, width, height, maxHeight: availableHeight, overlap, blockerOverlap, score };
        };
        const best = candidates.map(scoreCandidate).sort((a, b) => b.score - a.score)[0];
        if (!best) return;

        // 列表承担滚动，外层面板按候选位置的可用高度收缩；下次内容/视口变化时再重新计算。
        panel.style.width = `${best.width}px`;
        panel.style.height = `${best.height}px`;
        panel.style.maxHeight = `${best.maxHeight}px`;
        panel.style.left = `${best.left}px`;
        panel.style.top = `${best.top}px`;
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';
        panel.style.transition = 'left .32s cubic-bezier(.22,1,.36,1), top .32s cubic-bezier(.22,1,.36,1), width .25s ease, height .25s ease, max-height .25s ease';
    }

    // ── 播放页 UI：左下角悬浮窗（单击续播 / 右键菜单 / 历史面板） ──
    // 【模块 M29 · 界面层：播放页面悬浮窗 UI】
    // 负责在播放页面初始化、更新和显示历史悬浮窗，并把当前视频的历史查询结果交给内容构建函数。
    // UI 的显示状态与数据是否存在必须分开判断，不能用某次 DOM 文本状态替代存储查询结果。
    const PlaybackUI = {
        // 创建或更新播放页浮窗和相关菜单、历史面板，并绑定操作事件。
        render() {
            if (!window.location.href.includes('/video/') && !window.location.href.includes('/bangumi/play/')) return;
            const parsed = RecordKey.parse(window.location.href);
            if (!parsed) return;
            const key = parsed.key;

            // 历史读取与 UI 创建解耦：旧数据读取异常时也必须先保留悬浮窗入口，不能让 render 整体中断。
            let history = null;
            try {
                history = resolvePlaybackHistory(parsed);
            } catch (error) {
                console.warn(`${TAG} [播放悬浮窗] 读取历史失败，先显示悬浮窗入口：${key}`, error);
            }

            const existingFloat = document.getElementById('bvh-status-float');
            if (existingFloat) {
                existingFloat.dataset.recordKey = key;
                existingFloat.dataset.hasRecord = history ? 'true' : 'false';
                existingFloat.innerHTML = history
                    ? buildPlaybackFloatHtml(history)
                    : `
                        <div class="bvh-float-accent" style="font-weight:bold;">当前视频暂无本地记录</div>
                        <div class="bvh-float-muted" style="font-size:12px;">${escapeHtml(key)}</div>
                    `;
                requestAnimationFrame(() => autoPositionPlaybackPanel(
                    document.getElementById('bvh-history-panel'), existingFloat
                ));
                return;
            }

            const menuPanel = document.createElement('div');
            menuPanel.id = 'bvh-menu-panel';
            const usedByte = ByteTool.calcStorageSize();
            const usedStr = ByteTool.format(usedByte);
            const freeStr = ByteTool.format(CONFIG.STORAGE_MAX_BYTE - usedByte);
            const recordCount = ByteTool._cache.recordCount;
            const warnHtml = usedByte > CONFIG.STORAGE_WARN_THRESHOLD ? `<div class="bvh-warn-text">⚠️ 存储快满</div>` : '';
            menuPanel.innerHTML = `
                <div class="bvh-playback-menu-head" title="按住这里可拖动面板"><strong>当前视频</strong><span class="bvh-menu-drag-hint">⠿ 拖动</span></div>
                <div class="bvh-playback-storage">
                    <div class="bvh-storage-info">存储：已用 ${escapeHtml(usedStr)} / 剩余 ${escapeHtml(freeStr)} / 总条数 ${escapeHtml(recordCount)}</div>
                    <div class="bvh-storage-meter"><i style="width:${Math.min(100, usedByte / Math.max(1, CONFIG.STORAGE_MAX_BYTE) * 100)}%"></i></div>
                    ${warnHtml}
                </div>
                <div class="bvh-playback-actions">
                    <button id="bvh-show-history">查看本地历史</button>
                    <button id="bvh-del-current">删除本条记录</button>
                </div>
            `;
            document.body.appendChild(menuPanel);
            // 播放页精简菜单只允许从标题栏拖动，避免点击按钮时误触拖拽。
            makeDraggable(menuPanel, menuPanel.querySelector('.bvh-playback-menu-head'), {
                preventDefault: true,
                easing: 0.24,
                animateOnEnd: true,
                suppressClickAfterDrag: true
            });

            const historyPanel = document.createElement('div');
            historyPanel.id = 'bvh-history-panel';
            historyPanel.innerHTML = `
                <div class="bvh-playback-history-dragbar"><strong>本地观看历史</strong></div>
                <button id="bvh-history-close" type="button" title="关闭历史记录" aria-label="关闭历史记录">×</button>
                <div class="bvh-search-row">
                    <input id="bvh-history-search" placeholder="搜索标题、作者、BV号或条件…" aria-label="搜索本地观看历史">
                    <button class="bvh-search-help-btn" type="button" aria-label="查看搜索规则" aria-expanded="false">!</button>
                        <div class="bvh-search-help" hidden><div class="bvh-search-help-head"><span>搜索规则</span><button type="button" aria-label="关闭搜索说明">×</button></div><section class="bvh-search-help-section"><strong>关键词</strong><p>标题、作者、BV号、标签、分集等字段都可搜索。空格分隔的普通关键词必须全部命中。</p></section><section class="bvh-search-help-section"><strong>次数与进度</strong><p>次数示例：次数&gt;=3、总观看&gt;=10、观看&lt;5、count:!=2。进度示例：进度&gt;50、progress:&lt;=80。比较符支持 &gt;、&lt;、&gt;=、&lt;=、=、!=。</p></section><section class="bvh-search-help-section"><strong>时间与快照</strong><p>时间可写 2024、2024-05、2024-05-01、05-01，也可写 时间:2024-05 或 time:2024-05。多个日期条件按“任一命中”处理。快照可写 快照:45%、snap:2024-05 或 快照:已看完；快照条件需全部命中。无法识别的写法会按普通关键词处理。</p></section></div>
                </div>
                <ul id="bvh-history-list"></ul>
            `;
            document.body.appendChild(historyPanel);
            const playbackSearchHelp = historyPanel.querySelector('.bvh-search-help');
            document.body.appendChild(playbackSearchHelp);
            setupPersistentResize(historyPanel, 'BVH_PANEL_SIZE_PLAYBACK_V1', { minWidth: 300, minHeight: 220, maxWidth: 760, maxHeight: 900 });
            historyPanel.addEventListener('bvh-resize-start', () => {
                historyPanel.dataset.bvhUserPositioned = 'true';
            });
            historyPanel.addEventListener('bvh-resize-end', () => {
                historyPanel.dataset.bvhUserPositioned = 'true';
                requestAnimationFrame(() => {
                    if (historyPanel.dataset.bvhRefreshPending === 'true') {
                        delete historyPanel.dataset.bvhRefreshPending;
                        const list = historyPanel.querySelector('#bvh-history-list');
                        const search = historyPanel.querySelector('#bvh-history-search');
                        if (list) HistoryListRenderer.renderInto(list, search?.value || '', 'playback', { preserveScrollTop: list.scrollTop });
                    }
                });
            });

            // 搜索规则放在输入框旁边，点“!”展开说明；点击面板其他位置时不额外干扰搜索。
            const playbackSearch = historyPanel.querySelector('#bvh-history-search');
            const renderPlaybackSearch = debounce(() => {
                HistoryListRenderer.renderInto(document.getElementById('bvh-history-list'), playbackSearch.value, 'playback');
                requestAnimationFrame(() => autoPositionPlaybackPanel(historyPanel, document.getElementById('bvh-status-float')));
            }, 120);
            playbackSearch.addEventListener('input', renderPlaybackSearch);
            historyPanel.querySelector('.bvh-search-help-btn').addEventListener('click', e => {
                const button = e.currentTarget;
                const help = playbackSearchHelp;
                help.hidden = !help.hidden;
                if (!help.hidden) positionSearchHelp(help, button);
                button.setAttribute('aria-expanded', String(!help.hidden));
            });
            playbackSearchHelp.querySelector('button').addEventListener('click', () => {
                playbackSearchHelp.hidden = true;
                historyPanel.querySelector('.bvh-search-help-btn').setAttribute('aria-expanded', 'false');
            });

            historyPanel.querySelector('#bvh-history-close').addEventListener('click', e => {
                e.preventDefault();
                e.stopPropagation();
                historyPanel.style.display = 'none';
                const floatBox = document.getElementById('bvh-status-float');
                if (floatBox) {
                    const menu = document.getElementById('bvh-menu-panel');
                    const menuOpen = !!(menu && menu.style.display && menu.style.display !== 'none');
                    floatBox.dataset.bvhPanelOpen = menuOpen ? 'true' : 'false';
                    if (menuOpen) floatBox._bvhCancelDock?.();
                    else floatBox._bvhResumeDock?.(900);
                }
            });

            // 播放页搜索窗口复用历史页的 makeDraggable：标题栏直接跟手，松手不补间。
            // 仍只允许拖动窗口顶部 38px 的空白区域，搜索框、按钮和结果列表不触发拖拽。
            let playbackPanelDragging = false;
            let playbackPanelLayoutTimer = null;
            let playbackPanelJustDragged = false;
            let playbackPanelClickGuardTimer = null;
            const schedulePlaybackPanelLayout = () => {
                if (playbackPanelDragging) return;
                clearTimeout(playbackPanelLayoutTimer);
                playbackPanelLayoutTimer = setTimeout(() => {
                    if (!playbackPanelDragging) autoPositionPlaybackPanel(historyPanel, document.getElementById('bvh-status-float'));
                }, 80);
            };
            makeDraggable(historyPanel, historyPanel.querySelector('.bvh-playback-history-dragbar'), {
                preventDefault: true,
                easing: 1,
                animateOnEnd: false,
                transformDuringDrag: true,
                canStart: (e, el) => el.dataset.bvhResizeActive !== 'true',
                onStart: () => { playbackPanelDragging = true; },
                onEnd: didMove => {
                    playbackPanelDragging = false;
                    if (didMove) {
                        historyPanel.dataset.bvhUserPositioned = 'true';
                        playbackPanelJustDragged = true;
                        clearTimeout(playbackPanelClickGuardTimer);
                        playbackPanelClickGuardTimer = setTimeout(() => { playbackPanelJustDragged = false; }, 350);
                    }
                    historyPanel.style.transition = '';
                    schedulePlaybackPanelLayout();
                }
            });
            window.addEventListener('resize', schedulePlaybackPanelLayout);
            const playbackListObserver = new MutationObserver(schedulePlaybackPanelLayout);
            playbackListObserver.observe(historyPanel.querySelector('#bvh-history-list'), { childList: true, subtree: true });
            document.addEventListener('click', e => {
                if (historyPanel.contains(e.target) || playbackSearchHelp.contains(e.target) || document.getElementById('bvh-menu-panel')?.contains(e.target)) return;
                schedulePlaybackPanelLayout();
            }, true);
            document.addEventListener('keydown', schedulePlaybackPanelLayout, true);

            document.addEventListener('click', function globalClosePanels(e) {
                if (playbackPanelJustDragged) {
                    playbackPanelJustDragged = false;
                    clearTimeout(playbackPanelClickGuardTimer);
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    return;
                }
                if (e.button === 2) return;
                const menu = document.getElementById('bvh-menu-panel');
                const hist = document.getElementById('bvh-history-panel');
                const floatBox = document.getElementById('bvh-status-float');
                if (!floatBox || !menu || !hist) return;
                if (floatBox.contains(e.target) || menu.contains(e.target) || hist.contains(e.target) || playbackSearchHelp.contains(e.target)) return;
                menu.style.display = 'none';
                hist.style.display = 'none';
                floatBox.dataset.bvhPanelOpen = 'false';
                floatBox._bvhResumeDock?.(900);
            });

            {
                // 悬浮窗始终创建；无记录时显示明确提示，避免首次打开 ep 页面时因为 history=null 而完全没有入口。
                const floatBox = document.createElement('div');
                floatBox.id = 'bvh-status-float';
                floatBox.dataset.hasRecord = history ? 'true' : 'false';
                floatBox.innerHTML = history
                    ? buildPlaybackFloatHtml(history)
                    : `<div class="bvh-float-accent" style="font-weight:bold;">当前视频暂无本地记录</div><div class="bvh-float-muted" style="font-size:12px;">${escapeHtml(key)}</div>`;

                let isClick = false;
                let downX = 0, downY = 0;
                // 位移超过该阈值才算拖拽；轻微抖动不取消单击，避免点一下被误判成拖动而不续播。
                const DRAG_THRESHOLD = 4;
                floatBox.addEventListener('mousedown', e => {
                    if (e.button !== 0) return;
                    isClick = true;
                    downX = e.clientX;
                    downY = e.clientY;
                });
                floatBox.addEventListener('mousemove', e => {
                    if (!isClick) return;
                    if (Math.hypot(e.clientX - downX, e.clientY - downY) > DRAG_THRESHOLD) isClick = false;
                });
                floatBox.dataset.recordKey = key;
                floatBox.addEventListener('mouseup', e => {
                    if (e.button !== 0 || !isClick) return;
                    // 优先复用本次渲染已读到的记录。
                    let currentHistory = history;
                    if (!currentHistory) {
                        const current = RecordKey.parse(window.location.href);
                        currentHistory = current ? resolvePlaybackHistory(current) : null;
                    }
                    const video = document.querySelector('video');
                    const snaps = Array.isArray(currentHistory?.snapshots) ? currentHistory.snapshots : [];
                    const lastSnap = snaps.reduce((best, snap) => !best || Number(snap.ts || 0) > Number(best.ts || 0) ? snap : best, null);
                    if (video && lastSnap && lastSnap.pos != null && Number.isFinite(Number(lastSnap.pos))) {
                        video.currentTime = Number(lastSnap.pos);
                        video.play();
                    }
                });

                floatBox.oncontextmenu = e => {
                    e.preventDefault();
                    const panel = document.getElementById('bvh-menu-panel');
                    const hp = document.getElementById('bvh-history-panel');
                    const ub = ByteTool.calcStorageSize();
                    const us = ByteTool.format(ub);
                    const fs = ByteTool.format(CONFIG.STORAGE_MAX_BYTE - ub);
                    const recordCount = ByteTool._cache.recordCount;
                    const warn = ub > CONFIG.STORAGE_WARN_THRESHOLD ? `<div class="bvh-warn-text">⚠️ 存储快满</div>` : '';
                    panel.querySelector('.bvh-storage-info').innerText = `存储：已用 ${us} / 剩余 ${fs} / 总条数 ${recordCount}`;
                    const meterFill = panel.querySelector('.bvh-storage-meter > i');
                    if (meterFill) meterFill.style.width = `${Math.min(100, ub / Math.max(1, CONFIG.STORAGE_MAX_BYTE) * 100)}%`;
                    panel.querySelector('.bvh-warn-text')?.remove();
                    if (warn) panel.querySelector('.bvh-playback-storage')?.insertAdjacentHTML('beforeend', warn);
                    hp.style.display = 'none';
                    panel.style.display = panel.style.display === 'block' ? 'none' : 'block';
                    syncPlaybackDockLock();
                };

                document.body.appendChild(floatBox);
                if (typeof ResizeObserver === 'function') {
                    const playbackFloatResizeObserver = new ResizeObserver(() => {
                        requestAnimationFrame(() => autoPositionPlaybackPanel(
                            document.getElementById('bvh-history-panel'), floatBox
                        ));
                    });
                    playbackFloatResizeObserver.observe(floatBox);
                }
                makeDockableFloat(floatBox);
                floatBox.classList.remove('bvh-docked', 'bvh-docked-right');
                // 播放页入口也必须锁定停靠计时；此前只有历史页入口接入了这个状态，
                // 导致播放页的 mouseleave 定时器仍会在面板打开后改写入口位置。
                const syncPlaybackDockLock = () => {
                    const hp = document.getElementById('bvh-history-panel');
                    const menu = document.getElementById('bvh-menu-panel');
                    const opened = !!((hp && hp.style.display && hp.style.display !== 'none')
                        || (menu && menu.style.display && menu.style.display !== 'none'));
                    floatBox.dataset.bvhPanelOpen = opened ? 'true' : 'false';
                    if (opened) floatBox._bvhCancelDock?.();
                    else floatBox._bvhResumeDock?.(900);
                };

                document.getElementById('bvh-show-history').onclick = () => {
                    const hp = document.getElementById('bvh-history-panel');
                    const menu = document.getElementById('bvh-menu-panel');
                    menu.style.display = 'none';
                    hp.style.display = hp.style.display !== 'none' && hp.style.display ? 'none' : 'flex';
                    syncPlaybackDockLock();
                    if (hp.style.display !== 'none') {
                        autoPositionPlaybackPanel(hp, document.getElementById('bvh-status-float'));
                        requestAnimationFrame(() => autoPositionPlaybackPanel(hp, document.getElementById('bvh-status-float')));
                    }
                    HistoryListRenderer.renderInto(document.getElementById('bvh-history-list'), document.getElementById('bvh-history-search')?.value || '', 'playback');
                    if (hp.style.display !== 'none') requestAnimationFrame(() => autoPositionPlaybackPanel(hp, document.getElementById('bvh-status-float')));
                };
                document.getElementById('bvh-del-current').onclick = StorageApi.deleteCurrentRecord;
            }
        }
    };

    // ── 官方历史页 UI：左下角入口 + 可拖拽大面板（同步/导出/导入/清理/重置按钮） ──
    // 【模块 M30 · 界面层：历史记录页面 UI】
    // 初始化历史记录页面的脚本面板，连接列表渲染、搜索、记录管理和最近快照展示。
    // 具体记录筛选与分组复用 HistoryListRenderer，存储变化时通过统一刷新机制更新视图。
    const HistoryPageUI = {
        // 创建官方历史页入口和面板，绑定搜索、拖动、同步及数据管理操作。
        init() {
            if (document.getElementById('bvh-history-page-entry')) return;

            const entry = document.createElement('div');
            entry.id = 'bvh-history-page-entry';
            entry.innerHTML = `
                <div id="bvh-status-float" style="cursor:pointer;">
                    <div class="bvh-page-entry-content">
                        <span class="bvh-page-entry-icon" aria-hidden="true">📂</span>
                        <span class="bvh-page-entry-copy"><strong class="bvh-page-entry-title">本地记录</strong><small class="bvh-page-entry-subtitle">点击打开历史面板</small></span>
                    </div>
                </div>
            `;
            document.body.appendChild(entry);

            const panel = document.createElement('div');
            panel.id = 'bvh-history-page-panel';
            panel.innerHTML = `
                <div id="bvh-hp-drag-bar">
                    <span>本地观看记录</span>
                    <button id="bvh-hp-close-btn" title="关闭">✕</button>
                </div>
                <div id="bvh-hp-inner">
                    <div id="bvh-hp-storage" class="bvh-storage-info">存储：计算中...</div>
                    <div class="bvh-search-row">
                        <input id="bvh-hp-search" placeholder="搜索标题、作者、BV号或条件…" aria-label="搜索本地观看历史">
                        <button class="bvh-search-help-btn" type="button" aria-label="查看搜索规则" aria-expanded="false">!</button>
                        <div class="bvh-search-help" hidden><div class="bvh-search-help-head"><span>搜索规则</span><button type="button" aria-label="关闭搜索说明">×</button></div><section class="bvh-search-help-section"><strong>关键词</strong><p>标题、作者、BV号、标签、分集等字段都可搜索。空格分隔的普通关键词必须全部命中。</p></section><section class="bvh-search-help-section"><strong>次数与进度</strong><p>次数示例：次数&gt;=3、总观看&gt;=10、观看&lt;5、count:!=2。进度示例：进度&gt;50、progress:&lt;=80。比较符支持 &gt;、&lt;、&gt;=、&lt;=、=、!=。</p></section><section class="bvh-search-help-section"><strong>时间与快照</strong><p>时间可写 2024、2024-05、2024-05-01、05-01，也可写 时间:2024-05 或 time:2024-05。多个日期条件按“任一命中”处理。快照可写 快照:45%、snap:2024-05 或 快照:已看完；快照条件需全部命中。无法识别的写法会按普通关键词处理。</p></section></div>
                    </div>
                    <div class="bvh-hp-actions">
                        <button id="hp-sync">同步官方历史</button>
                        <button id="hp-settings" title="调整观看去重和记录管理参数">设置</button>
                        <button id="hp-export">导出JSON</button>
                        <button id="hp-export-csv">导出CSV</button>
                        <button id="hp-import">导入JSON</button>
                    </div>
                    <ul id="bvh-hp-list"></ul>
                </div>
            `;
            document.body.appendChild(panel);
            const historyPageSearchHelp = panel.querySelector('.bvh-search-help');
            document.body.appendChild(historyPageSearchHelp);
            setupPersistentResize(panel, 'BVH_PANEL_SIZE_HISTORY_PAGE_V1', { minWidth: 320, minHeight: 240, maxWidth: 900, maxHeight: 1000 });
            panel.addEventListener('bvh-resize-end', () => {
                requestAnimationFrame(() => {
                    if (panel.dataset.bvhRefreshPending === 'true') {
                        delete panel.dataset.bvhRefreshPending;
                        const list = panel.querySelector('#bvh-hp-list');
                        const search = panel.querySelector('#bvh-hp-search');
                        if (list) HistoryListRenderer.renderInto(list, search?.value || '', 'history-page', { preserveScrollTop: list.scrollTop });
                    }
                });
            });

            // 官方历史页和播放页共用同一套搜索语法；帮助内容仅在用户主动点击时展开。
            panel.querySelector('.bvh-search-help-btn').addEventListener('click', e => {
                const button = e.currentTarget;
                const help = historyPageSearchHelp;
                help.hidden = !help.hidden;
                if (!help.hidden) positionSearchHelp(help, button);
                button.setAttribute('aria-expanded', String(!help.hidden));
            });
            historyPageSearchHelp.querySelector('button').addEventListener('click', () => {
                historyPageSearchHelp.hidden = true;
                panel.querySelector('.bvh-search-help-btn').setAttribute('aria-expanded', 'false');
            });

            const pageFloat = entry.querySelector('#bvh-status-float');
            makeDockableFloat(pageFloat);
            const setHistoryPanelOpen = open => {
                pageFloat.dataset.bvhPanelOpen = open ? 'true' : 'false';
                if (open) {
                    // 打开面板时保留入口原有停靠状态和坐标，不移除 bvh-docked，也不重设 left/top/bottom。
                    pageFloat._bvhCancelDock?.();
                } else {
                    // 面板关闭后再恢复自动停靠计时；位置只在正常停靠时校验一次。
                    pageFloat._bvhResumeDock?.(900);
                }
            };
            pageFloat.onclick = () => {
                const isOpen = !panel.classList.contains('bvh-hp-show');
                panel.classList.toggle('bvh-hp-show', isOpen);
                setHistoryPanelOpen(isOpen);
                if (isOpen) {
                    HistoryListRenderer.renderInto(document.getElementById('bvh-hp-list'), document.getElementById('bvh-hp-search')?.value || '', 'history-page');
                }
            };

            document.getElementById('bvh-hp-close-btn').onclick = e => {
                e.stopPropagation();
                panel.classList.remove('bvh-hp-show');
                setHistoryPanelOpen(false);
            };

            document.getElementById('hp-settings').onclick = openSettingsWindow;
            document.getElementById('hp-export').onclick = () => StorageApi.exportAllRecords();
            document.getElementById('hp-export-csv').onclick = StorageApi.exportCSVRecords;
            document.getElementById('hp-import').onclick = StorageApi.importRecords;
            // “清理已备份过期记录”和“清空全部”只在设置页保留：它们不可恢复，
            // 而历史页面板是随手打开就能点的入口，容易误触，因此这里不再放按钮。
            document.getElementById('hp-sync').onclick = () => OfficialHistorySync.sync(false);

            const renderHistoryPageSearch = debounce(value => {
                HistoryListRenderer.renderInto(document.getElementById('bvh-hp-list'), value, 'history-page');
            }, 120);
            document.getElementById('bvh-hp-search').oninput = e => renderHistoryPageSearch(e.target.value);

            document.addEventListener('keydown', e => {
                if (e.key !== 'Escape' || !panel.classList.contains('bvh-hp-show')) return;
                panel.classList.remove('bvh-hp-show');
                setHistoryPanelOpen(false);
            });

            makeDraggable(panel, document.getElementById('bvh-hp-drag-bar'), { preventDefault: true, easing: 1, animateOnEnd: false, transformDuringDrag: true });
            // 从设置页“面板按钮条”点“显示面板对照调整”跳过来时（地址带 #bvh-panel-actions），
            // 自动把面板打开，省得用户再点一次浮标。
            if (/bvh-panel-actions/.test(location.hash)) document.getElementById('bvh-status-float')?.click();
        }
    };

    // 在官方历史页监听卡片变化，延迟合并同步，避免每次 DOM 更新都立即扫描。
    // 【模块 M31 · 采集层：官方历史自动同步调度】
    // 在适当的页面条件下触发官方历史同步，并使用防抖/状态保护避免短时间重复启动。
    // 自动同步与手动同步共用同步核心逻辑，避免两套路径产生不同的去重和写入结果。
    function startHistoryAutoSync() {
        if (!location.href.startsWith('https://www.bilibili.com/history')) return;
        let timer = null;
        let countFrame = 0;
        let lastCount = document.querySelectorAll('.history-card__main .bili-video-card').length;
        let lastSyncAt = 0;
        const MIN_SYNC_INTERVAL = 8000;

        // 只在官方历史卡片数量确实增加时安排同步；同一批卡片的属性/子节点反复变化不重启任务。
        const scheduleSync = () => {
            if (timer || OfficialHistorySync._syncing) return;
            const wait = Math.max(CONFIG.AUTO_SYNC_DEBOUNCE, MIN_SYNC_INTERVAL - (Date.now() - lastSyncAt));
            timer = setTimeout(async () => {
                timer = null;
                if (OfficialHistorySync._syncing) return;
                lastSyncAt = Date.now();
                await OfficialHistorySync.sync(true);
            }, wait);
        };

        const observer = new MutationObserver(() => {
            if (countFrame) return;
            countFrame = requestAnimationFrame(() => {
                countFrame = 0;
                const count = document.querySelectorAll('.history-card__main .bili-video-card').length;
                if (count > lastCount) {
                    lastCount = count;
                    scheduleSync();
                } else if (count < lastCount) {
                    // 页面切换分组或清理历史时更新基准，但不因此启动全量同步。
                    lastCount = count;
                }
            });
        });
        observer.observe(document.body, { childList: true, subtree: true });
        window.addEventListener('beforeunload', () => {
            clearTimeout(timer);
            if (countFrame) cancelAnimationFrame(countFrame);
            observer.disconnect();
        });

        if (lastCount > 0) scheduleSync();
    }

    // ── 加载用户设置：启动时把 GM 里持久化的配置覆盖到 CONFIG ──
    // 【模块 M32 · 运维层：读取并应用用户设置】
    // 从 GM 存储读取过期天数、同步页数、最近快照数量/来源配额、短观看阈值和连续观看间隔等设置，
    // 对缺失或不合法的值回退到配置默认值，保证后续功能使用一致的参数。
    function loadSettings() {
        const expire = GM_getValue(EXPIRE_SETTINGS_KEY, null);
        if (expire && Number.isFinite(Number(expire.days)) && Number(expire.days) >= 1) {
            CONFIG.EXPIRE_DAY = Math.floor(Number(expire.days));
            CONFIG.EXPIRE_MS = CONFIG.EXPIRE_DAY * 24 * 3600 * 1000;
        }

        const sync = GM_getValue(HISTORY_SYNC_SETTINGS_KEY, null);
        const pages = Number(sync?.pages);
        if (Number.isFinite(pages) && pages >= 1) {
            CONFIG.HISTORY_SYNC_PAGES = Math.min(100, Math.floor(pages));
        }

        const recent = GM_getValue(RECENT_SNAPSHOT_SETTINGS_KEY, null);
        const recentCount = Number(recent?.count);
        if (Number.isFinite(recentCount) && recentCount >= 1) {
            CONFIG.RECENT_SNAPSHOT_COUNT = Math.min(CONFIG.RECENT_SNAPSHOT_MAX, Math.floor(recentCount));
        }

        const quotaSetting = GM_getValue(RECENT_SNAPSHOT_QUOTA_SETTINGS_KEY, null);
        const quotaValue = Number(quotaSetting?.quota);
        if (Number.isFinite(quotaValue)) {
            CONFIG.RECENT_SNAPSHOT_PLAYER_QUOTA = Math.max(
                CONFIG.RECENT_SNAPSHOT_QUOTA_MIN,
                Math.min(CONFIG.RECENT_SNAPSHOT_QUOTA_MAX, quotaValue)
            );
        }

        const gap = GM_getValue(CONTINUOUS_GAP_SETTINGS_KEY, null);
        const gapMin = Number(gap?.minutes);
        if (Number.isFinite(gapMin) && gapMin >= 1) {
            CONFIG.CONTINUOUS_GAP_MIN = Math.min(180, Math.floor(gapMin));
        }

        const progressSetting = GM_getValue(CONTINUOUS_PROGRESS_SETTINGS_KEY, null);
        const progressDelta = Number(progressSetting?.delta);
        if (Number.isFinite(progressDelta) && progressDelta >= 0) {
            CONFIG.CONTINUOUS_PROGRESS_DELTA = Math.min(100, progressDelta);
        }
        const modeSetting = GM_getValue(CONTINUOUS_MODE_SETTINGS_KEY, null);
        if (['time', 'progress', 'both'].includes(modeSetting?.mode)) {
            CONFIG.CONTINUOUS_DEDUP_MODE = modeSetting.mode;
        }

        const cold = GM_getValue(COLD_ARCHIVE_SETTINGS_KEY, null);
        CONFIG.COLD_PRIMARY_MODE = GMNative.getValue(COLD_PRIMARY_MODE_KEY, false) === true;
        if (cold && typeof cold === 'object') {
            const age = Number(cold.ageDays);
            if (Number.isFinite(age)) CONFIG.COLD_ARCHIVE_AGE_DAY = Math.max(0, Math.min(180, Math.floor(age)));
            CONFIG.COLD_ARCHIVE_TARGET_ID = typeof cold.targetId === 'string' ? cold.targetId : '';
            const interval = Number(cold.intervalDays);
            if (Number.isFinite(interval)) CONFIG.COLD_ARCHIVE_INTERVAL_DAY = Math.max(1, Math.min(90, Math.floor(interval)));
            CONFIG.COLD_ARCHIVE_ENABLED = cold.enabled === true;
            CONFIG.COLD_SEARCH_AUTO = cold.searchAuto === true;
            const hotRetain = Number(cold.hotRetainDays);
            if (Number.isFinite(hotRetain)) CONFIG.COLD_HOT_RETAIN_DAY = Math.max(0, Math.min(365, Math.floor(hotRetain)));
        }
        if (CONFIG.COLD_PRIMARY_MODE) CONFIG.COLD_ARCHIVE_AGE_DAY = 0;
        else if (CONFIG.COLD_ARCHIVE_AGE_DAY === 0) CONFIG.COLD_ARCHIVE_AGE_DAY = 30;

        const uiFontSetting = Number(GM_getValue(UI_FONT_SIZE_SETTINGS_KEY, 16));
        if (Number.isFinite(uiFontSetting)) CONFIG.UI_FONT_SIZE = Math.max(14, Math.min(20, Math.round(uiFontSetting)));
        document.documentElement.style.setProperty('--bvh-ui-font-size', `${CONFIG.UI_FONT_SIZE}px`);
        applyColorTheme(readColorTheme());

        const short = GM_getValue(SHORT_WATCH_SETTINGS_KEY, null);
        if (short && typeof short === 'object') {
            if (Number.isFinite(Number(short.days))) {
                CONFIG.SHORT_WATCH_EXPIRE_DAY = Math.max(0, Math.floor(Number(short.days)));
            }
            if (Number.isFinite(Number(short.seconds))) {
                CONFIG.SHORT_WATCH_MAX_POS_SEC = Math.max(0, Number(short.seconds));
            }
        }

        // 封面开关（5.16.0）：缺省或结构不对一律按“关”处理，保证不加设置的人和旧版行为一致。
        const cover = GM_getValue(COVER_SETTINGS_KEY, null);
        if (cover && typeof cover === 'object') {
            CONFIG.COVER_RECORD = cover.record === true;
            CONFIG.COVER_SHOW = cover.show === true;
        }
    }

    // ── 油猴菜单：仅保留数据维护操作；普通参数统一由脚本内设置窗口管理 ──
    // 容器标题对齐的共用入口：先冷库后热层（热层写入会删同键冷库副本），两边都跑完再刷新列表。
    // onProgress 用于把“读到第几个库、扫了多少条”推给设置窗口的忙碌文案，长任务不至于只有转圈。
    async function reconcileCollectionTitlesNow(onProgress) {
        const cold = await ColdArchiveStore.collectCollectionContainers(8000, onProgress);
        const hot = StorageApi.collectHotCollectionContainers();
        // 超过上限时冷库那一份是残缺的，只用热层，避免拿半截分组做判断。
        const all = cold.reason === 'tooLarge' ? hot.containers : [...cold.containers, ...hot.containers];
        const groups = groupContainersByCollectionKey(all);
        const multiGroups = [...groups.values()].filter(list => list.length > 1);
        if (multiGroups.length) {
            // 没命中时多半是分组拆散了：把多容器组的 key/标题/分集标题打到控制台，方便对照。
            console.info(`${TAG} [容器标题对齐] 多容器组 ${multiGroups.length} 个：`,
                multiGroups.slice(0, 15).map(list => list.map(c => `${c.key}|${c.title}|${(c.parts || []).map(p => p.title).join('/')}`).join(' || ')));
        }
        const probe = multiGroups.slice(0, 4).map(list => {
            const heads = list.slice(0, 3).map(c => {
                const parts = Array.isArray(c.parts) ? c.parts : [];
                const alt = String(c.altTitle || '').trim();
                return `「${String(c.title || '')}」${alt ? `(旧名「${alt}」)` : ''}/${parts.length === 1 ? `分集「${String(parts[0].title || '')}」` : `分集×${parts.length}`}`;
            });
            return `${list[0].collectionKey}×${list.length}：${heads.join('，')}${list.length > 3 ? '…' : ''}`;
        });
        // “视频名型”容器单独统计：它才是可被纠正的对象；0 个就说明规则根本没得判，
        // 不能误以为“分组拆散”。
        const videoLikeList = [];
        for (const [groupKey, list] of groups) {
            for (const c of list) {
                if (!isVideoLikeContainer(c)) continue;
                videoLikeList.push(`${groupKey}（组内 ${list.length} 条）「${String(c.title || '')}」`);
            }
        }
        // 卡住的组：组内全是“视频名型”且没有任何合集名候选——这种不是分组问题，是本地真的没有合集名。
        const stuckGroups = [...groups].filter(([, list]) => list.length > 1 && list.every(isVideoLikeContainer));
        if (stuckGroups.length) {
            console.info(`${TAG} [容器标题对齐] 全视频名型组 ${stuckGroups.length} 个（无合集名候选）：`,
                stuckGroups.slice(0, 20).map(([key, list]) => `${key}×${list.length}：${list.map(c => c.title).join(' / ')}`));
        }
        onProgress?.({ phase: 'write', scanned: cold.scanned, total: cold.databases, groups: groups.size, multi: multiGroups.length });
        let changedCold = 0, changedHot = 0;
        for (const containers of groups.values()) {
            const plan = resolveSiblingCollectionTitle(containers);
            if (!plan) continue;
            for (const key of plan.targets) {
                if (!key) continue;
                // 热层有这条键就走热层写入；否则按冷库键就地改（冷库写入会带回热层，等级规则在内部）。
                if (hot.keys.has(key)) {
                    if (await StorageApi.applyTitleToHotContainer(key, plan.title)) changedHot++;
                } else {
                    const result = await ColdArchiveStore.applyTitleToArchivedContainer(key, plan.title);
                    if (result?.changed) changedCold++;
                }
            }
        }
        const total = changedCold + changedHot;
        if (total) refreshOpenHistoryLists(true);
        return {
            cold: { changed: changedCold, scanned: cold.scanned, databases: cold.databases, reason: cold.reason },
            hot: { changed: changedHot, containers: hot.count },
            total,
            groups: groups.size,
            multiGroups: multiGroups.length,
            probe,
            videoLike: videoLikeList,
            stuck: stuckGroups.slice(0, 4).map(([key, list]) => `${key}×${list.length}：${list.map(c => `「${String(c.title || '')}」`).join(' / ')}`)
        };
    }

    // 忙碌遮罩的文案由 sync() 按任务键重置，任务进行中想报进度就直接改这段文字。
    function setSettingsBusyText(text) {
        const node = document.querySelector('[data-settings-busy-text]');
        if (node && text) node.textContent = text;
    }

    // 轻量通知条：任务往往几百毫秒就结束，遮罩一闪而过看不清；结果用这条固定在页面底部显示几秒。
    function showBvhToast(text, ms = 8000) {
        if (!text || !document.body) return;
        let host = document.querySelector('.bvh-toast-host');
        if (!host) {
            host = document.createElement('div');
            host.className = 'bvh-toast-host';
            document.body.appendChild(host);
        }
        const node = document.createElement('div');
        node.className = 'bvh-toast';
        node.textContent = text;
        host.appendChild(node);
        setTimeout(() => node.remove(), ms);
    }

    // 【模块 M33 · 运维层：注册油猴菜单命令】
    // 油猴菜单只保留重置次数、归并分集和数据结构迁移等维护操作；可调参数由 openSettingsWindow 统一保存。
    function registerMenus() {
        if (typeof GM_registerMenuCommand !== 'function') return;
        // 设置窗口是所有参数与数据操作的统一入口；菜单里保留入口，避免在非历史页时无处可点。
        GM_registerMenuCommand('打开设置窗口', () => openSettingsWindow());
        // 普通参数统一放在脚本自己的设置窗口；油猴菜单只保留数据维护类操作。
        GM_registerMenuCommand('重置所有观看次数为 1', () => StorageApi.resetAllWatchCounts());
        GM_registerMenuCommand('归并单集残留到整季', () => StorageApi.mergeEpIntoSeason());
        GM_registerMenuCommand('整合本地分集数据并修复完整键', () => StorageApi.repairBangumiIdentityFromLocalData());
        // 5.3.0：手动触发"更新本地历史数据结构"——把旧扁平记录迁移到合集容器。
        GM_registerMenuCommand('更新本地数据结构（迁移到合集容器）', () => StorageApi.migrateToContainerStructure());
        // 5.15.2：手动触发同一 collectionKey 下多容器标题对齐（跨 BV 合集每个 BV 一个容器）。
        // 菜单触发不经过设置窗口，结果用底部通知条给出，避免“点完没反应”。
        GM_registerMenuCommand('对齐同合集容器标题', async () => {
            try {
                const { cold, hot, total } = await reconcileCollectionTitlesNow();
                if (total) showBvhToast(`已对齐 ${total} 个容器标题（冷库 ${cold.changed || 0} 个、热层 ${hot.changed || 0} 个）`);
                else showBvhToast(`没有需要对齐的容器：扫描冷库 ${cold.databases || 0} 个（${cold.scanned || 0} 条）、热层 ${hot.containers || 0} 个容器。`);
            } catch (error) {
                showBvhToast(`对齐失败：${error?.message || error}`);
            }
        });
    }

    // ── 脚本内设置窗口：普通参数集中调整，不再依赖油猴菜单逐项输入 ──
    // 忙碌状态的中文说明：遮罩上显示“在等什么”，而不是只给一个转圈让人猜。
    const BUSY_TEXT = {
        save: '正在保存设置并核验…',
        export: '正在生成备份文件…',
        'export-save': '正在写入备份文件…',
        'export-confirm': '正在核对并登记备份…',
        'dir-pick': '正在设置默认保存目录…',
        'dir-clear': '正在清除默认保存目录…',
        'exit-primary': '正在把当前库转为归档并退出主存模式…',
        csv: '正在导出热层 CSV…',
        'csv-all': '正在读取全部冷库并导出 CSV，记录较多时需要等待…',
        sync: '正在同步官方历史…',
        import: '正在导入记录并核验…',
        'delete-empty': '正在清理空白冷库…',
        archive: '正在把过期记录归档到冷库…',
        'reset-counts': '正在重置观看次数…',
        'maint-reconcile-titles': '正在按 collectionKey 对齐容器标题…',
        'merge-ep': '正在归并单集到合集…',
        'repair-identity': '正在修复分集身份…',
        migrate: '正在迁移记录结构…',
        'clean-expire': '正在检查可清理的过期记录…',
        'clean-short': '正在清理短观看记录…',
        'delete-all': '正在删除全部记录…',
        scan: '正在扫描并读取冷库信息…'
    };
    const BUSY_FALLBACK = '正在处理，完成前请勿重复操作…';

    // 设置任务状态放在窗口节点上，关闭、重新打开都不会绕过同一任务的忙碌状态。
    const SettingsOperations = {
        bind(element, event, handler) {
            if (!element) return;
            const handlers = element._bvhHandlers || (element._bvhHandlers = {});
            if (!handlers[event]) element.addEventListener(event, e => element._bvhHandlers[event](e));
            handlers[event] = handler;
        },
        sync(overlay) {
            const saving = overlay._bvhTask === 'save';
            if (saving) {
                const disabledStates = overlay._bvhSaveDisabledStates || (overlay._bvhSaveDisabledStates = new Map());
                overlay.querySelectorAll('input, select, textarea, button').forEach(el => {
                    if (!disabledStates.has(el)) disabledStates.set(el, el.disabled);
                });
            } else if (overlay._bvhSaveDisabledStates) {
                for (const [el, disabled] of overlay._bvhSaveDisabledStates) el.disabled = disabled;
                delete overlay._bvhSaveDisabledStates;
            }
            const busy = !!overlay._bvhTask || !!overlay._bvhScanning;
            // 遮罩只用于真正的长任务（_bvhTask）；冷库扫描很快，只锁它自己的刷新按钮，避免每次开窗闪一下。
            const taskRunning = !!overlay._bvhTask;
            const primary = StorageRouter.isPrimaryMode();
            const busyLayer = overlay.querySelector('[data-settings-busy]');
            const busyText = overlay.querySelector('[data-settings-busy-text]');
            if (busyLayer) busyLayer.hidden = !taskRunning;
            if (busyText) busyText.textContent = taskRunning ? (BUSY_TEXT[overlay._bvhTask] || BUSY_FALLBACK) : '';
            overlay.querySelector('.bvh-settings-dialog')?.setAttribute('aria-busy', String(taskRunning));
            // 任务进行中把可交互元素全部锁住：返回前不允许重复点击，也不允许中途改设置。
            if (taskRunning) {
                overlay.querySelectorAll('button, input, select, textarea').forEach(el => { el.disabled = true; });
                overlay._bvhBusyLocked = true;
            } else if (overlay._bvhBusyLocked) {
                // 只解锁上次由忙碌锁禁用的元素，随后由下面的规则重新算出正确状态。
                overlay.querySelectorAll('button, input, select, textarea').forEach(el => { el.disabled = false; });
                overlay._bvhBusyLocked = false;
            }
            overlay.querySelectorAll('[data-save], .bvh-cold-management button, [data-cold-file]').forEach(el => {
                // “立即归档”只在 GM 模式有意义；“退出主存模式”只在主存模式有意义，反向置灰。
                const archiveOnly = el.hasAttribute('data-cold-archive');
                const primaryOnly = el.hasAttribute('data-cold-exit-primary');
                el.disabled = busy || (primary ? archiveOnly : primaryOnly);
                if (primaryOnly) {
                    el.title = primary
                        ? '把当前主库整份转为归档、油猴热层从零开始；执行前连续确认三步。'
                        : '当前不在 DB 主存模式，无需退出。';
                }
            });
            for (const id of ['bvh-setting-cold-age', 'bvh-setting-cold-interval', 'bvh-setting-hot-retain']) {
                const input = overlay.querySelector(`#${id}`);
                if (!input) continue;
                input.disabled = primary || busy;
                const control = input.closest('.bvh-setting-control');
                control?.querySelectorAll('input, button').forEach(el => { el.disabled = input.disabled; });
                control?.setAttribute('aria-disabled', String(input.disabled));
            }
            const auto = overlay.querySelector('[data-cold-auto]');
            if (auto) auto.disabled = primary || busy;
            // 默认保存目录：不支持 File System Access API 的环境里，“选择目录”始终禁用。
            const dirPick = overlay.querySelector('[data-backup-dir-pick]');
            if (dirPick) dirPick.disabled = busy || !StorageApi._nativeDirectoryPicker();
            // ── DB 主存模式下的联动置灰 ──
            // 主存模式的语义是“不再有热层、冷库就是当前库”，与归档/查冷库相关的控件因此无效：
            // 置灰 + 写明原因，而不是让用户点下去才发现不生效。
            const primaryNote = overlay.querySelector('[data-primary-note]');
            if (primaryNote) {
                primaryNote.hidden = !primary;
                primaryNote.textContent = primary
                    ? '当前为 DB 主存模式（归档年龄 = 0）：记录直接写入当前冷库，因此归档年龄、归档周期、自动归档、立即归档、无结果自动查冷库 都已停用；“只导出油猴存储”不可选，“导出热层 CSV”与“导出全部 CSV”内容相同故置灰。冷库清单、导入 JSON 到冷库、导出与清理仍可正常使用。想回到油猴存储，可用下方“退出主存模式”：当前库整份转为归档、热层从零开始。'
                    : '';
            }
            overlay.querySelectorAll('.bvh-setting-row:has(input:disabled)').forEach(row => row.setAttribute('aria-disabled', 'true'));
            // 置灰的按钮也补一句悬停原因，避免只看到灰按钮却不知道为什么。
            const primaryButtonReasons = {
                '[data-cold-archive]': 'DB 主存模式下不归档：记录本来就写在冷库里。',
                '[data-cold-auto]': 'DB 主存模式下没有热层可归档，自动归档已失去意义。'
            };
            Object.entries(primaryButtonReasons).forEach(([selector, reason]) => {
                const el = overlay.querySelector(selector);
                if (el) el.title = primary ? reason : '';
            });
            const searchAuto = overlay.querySelector('[data-cold-search-auto]');
            if (searchAuto) {
                searchAuto.disabled = primary || busy;
                searchAuto.title = primary ? 'DB 主存模式下当前库就是冷库，当前记录本身已在 IndexedDB 里，无需再“查冷库”。' : '';
            }
            const ageInput = overlay.querySelector('#bvh-setting-cold-age');
            if (primary && ageInput) ageInput.title = 'DB 主存模式固定为 0：记录直接写 IndexedDB，不再从热层归档。';
            // 主存模式下热层就是当前库：热层 CSV 与“全部 CSV”内容完全一致，属于重复入口，置灰留一个。
            const hotCsvButton = overlay.querySelector('[data-backup-csv]');
            if (hotCsvButton) {
                hotCsvButton.disabled = primary || busy;
                hotCsvButton.title = primary
                    ? 'DB 主存模式下热层就是当前库，“导出热层 CSV”与“导出全部 CSV”内容完全一致，请用后者。'
                    : '';
            }
            // “只导出油猴存储”在主存模式下等价于全量（记录都在库里），因此禁用并回退到“全部记录”。
            const scopeSelect = overlay.querySelector('[data-backup-scope]');
            if (scopeSelect) {
                const gmOption = scopeSelect.querySelector('option[value="gm"]');
                if (gmOption) {
                    gmOption.disabled = primary;
                    gmOption.title = primary ? 'DB 主存模式下油猴里已没有记录，这份范围没有意义。' : '';
                }
                if (primary && scopeSelect.value === 'gm') scopeSelect.value = 'all';
            }
            // 先恢复原状态并应用当前 primary 规则，保存锁只在最后叠加。
            if (saving) {
                overlay.querySelectorAll('input, select, textarea, button').forEach(el => { el.disabled = true; });
            }
        },
        async run(overlay, name, action) {
            if (overlay._bvhTask || overlay._bvhScanning) return;
            overlay._bvhTask = name;
            this.sync(overlay);
            try { return await action(); }
            finally { overlay._bvhTask = ''; this.sync(overlay); }
        },

        // 同步型任务（例如整理 CSV 行、写下载链接）可能在几十毫秒内结束，
        // 浏览器的绘制还没轮到，遮罩和“按钮已禁用”就一起撤销了，用户什么反馈都看不到。
        // 这里主动让出一个任务：先让状态画上屏，再继续干活。
        async paintBusyFrame(ms = 60) {
            if (typeof setTimeout !== 'function') return;
            await new Promise(resolve => setTimeout(resolve, ms));
        }
    };

    // ── 三重确认面板：设置窗口内的三步确认（进入/退出 DB 主存模式这类高风险操作共用）──
    // 为什么不用连续三个 window.confirm：浏览器在连续弹窗后会给出“阻止此页面创建更多对话框”，
    // 第二步会被静默吞掉，三重确认就形同虚设。这里改成设置窗口内的三步面板：
    // 每步都要用户主动点“继续”，任何一步点“取消”都整体放弃、不改动任何设置或数据。
    // steps: [{ heading?, lines: string[], confirm?, extra?: [{ label, value }] }]；以 ! / ！开头的行按红色风险样式渲染并加 ⚠ 图标。
    // 返回 true=走完三步确认；false=任何一步取消；其它值=最后一步点了附加选项按钮，对应 extra[].value。
    function openTripleConfirm(overlay, { title, steps, danger = true }) {
        return new Promise(resolve => {
            const mask = document.createElement('div');
            mask.className = 'bvh-triple-mask';
            const panel = document.createElement('section');
            panel.className = 'bvh-triple-panel';
            panel.setAttribute('role', 'dialog');
            panel.setAttribute('aria-modal', 'true');
            panel.setAttribute('aria-label', title);
            // 顶部红色横幅：进面板第一眼就是“这是高风险操作”，而不是读完三步才发现。
            const banner = document.createElement('p');
            banner.className = 'bvh-triple-banner';
            const bannerIcon = document.createElement('span');
            bannerIcon.textContent = '⚠';
            const bannerText = document.createElement('span');
            bannerText.textContent = danger ? '高风险操作 · 会改动本地数据，请逐步读完再继续' : '请逐步确认后再继续';
            banner.append(bannerIcon, bannerText);
            const heading = document.createElement('h5');
            heading.textContent = `${danger ? '⚠ ' : ''}${title}`;
            const progress = document.createElement('p');
            progress.className = 'bvh-triple-progress';
            const body = document.createElement('div');
            body.className = 'bvh-triple-body';
            const actions = document.createElement('div');
            actions.className = 'bvh-triple-actions';
            const cancel = document.createElement('button');
            cancel.type = 'button';
            cancel.className = 'bvh-triple-cancel';
            cancel.textContent = '取消，什么都不做';
            const next = document.createElement('button');
            next.type = 'button';
            next.className = 'bvh-triple-next';
            actions.append(cancel, next);
            panel.append(banner, heading, progress, body, actions);
            mask.appendChild(panel);
            // 面板挂在设置窗口内部：遮罩跟随窗口层级，关闭窗口时一起消失，不会留在页面上。
            overlay.appendChild(mask);
            let index = 0;
            // 最后一步可以带“附加选项按钮”（step.extra）：它解决的是“同一个操作有两种处理口径”的情况，
            // 例如清理过期记录时“时间不明的记录要不要一起清”。用按钮二选一，比再弹一个 confirm 清楚。
            let extraButtons = [];
            const finish = value => { mask.remove(); resolve(value); };
            const paint = () => {
                const step = steps[index] || {};
                // 步数用 <b> 标红，让“第 3 步 / 共 3 步”在长文案里也一眼可见。
                const current = document.createElement('b');
                current.textContent = String(index + 1);
                progress.textContent = '';
                progress.append(document.createTextNode('第 '), current, document.createTextNode(` 步 / 共 ${steps.length} 步`));
                body.textContent = '';
                if (step.heading) {
                    const lead = document.createElement('p');
                    lead.className = 'bvh-triple-lead';
                    lead.textContent = step.heading;
                    body.appendChild(lead);
                }
                (step.lines || []).forEach(line => {
                    const warn = /^[!！]/.test(line);
                    const p = document.createElement('p');
                    if (warn) p.className = 'bvh-triple-warn';
                    p.textContent = warn ? `⚠ ${line.replace(/^[!！]\s*/, '')}` : line;
                    body.appendChild(p);
                });
                next.textContent = step.confirm || '继续';
                // 最后一步是真正执行的那一下：红色加深并加阴影，和“继续”区分开。
                next.classList.toggle('is-danger', danger && index === steps.length - 1);
                extraButtons.forEach(button => button.remove());
                extraButtons = [];
                if (index === steps.length - 1 && Array.isArray(step.extra)) {
                    step.extra.forEach(item => {
                        const button = document.createElement('button');
                        button.type = 'button';
                        button.className = 'bvh-triple-extra';
                        button.textContent = item.label;
                        button.addEventListener('click', () => finish(item.value === undefined ? true : item.value));
                        actions.insertBefore(button, next);
                        extraButtons.push(button);
                    });
                }
            };
            cancel.addEventListener('click', () => finish(false));
            next.addEventListener('click', () => {
                if (index < steps.length - 1) { index += 1; paint(); next.focus(); return; }
                finish(true);
            });
            paint();
            next.focus();
        });
    }

    // ── 界面构造与表单同步：菜单只负责数据维护，窗口参数统一在这里生成 ──
    // 【模块 M34 · 界面层：脚本内设置窗口 UI】
    // 职责：createSettingsWindow 只构造 DOM；openSettingsWindow 负责显隐；refreshSettingsWindow
    // 把当前 CONFIG 灌入表单并绑定交互。参数如何生效由 loadSettings / StorageApi 决定，这里不写存储。
    function createSettingsWindow() {
        const overlay = document.createElement('div');
        overlay.id = 'bvh-settings-overlay';
        overlay.innerHTML = `
                <section class="bvh-settings-dialog" role="dialog" aria-modal="true" aria-label="观看历史设置">
                    <header class="bvh-settings-header"><div class="bvh-settings-heading"><strong>观看历史设置</strong></div><button type="button" data-close title="关闭">×</button></header>
                    <div class="bvh-settings-body">
                        <section class="bvh-settings-intro">
                            <div class="bvh-settings-intro-mark">✦</div>
                            <div><strong>按你的观看习惯精细调整</strong><p>设置分九组：界面配色、面板尺寸、观看去重、记录与保留、冷库与存储、数据导入导出、维护工具、运行日志、开发者模式。每组开头都写明这组管什么、改动会带来什么后果；滑轨上的节点是常用值，点击即可平滑移动，右侧数字框可直接输入精确值。</p></div>
                        </section>
                        <nav class="bvh-settings-nav" aria-label="设置分组导航">
                            <button type="button" data-nav="bvh-group-theme">界面配色</button>
                            <button type="button" data-nav="bvh-group-panel-size">面板尺寸</button>
                            <button type="button" data-nav="bvh-group-dedup">观看去重</button>
                            <button type="button" data-nav="bvh-group-retain">记录与保留</button>
                        <button type="button" data-nav="bvh-group-cover">视频封面</button>
                            <button type="button" data-nav="bvh-group-cold">冷库与存储</button>
                            <button type="button" data-nav="bvh-group-transfer">数据导入导出</button>
                            <button type="button" data-nav="bvh-group-maint">维护工具</button>
                            <button type="button" data-nav="bvh-group-log">运行日志</button>
                            <button type="button" data-nav="bvh-group-dev">开发者模式</button>
                        </nav>
                        <div class="bvh-setting-group bvh-theme-settings" id="bvh-group-theme"><h4>界面配色</h4>
                            <label class="bvh-setting-row"><span>界面字号 <small title="调整设置窗口、历史列表、搜索规则卡和设置说明卡的主要文字字号。建议值：标准（16 px）。">ⓘ</small></span><select id="bvh-setting-font-size"><option value="14">较小（14px）</option><option value="16">标准（16px）</option><option value="18">较大（18px）</option><option value="20">特大（20px）</option></select></label>
                            <div class="bvh-theme-presets" role="group" aria-label="预设主题">
                                <div class="bvh-theme-option" data-theme-option="pink">
                                    <button type="button" data-theme-preset="pink"><i style="background:linear-gradient(135deg,#f45f8b,#ffb4ca)"></i><span>B站粉</span></button>
                                </div>
                                <div class="bvh-theme-option" data-theme-option="blue">
                                    <button type="button" data-theme-preset="blue"><i style="background:linear-gradient(135deg,#087fa9,#56c4e4)"></i><span>B站蓝</span></button>
                                </div>
                                <div class="bvh-theme-option" data-theme-option="dark">
                                    <button type="button" data-theme-preset="dark"><i style="background:linear-gradient(135deg,#a47a2d,#e3c774)"></i><span>黑金</span></button>
                                </div>
                            </div>
                            <details class="bvh-theme-advanced"><summary>高级颜色选择</summary>
                                <section class="bvh-theme-color-section"><h5>设置界面</h5><div class="bvh-theme-color-grid">
                                    <label>主色<input type="color" data-theme-color="accent"></label>
                                    <label>辅助色<input type="color" data-theme-color="accent2"></label>
                                    <label>设置文字<input type="color" data-theme-color="settingsText"></label>
                                    <label>标题栏文字和 !<input type="color" data-theme-color="headerText"></label>
                                    <label>标题栏渐变起点<input type="color" data-theme-color="headerStart"></label>
                                    <label>标题栏渐变终点<input type="color" data-theme-color="headerEnd"></label>
                                </div></section>
                                <section class="bvh-theme-color-section"><h5>历史读取内容</h5><div class="bvh-theme-color-grid">
                                    <label>记录文字<input type="color" data-theme-color="recordText"></label>
                                    <label>观看次数文字<input type="color" data-theme-color="watchCountText"></label>
                                    <label>历史搜索框边框<input type="color" data-theme-color="searchBorder"></label>
                                    <label>面板背景<input type="color" data-theme-color="panel"></label>
                                    <label>卡片背景<input type="color" data-theme-color="card"></label>
                                    <label>次级文字<input type="color" data-theme-color="muted"></label>
                                    <label>边框<input type="color" data-theme-color="border"></label>
                                </div></section>
                                <section class="bvh-theme-color-section"><h5>进度和滑轨</h5><div class="bvh-theme-color-grid">
                                    <label>滑动条刻度点<input type="color" data-theme-color="sliderDot"></label>
                                    <label>进度渐变起点<input type="color" data-theme-color="progressStart"></label>
                                    <label>进度渐变终点<input type="color" data-theme-color="progressEnd"></label>
                                </div></section>
                                <div class="bvh-theme-reset-row" aria-label="恢复当前主题默认配色">
                                    <button type="button" data-theme-reset-preset="pink">恢复 B 站粉默认</button>
                                    <button type="button" data-theme-reset-preset="blue">恢复 B 站蓝默认</button>
                                    <button type="button" data-theme-reset-preset="dark">恢复黑金默认</button>
                                </div>
                            </details>
                            <div class="bvh-theme-preview" id="bvh-theme-preview">
                                <div class="bvh-theme-preview-head">本地观看记录 <span>预览</span><button class="bvh-theme-preview-help" type="button" tabindex="-1">!</button></div>
                                <div class="bvh-theme-preview-body"><strong>视频标题示例</strong><small>UP主 · 最近观看</small><div class="bvh-theme-preview-track"><i></i><b></b></div><button type="button" tabindex="-1">打开记录</button></div>
                            </div>
                            <p class="bvh-theme-contrast" id="bvh-theme-contrast" hidden>文字与背景对比度偏低，可能不容易看清。<button type="button">自动修正设置/记录文字</button></p>
                            <p class="bvh-setting-note">粉、蓝、黑金配色分别记忆。调整只预览此样例；点击“保存设置”后应用，取消不保存。高级颜色选择中只显示当前主题的恢复默认按钮。</p>
                        </div>
                        <div class="bvh-setting-group" id="bvh-group-panel-size"><h4>面板按钮条</h4>
                            <p class="bvh-setting-note">历史页面板最底下那排按钮（同步官方历史、设置、导出 JSON、导出 CSV、导入 JSON）的高度。范围 24–56 px，默认 34 px：调太高会占掉记录列表的空间，调太矮文字会挤成一团、不好点。</p>
                            <label class="bvh-setting-row"><span>按钮高度 <b id="bvh-setting-hp-actions-height-value"></b><small title="历史页面板底部那排按钮的高度（同步官方历史、设置、导出 JSON、导出 CSV、导入 JSON）。范围 24–56 px，默认 34 px；太矮不好点，太高会挤占列表空间。">ⓘ</small></span><input id="bvh-setting-hp-actions-height" type="range" min="24" max="56" step="1"></label>
                            <div class="bvh-cold-management">
                                <button type="button" data-hp-actions-preview>显示面板对照调整</button>
                                <button type="button" data-hp-actions-reset>恢复默认高度</button>
                            </div>
                            <p class="bvh-setting-note" data-hp-actions-status>拖动滑轨或点圆点即可调整，值立即保存；面板会半透明浮在最上层供对照，不挡操作。</p>
                        </div>
                        <div class="bvh-setting-group" id="bvh-group-dedup"><h4>观看去重</h4>
                            <label class="bvh-setting-row"><span>判定方式 <small title="时间：只比较两次快照的时间间隔；进度：只比较进度百分比差值；同时满足：时间和进度差都在阈值内才合并。建议值：时间和进度都满足。">ⓘ</small></span><select id="bvh-setting-dedup-mode"><option value="both">时间和进度都满足</option><option value="time">只根据时间差</option><option value="progress">只根据进度差</option></select></label>
                            <label class="bvh-setting-row"><span>时间差上限 <b id="bvh-setting-gap-value"></b><small title="两次快照相隔不超过该分钟数时，时间条件成立。范围 1–180 分钟。建议值：30 分钟。">ⓘ</small></span><input id="bvh-setting-gap" type="range" min="1" max="180" step="1"></label>
                            <label class="bvh-setting-row"><span>进度差上限 <b id="bvh-setting-progress-value"></b><small title="比较两次快照进度的绝对差值。例如 35% 和 40% 相差 5 个百分点。建议值：10 个百分点。">ⓘ</small></span><input id="bvh-setting-progress" type="range" min="0" max="100" step="1"></label>
                            <p class="bvh-setting-note">差值按百分点计算。选择“只根据时间”时忽略进度；选择“只根据进度”时忽略时间；“时间和进度都满足”要求两项同时在阈值内。</p>
                        </div>
                        <div class="bvh-setting-group" id="bvh-group-retain"><h4>记录与保留</h4>
                            <p class="bvh-setting-note">这一组决定什么算同一次观看、多久算过期、面板显示多少条、同步读多少页。改动只影响之后的行为，不会主动删除已有记录；“过期天数”只决定何时标记为可清理。</p>
                            <label class="bvh-setting-row"><span>长期记录过期天数 <b id="bvh-setting-expire-value"></b><small title="超过该天数且已备份的长期未更新记录会被标记为可清理，不会自动删除。建议值：60 天；记录约达 2,000 条时建议导出备份。观看越频繁，越应缩短导出和清理间隔。">ⓘ</small></span><input id="bvh-setting-expire" type="range" min="1" max="365" step="1"></label>
                            <label class="bvh-setting-row"><span>官方历史同步页数 <b id="bvh-setting-pages-value"></b><small title="每次同步最多加载的官方历史页数；页数越多读取越多，也越耗时。建议值：30 页。">ⓘ</small></span><input id="bvh-setting-pages" type="range" min="1" max="100" step="1"></label>
                            <label class="bvh-setting-row"><span>最近快照显示条数 <b id="bvh-setting-recent-value"></b><small title="player 与 official 各最多保留 N 条候选（合计最多 2N）；历史页读满前 N 条后固定 official 候选，player 候选继续更新。修改 N 后刷新历史页生效。不改变每条记录保存的快照上限。建议值：5 条。">ⓘ</small></span><input id="bvh-setting-recent" type="range" min="1" max="50" step="1"></label>
                            <label class="bvh-setting-row"><span>自动获取来源占比 <b id="bvh-setting-quota-value"></b><small title="player 至少占展示名额的该比例；剩余名额从 player 与 official 的未选候选中按观看时间排序补齐。0% 不会排除较新的 player 快照。建议值：0%。">ⓘ</small></span><input id="bvh-setting-quota" type="range" min="0" max="100" step="5"></label>
                            <label class="bvh-setting-row"><span>短观看阈值 <b id="bvh-setting-short-value"></b><small title="播放位置严格小于该秒数的记录会被视为短观看，按下面的保留天数清理。建议值：5 秒。">ⓘ</small></span><input id="bvh-setting-short" type="range" min="0" max="120" step="1"></label>
                            <label class="bvh-setting-row"><span>短观看保留天数 <b id="bvh-setting-retention-value"></b><small title="短观看记录保留多久；0 表示立即符合清理条件。建议值：7 天。">ⓘ</small></span><input id="bvh-setting-retention" type="range" min="0" max="365" step="1"></label>
                        </div>
                        <div class="bvh-setting-group" id="bvh-group-cover"><h4>视频封面</h4>
                            <p class="bvh-setting-note">这一组管理观看记录的封面缩略图。记录里只保存封面地址、不保存图片本体：每条约 100 字节，一万条约 1 MB。缩略图在列表渲染时从 B 站图床按需加载，比例固定 16:9、尺寸随条目高度自适应；地址失效或加载失败时该条目自动回到纯文字排版，不留占位。采集需要在联网状态下打开对应的视频页、番剧页、直播页或官方历史页。</p>
                            <label class="bvh-setting-row"><span>记录封面 <small title="在视频播放页、番剧页、直播页与官方历史卡片上采集封面地址并写入对应记录。关闭后停止新增采集，已采集的地址保留。">ⓘ</small></span><input type="checkbox" class="bvh-toggle-input" data-cover-record><span class="bvh-toggle-track" aria-hidden="true"></span></label>
                            <label class="bvh-setting-row"><span>显示封面 <small title="在历史列表与分组标题中渲染封面缩略图。关闭后只停用渲染，已采集的地址保留。">ⓘ</small></span><input type="checkbox" class="bvh-toggle-input" data-cover-show><span class="bvh-toggle-track" aria-hidden="true"></span></label>
                            <div class="bvh-cold-management">
                                <button type="button" data-cover-fill>补齐封面…</button>
                            </div>
                            <p class="bvh-setting-note" data-cover-status>补齐封面用于处理开启采集之前留下的记录：面板先列出所有缺封面的条目，可逐条勾选；请求按并发 2、间隔 350ms 限速执行，连续失败达到阈值自动中止。开关改动后需点“保存设置”生效。</p>
                        </div>
                        <div class="bvh-setting-group" id="bvh-group-cold"><h4>冷库与存储</h4>
                            <p class="bvh-setting-note bvh-primary-note" data-primary-note hidden></p>
                            <p class="bvh-setting-note">这一组管理 IndexedDB 冷库。归档会把超过“归档年龄”的记录从油猴热层搬进冷库，热层副本再按“热层保留天数”延迟删除：宽限期内两边都在，到期时先按当时的热层内容重新归档一次、回读校验通过才删，所以这段时间里新增的观看不会丢。归档年龄设为 0 会启用 DB 主存模式（全部记录只写数据库、更快也更省油猴存储）。该模式可以用下面的“退出主存模式”回到油猴存储：当前库整份转为归档，热层从零开始记录。导出与导入在下一组，这里只负责归档与库本身。</p>
                            <label class="bvh-setting-row"><span>归档年龄 <b id="bvh-setting-cold-age-value"></b><small title="大于 0 天时，旧记录从 GM 迁入 IndexedDB。设为 0 会启用 DB 主存模式（全部记录只写数据库），开始前会连续确认三步；之后可用“退出主存模式”回到油猴存储。建议值：30 天。">ⓘ</small></span><input id="bvh-setting-cold-age" type="range" min="0" max="180" step="1"></label>
                            <label class="bvh-setting-row"><span>自动归档周期 <b id="bvh-setting-cold-interval-value"></b><small title="history 页面按周期检查并归档达到年龄的记录；检查周期从上次成功检查后计算。建议值：7 天。年龄设为 0 后不再归档。">ⓘ</small></span><input id="bvh-setting-cold-interval" type="range" min="1" max="90" step="1"></label>
                            <label class="bvh-setting-row"><span>热层保留天数 <b id="bvh-setting-hot-retain-value"></b><small title="归档成功后热层副本再保留多少天。到期时会按当时的热层内容重新归档一次、回读校验通过才删除，保留期内的新观看因此不会丢。设为 0 等于归档后立刻删除。建议值：45 天，通常要比归档年龄长。">ⓘ</small></span><input id="bvh-setting-hot-retain" type="range" min="0" max="365" step="1"></label>
                            <label class="bvh-setting-row"><span>自动归档 <small title="开启后按上方周期在打开 history 页面时执行；年龄为 0 的 DB 主存模式不需归档。">ⓘ</small></span><input type="checkbox" class="bvh-toggle-input" data-cold-auto><span class="bvh-toggle-track" aria-hidden="true"></span></label>
                            <label class="bvh-setting-row"><span>无结果自动查冷库 <small title="开启后，只有搜索词未命中油猴热层记录时才扫描 IndexedDB。会增加这类搜索的等待时间；本地记录较少时建议开启。">ⓘ</small></span><input type="checkbox" class="bvh-toggle-input" data-cold-search-auto><span class="bvh-toggle-track" aria-hidden="true"></span></label>
                            <div class="bvh-cold-management">
                                <button type="button" class="bvh-danger" data-cold-delete-empty>⚠ 删除空白冷库</button>
                                <button type="button" data-cold-archive>立即归档</button>
                                <button type="button" data-cold-import>导入 JSON 到冷库</button>
                                <button type="button" class="bvh-danger" data-cold-exit-primary>⚠ 退出主存模式（当前库转为归档）</button>
                                <input type="file" accept=".json,application/json" data-cold-file hidden>
                                <p class="bvh-setting-note" data-cold-status>脚本自动识别并复用冷库；新观看记录保存在油猴热层，达到年龄的记录自动归档。</p>
                                <p class="bvh-setting-note" data-cold-exit-note>“退出主存模式”只在 DB 主存模式下可用：它不复制、不合并任何记录，直接把当前主库当作一份普通冷库登记为归档目标，油猴热层清空后重新开始记录。退出后历史面板暂时看不到旧记录，需要到冷库里查；冷库里的记录也不再按“长期记录过期天数”自动清理。执行前会连续确认三步。</p>
                                <div class="bvh-cold-inventory">
                                    <div class="bvh-cold-inventory-header"><strong>已识别的冷库</strong><button type="button" data-cold-refresh>刷新数据库信息</button></div>
                                    <div data-cold-databases aria-live="polite">正在等待数据库扫描。</div>
                                </div>
                            </div>
                        </div>
                        <div class="bvh-setting-group" id="bvh-group-transfer"><h4>数据导入导出</h4>
                            <p class="bvh-setting-note">导出的 JSON 是唯一能登记为“已备份”的格式；只有确认文件确实保存之后，清理才会删除对应记录。CSV 供分析查看，不参与备份判定。两条导入路径语义不同，下面的说明写清了区别。</p>
                            <div class="bvh-cold-management">
                                <button type="button" data-cold-export-all data-backup-export>导出完整备份</button>
                                <button type="button" data-backup-csv>导出热层 CSV</button>
                                <button type="button" data-backup-csv-all>导出全部 CSV</button>
                                <button type="button" data-backup-import>导入到当前存储</button>
                                <button type="button" data-backup-sync>同步官方历史</button>
                            </div>
                            <p class="bvh-setting-note" data-backup-sync-note hidden></p>
                            <p class="bvh-setting-note">导出完整备份：把热层与全部冷库合并成一份 JSON，可登记为“已备份”，也是唯一能让清理生效的导出。范围选“只导出油猴存储”时只包含热层记录，冷库里的记录不会被导出、也不会被放行为可清理。<br>导出热层 CSV：只展开油猴热层里的记录。DB 主存模式下热层就是当前库，内容与“导出全部 CSV”完全相同，因此该按钮会置灰，请直接用“导出全部 CSV”。<br>导出全部 CSV：把热层与所有冷库合并后展开，已归档的记录也会出现在表里，用于整体核对。<br>两者都只读不写，不会登记为备份，也不会放行清理。</p>导入到当前存储：按同键取较新的规则合并进当前记录，不覆盖更新的本地记录；无法确认归属的番剧分集会被跳过。<br>导入到冷库（在“冷库与存储”组）：只写进一个冷库，不合并到当前记录，用来单独保存一份外部备份。<br>同步官方历史：按“记录与保留”里的同步页数读取官方历史页并合并到本地，不会删除本地已有记录；离开历史页时该操作无效。</p>
                            <label class="bvh-setting-row"><span>导出范围 <small title="只导出所选类型的记录。只导出油猴存储：跳过已归档进冷库的记录，适合只想备份热层的情况。范围外的记录不会被登记为已备份，清理时也不会被删除。">ⓘ</small></span><select data-backup-scope><option value="all">全部记录</option><option value="video">只要视频</option><option value="bangumi">只要番剧</option><option value="live">只要直播</option><option value="collection">只要合集</option><option value="gm">只导出油猴存储</option></select></label>
                            <label class="bvh-setting-row"><span>时间范围 <small title="留空表示不限。只导出在该时间段内有观看记录的条目；合集按分集的最早/最晚时间判断。">ⓘ</small></span><span class="bvh-setting-date-range"><input type="date" data-backup-since aria-label="导出起始日期"><input type="date" data-backup-until aria-label="导出结束日期"></span></label>
                            <div class="bvh-setting-row"><span>默认保存目录 <small title="选定一个目录后，之后每次导出都直接写进这里，不再弹保存对话框；目录授权只保存在本机浏览器，不会上传。">ⓘ</small></span><span class="bvh-backup-dir"><b data-backup-dir-name>未设置</b><button type="button" data-backup-dir-pick>选择目录</button><button type="button" data-backup-dir-clear>清除</button></span></div>
                            <p class="bvh-setting-note" data-backup-dir-note>设置默认目录后，导出会自动写进该目录，写入完成（close() 返回）才算成功并自动登记，不再需要你点确认；目录被系统收回权限时会自动退回系统保存对话框。清除后恢复成“每次选择保存位置”。</p>
                            <div class="bvh-backup-state">
                                <p class="bvh-setting-note">保存方式按浏览器能力自动选择：①系统保存对话框（写入完成才返回成功）；②GM_download（下载完成回调才算成功，首次会问是否允许下载）；③普通下载（脚本拿不到结果，只能由你点“我已确认文件已保存”）。前两种成功即自动登记。</p>
                                <p class="bvh-setting-note" data-backup-state-text>还没有已确认保存的备份。清理过期记录前需要先完成一次。</p>
                                <div class="bvh-cold-management" data-backup-pending hidden>
                                    <button type="button" data-backup-picker>用系统对话框另存（成功后自动登记）</button>
                                    <button type="button" data-backup-confirm>我已在下载列表确认过文件</button>
                                    <button type="button" data-backup-cancel>取消这次备份</button>
                                </div>
                                <p class="bvh-setting-note" data-backup-pending-buttons hidden>三个按钮的区别：①“用系统对话框另存”＝重新弹一次保存对话框把这份备份写到指定位置，写入完成即自动登记，适合第一次被浏览器拦下的情况；②“我已在下载列表确认过文件”＝仅表示你亲眼确认过文件已落盘，由你为这次保存背书，脚本不会去写盘；③“取消这次备份”＝丢弃这份待确认内容，什么都不登记。</p>
                                <p class="bvh-setting-note" data-backup-pending-hint hidden></p>
                            </div>
                        </div>
                        <div class="bvh-setting-group" id="bvh-group-maint"><h4>维护工具</h4>
                            <p class="bvh-setting-note bvh-danger-note">⚠ 本组包含会改写、合并或删除记录的操作，其中“清空全部记录”不可恢复；开始前建议先完成一次已确认备份。四个结构维护操作原本只在油猴菜单里，现在也放在这里，执行结果会显示在下方并写入运行日志。</p>
                            <div class="bvh-cold-management">
                                <button type="button" class="bvh-danger" data-maint="reset-counts">⚠ 重置所有观看次数为 1</button>
                                <button type="button" class="bvh-danger" data-maint="merge-ep">⚠ 归并单集到整季</button>
                                <button type="button" data-maint="repair-identity">修复分集身份与完整键</button>
                                <button type="button" class="bvh-danger" data-maint="migrate">⚠ 迁移到合集容器</button>
                                <button type="button" data-maint="reconcile-titles">对齐同合集容器标题</button>
                            </div>
                            <p class="bvh-setting-note">重置所有观看次数：把每条记录改回 1 次，快照与进度保留。<br>归并单集到整季：把散落的 ep 记录并进所属 ss 季，合并后单集键消失。<br>修复分集身份：按本地数据重新推断分集归属与完整键。<br>迁移到合集容器：把旧扁平记录迁成合集结构，未确认备份时会直接中止。<br>对齐同合集容器标题：跨 BV 合集本来是一 BV 一个容器，这里按 collectionKey 分组，用“合集级名称”统一那些标题其实等于自身分集视频名的容器；只改标题，不动观看数据与快照，判定不确定时保持原值。</p>
                            <h5>清理</h5>
                            <div class="bvh-cold-management">
                                <button type="button" class="bvh-danger" data-maint="clean-expire">⚠ 清理已备份过期记录</button>
                                <button type="button" data-maint="clean-short">清理短观看快照</button>
                                <button type="button" class="bvh-danger" data-maint="delete-all">⚠ 清空全部记录</button>
                            </div>
                            <p class="bvh-setting-note">⚠ 清理已备份过期：只删已确认备份且超过过期天数的记录，删除前两次确认，不可撤销。<br>清理短观看：删掉播放位置低于阈值且超过保留天数的快照，原来只在保存设置时自动执行，这里可以手动触发。<br>⚠ 清空全部：删除所有记录，不可恢复，需要二次确认。</p>
                            <p class="bvh-setting-note" data-maint-status aria-live="polite"></p>
                        </div>
                        <div class="bvh-setting-group" id="bvh-group-log"><h4>运行日志</h4>
                            <p class="bvh-setting-note">每次失败都会带错误码记进这里，最多保留最近 50 条，不占用存储预算。出问题时点“复制全部”把内容发出来，就能定位到具体是哪一步、哪条记录失败。</p>
                            <div class="bvh-cold-management">
                                <button type="button" data-error-copy>复制全部</button>
                                <button type="button" data-error-clear>清空日志</button>
                            </div>
                            <p class="bvh-setting-note" data-error-summary aria-live="polite">最近没有失败记录。</p>
                            <div class="bvh-error-list" data-error-list></div>
                        </div>
                        <div class="bvh-setting-group" id="bvh-group-dev"><h4>开发者模式</h4>
                            <p class="bvh-setting-note bvh-danger-note">☠ 高风险 · 仅供调试。打开后，在历史页或冷库搜索结果里右键任一记录，菜单会多出“写回原始数据”：它把这条记录的本地 JSON 直接摊开给你改，<b>保存就整条覆盖</b>，不合并、不做业务校验、也不再弹二次确认。改坏的数据只能靠本组的“撤销最近一次写回”或你自己导出的备份找回。热层与冷库都生效。</p>
                            <div class="bvh-cold-management">
                                <button type="button" class="bvh-danger" data-dev="enable">☠ 开启开发者模式（三步确认）</button>
                                <button type="button" data-dev="disable">关闭开发者模式</button>
                                <button type="button" data-dev="undo">撤销最近一次写回</button>
                            </div>
                            <p class="bvh-setting-note">每次写回前会自动留一份原值，本机最多保留最近 10 份；撤销只还原最近那一次，且不区分热层/冷库。写回的数据仍会经过记录结构归一化，未识别的字段会被丢弃。</p>
                            <p class="bvh-setting-note" data-dev-status aria-live="polite"></p>
                        </div>
                    </div>
                    <footer class="bvh-settings-footer"><button type="button" data-cancel>取消</button><button type="button" data-save>保存设置</button></footer>
                    <div class="bvh-settings-busy" data-settings-busy hidden>
                        <span class="bvh-settings-spinner" aria-hidden="true"></span>
                        <p data-settings-busy-text aria-live="polite"></p>
                    </div>
                </section>`;
        document.body.appendChild(overlay);
        overlay.addEventListener('click', e => {
            if (e.target === overlay || e.target.closest('[data-close], [data-cancel]')) {
                if (overlay._bvhTask === 'save') return;
                // 关窗前收起“按钮高度”的面板预览，避免面板留在被提上层的位置。
                endHistoryPanelPreview(overlay._bvhHpPreview || null);
                overlay._bvhHpPreview = null;
                applyColorTheme(readColorTheme());
                overlay.style.display = 'none';
                const tooltip = document.getElementById('bvh-setting-tooltip');
                if (tooltip) tooltip.hidden = true;
            }
        });
        // 保存按钮：如果用户把归档年龄拖到 0，先在设置窗口内走完三步确认，再进入真正的保存流程。
        // 确认放在 run 之前，是因为 run 会挂上全屏忙碌遮罩并锁住所有控件，面板就没法点了。
        overlay.querySelector('[data-save]').addEventListener('click', async () => {
            const ageInput = overlay.querySelector('#bvh-setting-cold-age');
            const requestedColdAge = StorageRouter.isPrimaryMode() ? 0 : Number(ageInput?.value);
            if (requestedColdAge === 0 && !CONFIG.COLD_PRIMARY_MODE) {
                const status = overlay.querySelector('[data-cold-status]');
                let preview;
                try { preview = await StorageRouter.previewPrimaryEnable(); }
                catch (error) {
                    if (status) status.textContent = `无法开始迁移，未做任何改动：${error.message}`;
                    return;
                }
                if (!preview.ok) {
                    if (status) status.textContent = preview.reason;
                    return;
                }
                const ok = await openTripleConfirm(overlay, {
                    title: '启用 DB 主存模式（全部记录只写数据库）',
                    steps: [
                        {
                            heading: '第 1 步：这次要做什么',
                            lines: [
                                `会把当前 ${preview.total} 条记录汇总成一个 IndexedDB 主库（油猴存储里 ${preview.gmCount} 条、已有 ${preview.coldCount} 个冷库里 ${Math.max(0, preview.total - preview.gmCount)} 条量级）。`,
                                '每一条都会写进数据库后再读回来逐字比对；只要有一条对不上，迁移就中止，油猴存储里的原记录一条都不会删。',
                                preview.queued
                                    ? `!还有 ${preview.queued} 条写入正在等待落盘，它们会先并入再迁移；迁移期间请勿关闭页面。`
                                    : '迁移期间请勿关闭页面；整个过程不联网、不上传。',
                                '核验全部通过后，脚本才会启用主存模式，并把油猴存储里的记录副本删掉。'
                            ],
                            confirm: '我看明白了，继续'
                        },
                        {
                            heading: '第 2 步：启用之后会变成什么样',
                            lines: [
                                '历史面板改为从数据库读取，看到的内容不变（同样的记录、同样的次数和快照）。',
                                '!归档年龄、自动归档周期、自动归档、立即归档会置灰：主存模式下记录本来就直接写在数据库里，没有“热层要搬进冷库”这回事。',
                                '!“只导出油猴存储”这个范围会不可选（热层已没有记录）；“导出热层 CSV”与“导出全部 CSV”内容相同，前者置灰。',
                                '!完整备份只读取这个主存库；其它旧的冷库副本不再参与完整备份，需要时请单独导出或先清理。',
                                '!以后想回到油猴存储：用下面的“退出主存模式”。退出后旧记录整份留在冷库、热层从零开始，历史面板要“查冷库”才看得到它们——这和迁移前的热层/冷库分布并不相同。',
                                '长期记录过期清理仍然可用，只是删的是数据库里的记录；删除前依旧要求已确认备份。'
                            ],
                            confirm: '这些后果我接受，继续'
                        },
                        {
                            heading: '第 3 步：最后确认',
                            lines: [
                                `即将执行：写入主库并逐条核验 ${preview.total} 条记录 → 启用 DB 主存模式 → 删除油猴存储里的旧副本。`,
                                '!迁移失败时脚本会保留原存储模式与全部原记录，并在设置页写明失败原因。',
                                '确认后开始执行，期间不要刷新或关闭这个页面。'
                            ],
                            confirm: '确认迁移并启用 DB 主存模式'
                        }
                    ]
                });
                if (!ok) {
                    // 取消时把滑块退回到原来的有效值，避免界面继续显示 0 造成误解。
                    if (ageInput) {
                        ageInput.value = String(Math.max(1, Number(CONFIG.COLD_ARCHIVE_AGE_DAY) || 30));
                        ageInput.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                    if (status) status.textContent = '已取消启用 DB 主存模式，存储模式与全部记录保持原样。';
                    return;
                }
            }
            SettingsOperations.run(overlay, 'save', async function saveSettings() {
                const get = id => Number(overlay.querySelector(`#${id}`).value);
                const requestedColdAge = StorageRouter.isPrimaryMode() ? 0 : get('bvh-setting-cold-age');
                if (requestedColdAge === 0 && !CONFIG.COLD_PRIMARY_MODE) {
                    const saveButton = overlay.querySelector('[data-save]');
                    const status = overlay.querySelector('[data-cold-status]');
                    saveButton.disabled = true;
                    if (status) status.textContent = '正在迁移并核验记录；完成前请勿关闭此页面。';
                    try {
                        const result = await StorageRouter.enablePrimaryMode();
                        if (status) status.textContent = `DB 主存模式已启用：${result.count} 条记录已迁移并核验。`;
                        const ageControl = overlay.querySelector('#bvh-setting-cold-age');
                        if (ageControl) ageControl.disabled = true;
                        const intervalControl = overlay.querySelector('#bvh-setting-cold-interval');
                        if (intervalControl) intervalControl.disabled = true;
                        const autoArchiveControl = overlay.querySelector('[data-cold-auto]');
                        if (autoArchiveControl) autoArchiveControl.disabled = true;
                        // 迁移成功后，界面立刻按主存模式重新置灰，不必等再次打开设置窗口。
                        SettingsOperations.sync(overlay);
                        if (status) status.textContent = `DB 主存模式已启用：${result.count} 条记录已迁移并核验；归档相关设置已置灰，需要回到油猴存储请点“退出主存模式”。`;
                    } catch (error) {
                        if (status) status.textContent = `迁移未完成，原存储模式与源记录保留：${error.message}`;
                        alert(`DB 主存迁移失败，GM 中的原记录已保留：${error.message}`);
                        return;
                    }
                }
                CONFIG.CONTINUOUS_DEDUP_MODE = overlay.querySelector('#bvh-setting-dedup-mode').value;
                CONFIG.CONTINUOUS_GAP_MIN = Math.max(1, Math.min(180, Math.round(get('bvh-setting-gap'))));
                CONFIG.CONTINUOUS_PROGRESS_DELTA = get('bvh-setting-progress');
                CONFIG.EXPIRE_DAY = get('bvh-setting-expire');
                CONFIG.EXPIRE_MS = CONFIG.EXPIRE_DAY * 86400000;
                CONFIG.HISTORY_SYNC_PAGES = get('bvh-setting-pages');
                CONFIG.RECENT_SNAPSHOT_COUNT = get('bvh-setting-recent');
                CONFIG.RECENT_SNAPSHOT_PLAYER_QUOTA = get('bvh-setting-quota') / 100;
                CONFIG.SHORT_WATCH_MAX_POS_SEC = get('bvh-setting-short');
                CONFIG.SHORT_WATCH_EXPIRE_DAY = get('bvh-setting-retention');
                CONFIG.COLD_ARCHIVE_AGE_DAY = StorageRouter.isPrimaryMode() ? 0 : Math.max(1, requestedColdAge);
                CONFIG.COLD_ARCHIVE_INTERVAL_DAY = Math.max(1, Math.min(90, get('bvh-setting-cold-interval')));
                CONFIG.COLD_ARCHIVE_ENABLED = overlay.querySelector('[data-cold-auto]')?.checked === true;
                CONFIG.COLD_SEARCH_AUTO = overlay.querySelector('[data-cold-search-auto]')?.checked === true;
                CONFIG.COVER_RECORD = overlay.querySelector('[data-cover-record]')?.checked === true;
                CONFIG.COVER_SHOW = overlay.querySelector('[data-cover-show]')?.checked === true;
                // 延迟删除必须晚于归档年龄，否则等于回到“归档即删”。
                CONFIG.COLD_HOT_RETAIN_DAY = Math.max(CONFIG.COLD_ARCHIVE_AGE_DAY, Math.max(0, Math.min(365, Math.round(get('bvh-setting-hot-retain')))));
                CONFIG.UI_FONT_SIZE = Number(overlay.querySelector('#bvh-setting-font-size').value);
                const themeState = readColorThemeState();
                const drafts = overlay._bvhThemeDrafts || themeState.themes;
                const activePreset = THEME_PRESETS.includes(overlay._bvhThemeActivePreset) ? overlay._bvhThemeActivePreset : themeState.activePreset;
                const savedThemes = Object.fromEntries(THEME_PRESETS.map(preset => [preset, cloneColorTheme(drafts[preset] || themeState.themes[preset])]));
                GM_setValue(COLOR_THEME_SETTINGS_KEY, { version: 3, activePreset, themes: savedThemes });
                // 同步写页面镜像，保证下次（哪怕是扩展刚唤醒）首屏就能直接上色。
                writeColorThemeMirror({ version: 3, activePreset, themes: savedThemes });
                const chosenTheme = { ...COLOR_THEMES[activePreset], ...savedThemes[activePreset], preset: activePreset, basePreset: activePreset, mode: activePreset === 'dark' ? 'dark' : 'light' };
                applyColorTheme(chosenTheme);
                document.documentElement.style.setProperty('--bvh-ui-font-size', `${CONFIG.UI_FONT_SIZE}px`);
                overlay.querySelector('.bvh-settings-dialog').style.setProperty('--bvh-setting-font-size', `${CONFIG.UI_FONT_SIZE}px`);
                const now = Date.now();
                RecordStore.set(CONTINUOUS_GAP_SETTINGS_KEY, { minutes: CONFIG.CONTINUOUS_GAP_MIN, updatedAt: now });
                RecordStore.set(CONTINUOUS_PROGRESS_SETTINGS_KEY, { delta: CONFIG.CONTINUOUS_PROGRESS_DELTA, updatedAt: now });
                RecordStore.set(CONTINUOUS_MODE_SETTINGS_KEY, { mode: CONFIG.CONTINUOUS_DEDUP_MODE, updatedAt: now });
                RecordStore.set(EXPIRE_SETTINGS_KEY, { days: CONFIG.EXPIRE_DAY, updatedAt: now });
                RecordStore.set(HISTORY_SYNC_SETTINGS_KEY, { pages: CONFIG.HISTORY_SYNC_PAGES, updatedAt: now });
                RecordStore.set(RECENT_SNAPSHOT_SETTINGS_KEY, { count: CONFIG.RECENT_SNAPSHOT_COUNT, updatedAt: now });
                RecordStore.set(RECENT_SNAPSHOT_QUOTA_SETTINGS_KEY, { quota: CONFIG.RECENT_SNAPSHOT_PLAYER_QUOTA, updatedAt: now });
                RecordStore.set(SHORT_WATCH_SETTINGS_KEY, { seconds: CONFIG.SHORT_WATCH_MAX_POS_SEC, days: CONFIG.SHORT_WATCH_EXPIRE_DAY, updatedAt: now });
                GM_setValue(COLD_ARCHIVE_SETTINGS_KEY, {
                    ...(GM_getValue(COLD_ARCHIVE_SETTINGS_KEY, {}) || {}),
                    ageDays: CONFIG.COLD_ARCHIVE_AGE_DAY,
                    intervalDays: CONFIG.COLD_ARCHIVE_INTERVAL_DAY,
                    enabled: CONFIG.COLD_ARCHIVE_ENABLED,
                    searchAuto: CONFIG.COLD_SEARCH_AUTO,
                    hotRetainDays: CONFIG.COLD_HOT_RETAIN_DAY,
                    updatedAt: now
                });
                GM_setValue(COVER_SETTINGS_KEY, { record: CONFIG.COVER_RECORD, show: CONFIG.COVER_SHOW, updatedAt: now });
                // 开关状态变了就清掉"这个键取不到封面"的记忆，允许重新试一次。
                CoverService.resetFailures();
                if (HistoryViewIndex._index) HistoryViewIndex._rebuild(HistoryViewIndex._index.itemsByKey, true);
                updateCleanupButtonLabels();
                refreshOpenHistoryLists();
                StorageApi.cleanShortWatchRecords();
                overlay.style.display = 'none';
                const tooltip = document.getElementById('bvh-setting-tooltip');
                if (tooltip) tooltip.hidden = true;
            }).catch(error => alert(`保存设置失败：${error.message}`));
        });
        return overlay;
    }

    function openSettingsWindow() {
        // 打开前先按已存配色回刷一次根节点变量：启动首读偶发没读到油猴存储时根节点会落在默认粉，
        // 预览卡片是局部变量不受影响，容易出现“选的蓝、外壳还是粉”。这里兜底对齐，不必靠手动刷新。
        applyColorTheme(readColorTheme());
        const overlay = document.getElementById('bvh-settings-overlay') || createSettingsWindow();
        overlay.style.display = 'flex';
        if (overlay._bvhTask || overlay._bvhScanning) { SettingsOperations.sync(overlay); return; }
        refreshSettingsWindow(overlay);
    }

    function refreshSettingsWindow(overlay) {
        // 重新刷新窗口前先收起上一次的面板预览，避免旧状态（提上层/临时位置）残留。
        endHistoryPanelPreview(overlay._bvhHpPreview || null);
        overlay._bvhHpPreview = null;
        const values = {
            'bvh-setting-dedup-mode': CONFIG.CONTINUOUS_DEDUP_MODE,
            'bvh-setting-gap': CONFIG.CONTINUOUS_GAP_MIN,
            'bvh-setting-progress': CONFIG.CONTINUOUS_PROGRESS_DELTA,
            'bvh-setting-expire': CONFIG.EXPIRE_DAY,
            'bvh-setting-pages': CONFIG.HISTORY_SYNC_PAGES,
            'bvh-setting-recent': CONFIG.RECENT_SNAPSHOT_COUNT,
            'bvh-setting-quota': Math.round(CONFIG.RECENT_SNAPSHOT_PLAYER_QUOTA * 100),
            'bvh-setting-short': CONFIG.SHORT_WATCH_MAX_POS_SEC,
            'bvh-setting-retention': CONFIG.SHORT_WATCH_EXPIRE_DAY,
            'bvh-setting-cold-age': CONFIG.COLD_ARCHIVE_AGE_DAY,
            'bvh-setting-cold-interval': CONFIG.COLD_ARCHIVE_INTERVAL_DAY,
            'bvh-setting-hot-retain': CONFIG.COLD_HOT_RETAIN_DAY,
            'bvh-setting-font-size': CONFIG.UI_FONT_SIZE,
            'bvh-setting-hp-actions-height': readHpActionsHeight()
        };
        const dialog = overlay.querySelector('.bvh-settings-dialog');
        document.documentElement.style.setProperty('--bvh-ui-font-size', `${CONFIG.UI_FONT_SIZE}px`);
        dialog.style.setProperty('--bvh-setting-font-size', `${CONFIG.UI_FONT_SIZE}px`);
        const initialThemeState = readColorThemeState();
        overlay._bvhThemeDrafts = Object.fromEntries(THEME_PRESETS.map(preset => [preset, { ...initialThemeState.themes[preset] }]));
        const initialTheme = { ...overlay._bvhThemeDrafts[initialThemeState.activePreset] };
        const syncThemeControls = theme => {
            const preset = THEME_PRESETS.includes(theme?.preset) ? theme.preset : (THEME_PRESETS.includes(theme?.basePreset) ? theme.basePreset : 'pink');
            const normalizedTheme = {
                ...COLOR_THEMES[preset],
                ...cloneColorTheme(theme),
                preset,
                basePreset: preset,
                mode: preset === 'dark' ? 'dark' : 'light'
            };
            overlay._bvhThemeDrafts[preset] = normalizedTheme;
            overlay._bvhThemeDraft = normalizedTheme;
            overlay._bvhThemeActivePreset = preset;
            const colors = applyColorThemePreview(normalizedTheme, overlay.querySelector('#bvh-theme-preview'));
            overlay.querySelectorAll('[data-theme-color]').forEach(input => { input.value = colors[input.dataset.themeColor]; });
            overlay.querySelectorAll('[data-theme-preset]').forEach(button => button.classList.toggle('is-active', button.dataset.themePreset === preset));
            overlay.querySelectorAll('[data-theme-option]').forEach(option => option.classList.toggle('is-active', option.dataset.themeOption === preset));
            overlay.querySelectorAll('[data-theme-reset-preset]').forEach(button => button.classList.toggle('is-active', button.dataset.themeResetPreset === preset));
            updateThemeContrast(colors);
        };
        const updateThemeContrast = colors => {
            const lowContrast = themeContrastRatio(colors.settingsText, colors.panel) < 4.5
                || themeContrastRatio(colors.recordText, colors.panel) < 4.5
                || themeContrastRatio(colors.recordText, colors.card) < 4.5
                || themeContrastRatio(colors.muted, colors.panel) < 3
                || themeContrastRatio(colors.muted, colors.card) < 3;
            overlay.querySelector('#bvh-theme-contrast').hidden = !lowContrast;
        };
        const scheduleThemeSampleUpdate = () => {
            if (overlay._bvhThemePreviewRaf) return;
            overlay._bvhThemePreviewRaf = window.requestAnimationFrame(() => {
                overlay._bvhThemePreviewRaf = 0;
                const current = overlay._bvhThemeDraft;
                if (!current) return;
                const colors = applyColorThemePreview(current, overlay.querySelector('#bvh-theme-preview'));
                if (overlay._bvhThemeContrastPending) {
                    overlay._bvhThemeContrastPending = false;
                    updateThemeContrast(colors);
                }
            });
        };
        syncThemeControls(initialTheme);
        overlay.querySelectorAll('[data-theme-preset]').forEach(button => {
            if (button.dataset.bvhThemeBound) return;
            button.dataset.bvhThemeBound = 'true';
            button.addEventListener('click', () => {
                const selected = button.dataset.themePreset;
                const theme = overlay._bvhThemeDrafts[selected] || { ...COLOR_THEMES[selected], preset: selected, basePreset: selected, mode: selected === 'dark' ? 'dark' : 'light' };
                syncThemeControls(theme);
            });
        });
        overlay.querySelectorAll('[data-theme-color]').forEach(input => {
            if (input.dataset.bvhThemeBound) return;
            input.dataset.bvhThemeBound = 'true';
            input.addEventListener('input', () => {
                const current = overlay._bvhThemeDraft || COLOR_THEMES.pink;
                const preset = THEME_PRESETS.includes(current.preset) ? current.preset : 'pink';
                const theme = { ...current, preset, basePreset: preset, [input.dataset.themeColor]: input.value };
                overlay._bvhThemeDrafts[preset] = theme;
                overlay._bvhThemeDraft = theme;
                overlay._bvhThemeActivePreset = preset;
                scheduleThemeSampleUpdate();
            });
            input.addEventListener('change', () => {
                overlay._bvhThemeContrastPending = true;
                scheduleThemeSampleUpdate();
            });
        });
        overlay.querySelectorAll('[data-theme-reset-preset]').forEach(button => {
            if (button.dataset.bvhThemeBound) return;
            button.dataset.bvhThemeBound = 'true';
            button.addEventListener('click', () => {
                const preset = button.dataset.themeResetPreset;
                const theme = { ...COLOR_THEMES[preset], preset, basePreset: preset, mode: preset === 'dark' ? 'dark' : 'light' };
                syncThemeControls(theme);
            });
        });
        const contrastFixButton = overlay.querySelector('#bvh-theme-contrast button');
        if (contrastFixButton && !contrastFixButton.dataset.bvhThemeBound) {
            contrastFixButton.dataset.bvhThemeBound = 'true';
            contrastFixButton.addEventListener('click', () => {
                const current = overlay._bvhThemeDraft || COLOR_THEMES.pink;
                const colors = cloneColorTheme(current);
                const settingsReadable = bestThemeTextColor([colors.panel]);
                const recordReadable = bestThemeTextColor([colors.panel, colors.card]);
                const theme = { ...current, settingsText: settingsReadable, recordText: recordReadable, muted: recordReadable };
                syncThemeControls(theme);
            });
        }
        let settingTooltip = document.getElementById('bvh-setting-tooltip');
        if (!settingTooltip) {
            settingTooltip = document.createElement('div');
            settingTooltip.id = 'bvh-setting-tooltip';
            settingTooltip.className = 'bvh-settings-intro bvh-setting-tooltip';
            settingTooltip.setAttribute('role', 'tooltip');
            settingTooltip.hidden = true;
            settingTooltip.innerHTML = '<div class="bvh-settings-intro-mark">i</div><div><strong>设置说明</strong><p></p></div>';
            document.body.appendChild(settingTooltip);
        }
        const tooltipText = settingTooltip.querySelector('p');
        overlay.querySelectorAll('.bvh-setting-row small[title]').forEach(help => {
            if (help.dataset.bvhTooltipBound) return;
            help.dataset.bvhTooltipBound = 'true';
            help.tabIndex = 0;
            help.setAttribute('role', 'button');
            const description = help.title;
            help.removeAttribute('title');
            const showTooltip = () => {
                tooltipText.textContent = description;
                settingTooltip.hidden = false;
                const rect = help.getBoundingClientRect();
                const width = Math.min(440, window.innerWidth - 32);
                const left = Math.max(16, Math.min(window.innerWidth - width - 16, rect.left));
                const top = rect.bottom + settingTooltip.offsetHeight <= window.innerHeight - 12
                    ? rect.bottom + 8 : Math.max(12, rect.top - settingTooltip.offsetHeight - 8);
                settingTooltip.style.left = `${left}px`;
                settingTooltip.style.top = `${top}px`;
            };
            help.addEventListener('mouseenter', showTooltip);
            help.addEventListener('focus', showTooltip);
            help.setAttribute('aria-describedby', 'bvh-setting-tooltip');
            help.addEventListener('mouseleave', e => {
                if (!settingTooltip.contains(e.relatedTarget)) settingTooltip.hidden = true;
            });
            help.addEventListener('blur', () => { settingTooltip.hidden = true; });
        });
        SettingsOperations.bind(settingTooltip, 'mouseleave', () => { settingTooltip.hidden = true; });
        const coldEnabledControl = overlay.querySelector('[data-cold-auto]');
        if (coldEnabledControl) coldEnabledControl.checked = CONFIG.COLD_ARCHIVE_ENABLED;
        const coldSearchAutoControl = overlay.querySelector('[data-cold-search-auto]');
        if (coldSearchAutoControl) coldSearchAutoControl.checked = CONFIG.COLD_SEARCH_AUTO;
        // 封面开关（5.16.0）回填当前状态；没存过就是关。
        const coverRecordControl = overlay.querySelector('[data-cover-record]');
        if (coverRecordControl) coverRecordControl.checked = CONFIG.COVER_RECORD === true;
        const coverShowControl = overlay.querySelector('[data-cover-show]');
        if (coverShowControl) coverShowControl.checked = CONFIG.COVER_SHOW === true;
        const refreshColdDatabaseInfo = async (afterOperation = false) => {
            const button = overlay.querySelector('[data-cold-refresh]');
            const list = overlay.querySelector('[data-cold-databases]');
            if (!list || overlay._bvhScanning || (overlay._bvhTask && !afterOperation)) return;
            overlay._bvhScanning = true;
            SettingsOperations.sync(overlay);
            if (button) button.disabled = true;
            list.textContent = '正在扫描并读取冷库信息…';
            const primaryId = GMNative.getValue(COLD_PRIMARY_DB_KEY, '');
            try {
                const databases = await ColdArchiveStore.reconcileDirectory();
                list.replaceChildren();
                if (!databases.length) {
                    list.textContent = '没有发现冷库数据库。';
                    return;
                }
                const formatDate = value => Number(value) > 0 ? new Date(Number(value)).toLocaleString() : '未知';
                for (const meta of databases) {
                    const item = document.createElement('div');
                    item.className = 'bvh-cold-database';
                    const title = document.createElement('strong');
                    title.textContent = `${meta.name}${meta.id === primaryId ? ' · 主存库' : ''}`;
                    item.appendChild(title);
                    const idLine = document.createElement('small');
                    idLine.textContent = `ID：${meta.id}`;
                    item.appendChild(idLine);
                    let recordCount = Number(meta.count) || 0;
                    let readError = '';
                    if (!meta.unavailable) {
                        let db;
                        try {
                            db = await ColdArchiveStore._open(meta);
                            recordCount = await new Promise((resolve, reject) => {
                                const request = db.transaction(ColdArchiveStore.RECORDS_STORE, 'readonly').objectStore(ColdArchiveStore.RECORDS_STORE).count();
                                request.onsuccess = () => resolve(Number(request.result) || 0);
                                request.onerror = () => reject(request.error || new Error('读取记录数失败'));
                            });
                        } catch (error) {
                            readError = error?.message || String(error);
                        } finally { db?.close(); }
                    }
                    const state = meta.unavailable ? `不可用：${meta.unavailableReason || '数据库无法打开'}`
                        : readError ? `读取失败：${readError}`
                            : meta.metadataMissing ? '可用；已识别，元信息缺失，将按现有数据库复用' : '可用';
                    const range = Number(meta.minTs) || Number(meta.maxTs)
                        ? `${formatDate(meta.minTs)} 至 ${formatDate(meta.maxTs)}` : '无记录时间范围';
                    const details = document.createElement('small');
                    details.textContent = `状态：${state}；记录：${meta.unavailable || readError ? `目录记载 ${recordCount} 条` : `${recordCount} 条`}；创建：${formatDate(meta.createdAt)}；最近归档：${formatDate(meta.archivedAt)}；记录时间：${range}`;
                    item.appendChild(details);
                    if (meta.unavailable && meta.databaseMissing && meta.id !== primaryId
                        && meta.id !== StorageRouter._activeId && location.hostname === 'www.bilibili.com'
                        && location.protocol === 'https:' && typeof indexedDB.databases === 'function') {
                        const removeButton = document.createElement('button');
                        removeButton.type = 'button';
                        removeButton.textContent = '移除失联旧库登记';
                        removeButton.title = '只移除油猴中的目录登记，不删除数据库记录';
                        removeButton.addEventListener('click', () => SettingsOperations.run(overlay, 'remove-registration', async () => {
                            if (!confirm(`⚠ 注意：确认移除失联旧库“${meta.name}”的登记吗？\n\n目录原记载 ${Number(meta.count) || 0} 条记录。此操作只移除油猴目录项，不删除实际数据库内容；数据库已被确认不存在，之后脚本无法再从此登记定位其数据，完整备份也不再等待这个旧库。`)) return;
                            removeButton.disabled = true;
                            try {
                                await ColdArchiveStore.removeMissingDatabaseRegistration(meta.id);
                                await refreshColdDatabaseInfo(true);
                            } catch (error) {
                                removeButton.disabled = false;
                                alert(`移除旧库登记失败：${error.message}`);
                            }
                        }));
                        item.appendChild(removeButton);
                    }
                    list.appendChild(item);
                    if (item.querySelector('button')) SettingsOperations.sync(overlay);
                }
                if (typeof indexedDB.databases !== 'function') {
                    const note = document.createElement('small');
                    note.textContent = '当前浏览器不支持枚举全部数据库；以上信息来自脚本已登记的数据库。';
                    list.appendChild(note);
                }
            } catch (error) {
                list.textContent = `数据库扫描失败：${error?.message || error}`;
            } finally {
                overlay._bvhScanning = false;
                SettingsOperations.sync(overlay);
            }
        };
        const refreshColdButton = overlay.querySelector('[data-cold-refresh]');
        SettingsOperations.bind(refreshColdButton, 'click', () => refreshColdDatabaseInfo());
        const coldAgeControl = overlay.querySelector('#bvh-setting-cold-age');
        if (coldAgeControl && CONFIG.COLD_PRIMARY_MODE) {
            coldAgeControl.disabled = true;
            coldAgeControl.title = 'DB 主存模式已启用：需要回到油猴存储时，请点下面的“退出主存模式”。';
            if (coldEnabledControl) coldEnabledControl.disabled = true;
            const coldIntervalControl = overlay.querySelector('#bvh-setting-cold-interval');
            if (coldIntervalControl) coldIntervalControl.disabled = true;
            const hotRetainControl = overlay.querySelector('#bvh-setting-hot-retain');
            if (hotRetainControl) hotRetainControl.disabled = true;
            const status = overlay.querySelector('[data-cold-status]');
            if (status) status.textContent = 'DB 主存模式已启用；新记录直接写入 IndexedDB，需要回到油猴存储请点“退出主存模式”。';
        }
        // 删除空白冷库：删的是整个数据库，虽然“空”是前提，也要走三步确认，避免误点。
        SettingsOperations.bind(overlay.querySelector('[data-cold-delete-empty]'), 'click', async () => {
            const status = overlay.querySelector('[data-cold-status]');
            if (overlay._bvhTask || overlay._bvhConfirming) return;
            overlay._bvhConfirming = true;
            let answer;
            try {
                answer = await openTripleConfirm(overlay, {
                    title: '删除空白冷库（记录数为 0 的数据库）',
                    steps: [
                        {
                            heading: '第 1 步：这次要做什么',
                            lines: [
                                '扫描脚本已登记的全部冷库，把实际记录数为 0 的数据库整个删除，并从油猴里的冷库目录里去掉。',
                                '判断标准是数据库里真实读取到的条数，不看目录上写的数字。',
                                '当前主库、正在使用的库、以及打不开（失联）的库会被跳过，不会删。'
                            ],
                            confirm: '我看明白了，继续'
                        },
                        {
                            heading: '第 2 步：会失去什么',
                            lines: [
                                '!数据库一旦删除就无法恢复，脚本也不会为它保留副本。',
                                '!如果你以为某个库是空的、其实里面有你后来导进去的记录，这里的“空白”判断以实际条数为准——有条数就不会删。',
                                '!如果某个库正被其他 B 站页面占用，删除会被浏览器拦下并报 E4003，关掉其它页面再试。'
                            ],
                            confirm: '这些后果我接受，继续'
                        },
                        {
                            heading: '第 3 步：最后确认',
                            lines: [
                                '即将扫描全部已登记冷库并删除其中的空白库。',
                                '删除数量与保留数量写在下方冷库状态行，清单会同时刷新。'
                            ],
                            confirm: '确认删除空白冷库'
                        }
                    ]
                });
            } finally { overlay._bvhConfirming = false; }
            if (!answer) { if (status) status.textContent = '已取消，没有删除任何冷库。'; return; }
            SettingsOperations.run(overlay, 'delete-empty', async () => {
                try {
                    const result = await ColdArchiveStore.deleteEmptyDatabases();
                    if (status) status.textContent = result.removed.length
                        ? `已删除 ${result.removed.length} 个空白冷库；保留 ${result.remaining.length} 个有记录的冷库。`
                        : `没有空白冷库；当前保留 ${result.remaining.length} 个冷库。`;
                } catch (error) {
                    const text = `删除空白冷库失败：${error.message}`;
                    if (status) status.textContent = reportError('E4003', error.message, { where: 'deleteEmptyDatabases', silent: true }) || text;
                    alert(`${text}\n${reportError('E4003', error.message, { where: 'deleteEmptyDatabases' })}`);
                }
                await refreshColdDatabaseInfo(true);
            });
        });
        SettingsOperations.bind(overlay.querySelector('[data-cold-archive]'), 'click', () => SettingsOperations.run(overlay, 'archive', async () => {
            const ageDays = Number(overlay.querySelector('#bvh-setting-cold-age').value);
            if (!(ageDays > 0)) { alert('年龄为 0 时请点击“保存设置”，确认后再进入主存模式。'); return; }
            const retainDays = Math.max(ageDays, Number(overlay.querySelector('#bvh-setting-hot-retain')?.value) || 0);
            try { await ColdArchiveApi.archiveNow(ageDays, retainDays); }
            catch (error) { alert(`归档失败，热层记录已保留：${reportError('E4002', error.message, { where: 'archiveNow' })}`); }
            await refreshColdDatabaseInfo(true);
        }));
        const coldFile = overlay.querySelector('[data-cold-file]');
        // 退出主存模式：先把真实数字盘点出来，再连续确认三步，最后才动开关。
        SettingsOperations.bind(overlay.querySelector('[data-cold-exit-primary]'), 'click', async () => {
            const status = overlay.querySelector('[data-cold-status]');
            if (!StorageRouter.isPrimaryMode()) {
                if (status) status.textContent = '当前不在 DB 主存模式，不需要退出。';
                return;
            }
            let prep;
            try { prep = await StorageRouter.preparePrimaryExit(); }
            catch (error) {
                if (status) status.textContent = `退出前检查失败，未做任何改动：${error.message}`;
                return;
            }
            if (!prep.ok) {
                if (status) status.textContent = `本次不能退出，未做任何改动：${prep.reason}`;
                return;
            }
            if (prep.conflict.length) {
                if (status) {
                    status.textContent = `本次不能退出：GM 里有 ${prep.conflict.length} 条记录与冷库同名但内容不同` +
                        `（${prep.conflict.slice(0, 3).join('、')}${prep.conflict.length > 3 ? '…' : ''}）。` +
                        '为避免产生两份不一致的副本，请先导出完整备份并手动处理这些记录。';
                }
                return;
            }
            const ok = await openTripleConfirm(overlay, {
                title: '退出 DB 主存模式（当前库整体转为归档）',
                steps: [
                    {
                        heading: '第 1 步：这次要做什么',
                        lines: [
                            `当前主库「${prep.dbName}」里共有 ${prep.count} 条记录，会原样登记为一份普通冷库（归档库）。`,
                            '整个操作不复制、不合并、不改写任何一条记录，只改“存储模式”和“归档设置”这两处开关。',
                            prep.identical.length
                                ? `油猴存储里还留着 ${prep.identical.length} 条与冷库完全相同的旧副本，会在最后一步清掉，让热层真正从零开始。`
                                : '油猴存储里没有与冷库重复的副本，热层本身就是空的。',
                            prep.keepOnly.length
                                ? `另有 ${prep.keepOnly.length} 条记录只存在于油猴存储（冷库里没有），会原样保留在热层，不会丢。`
                                : '没有“只在油猴存储里”的记录。'
                        ],
                        confirm: '我看明白了，继续'
                    },
                    {
                        heading: '第 2 步：退出之后会变成什么样',
                        lines: [
                            '!历史面板会看起来“一条记录都没有”：旧记录全部在冷库里，要走搜索框的“查冷库”才看得到，这是正常现象，不是数据丢失。',
                            '!冷库里的记录不再按“长期记录过期天数”自动清理；清理只作用于油猴热层。想清理冷库要自己用“导入/导出”和备份确认流程处理。',
                            `!归档年龄会恢复成退出前的设置（${prep.ageDays} 天）；以后新观看先进热层，超过 ${prep.ageDays} 天再归档进这份库。`,
                            '!如果之后又想回到 DB 主存模式，把归档年龄设成 0 再走一遍三步确认即可；但那时热层里已经有新记录，会一起并入。',
                            '这项操作只影响存储位置，不影响记录内容；想留一份外部底稿，建议先导出完整备份。'
                        ],
                        confirm: '这些后果我接受，继续'
                    },
                    {
                        heading: '第 3 步：最后确认',
                        lines: [
                            `即将执行：把「${prep.dbName}」登记为归档库 → 关闭 DB 主存模式 → 清空油猴热层里 ${prep.identical.length} 条重复副本。`,
                            '!执行中途如果写入失败，脚本会停在主存模式并提示原因；已经改过的开关会回显在设置页，不会静默继续。',
                            '确认后马上生效，撤销的方式是把归档年龄重新设为 0 再迁移一次。'
                        ],
                        confirm: '确认退出主存模式'
                    }
                ]
            });
            if (!ok) {
                if (status) status.textContent = '已取消退出，存储模式与所有记录保持原样。';
                return;
            }
            try {
                const result = await SettingsOperations.run(overlay, 'exit-primary', async () => StorageRouter.disablePrimaryMode());
                // 归档年龄滑块同步到恢复值，避免界面上仍显示 0。
                const ageInput = overlay.querySelector('#bvh-setting-cold-age');
                if (ageInput) {
                    ageInput.value = String(result.ageDays);
                    ageInput.dispatchEvent(new Event('input', { bubbles: true }));
                }
                if (status) {
                    status.textContent = `已退出 DB 主存模式：${result.count} 条记录随「${result.dbName}」转为归档库，` +
                        `油猴热层清空 ${result.cleared} 条重复副本${result.kept ? `、保留 ${result.kept} 条只在热层的记录` : ''}；` +
                        `归档年龄恢复为 ${result.ageDays} 天。旧记录现在需要“查冷库”才能看到。`;
                }
                SettingsOperations.sync(overlay);
                await refreshColdDatabaseInfo(true);
            } catch (error) {
                if (status) status.textContent = `退出未完成，仍处于 DB 主存模式：${error.message}`;
            }
        });
        SettingsOperations.bind(overlay.querySelector('[data-cold-import]'), 'click', () => { if (!overlay._bvhTask) coldFile?.click(); });
        SettingsOperations.bind(coldFile, 'change', () => SettingsOperations.run(overlay, 'import', async () => {
            const file = coldFile.files?.[0];
            if (!file) return;
            try {
                const result = await ColdArchiveApi.importFile(file);
                overlay.querySelector('[data-cold-status]').textContent = `导入完成：${result.inserted} 条新增，${result.merged} 条合并。`;
            } catch (error) { alert(`冷库导入失败：${error.message}`); }
            finally { coldFile.value = ''; await refreshColdDatabaseInfo(true); }
        }));
        // ── 数据导入导出：范围选择、备份确认闸门、CSV 与导入入口 ──
        // 确认闸门的意义：只有确认文件确实保存后，才把记录登记为“已备份”，清理才敢删。
        const backupStateText = overlay.querySelector('[data-backup-state-text]');
        const pendingActions = overlay.querySelector('[data-backup-pending]');
        const pendingHint = overlay.querySelector('[data-backup-pending-hint]');
        const pendingButtonHelp = overlay.querySelector('[data-backup-pending-buttons]');
        const pickerButton = overlay.querySelector('[data-backup-picker]');

        // 三种保存方式对用户的含义不同，统一在这里翻译成人话，避免只显示内部标识。
        const backupMethodLabel = method => ({
            default_dir: '默认保存目录（已校验写入）',
            picker: '系统保存对话框（已校验写入）',
            gm_download: 'GM_download（下载完成已确认）',
            download: '手动确认下载'
        }[method] || '手动确认下载');

        const renderBackupState = () => {
            const prep = StorageApi._pendingBackup;
            const meta = StorageApi.readConfirmedBackup();
            // 系统里根本没有可用的保存对话框时，“另存”这个按钮点了只会再降级一次下载，直接置灰更诚实。
            const canPick = !!StorageApi._nativeSaveFilePicker();
            if (pickerButton) {
                pickerButton.disabled = !canPick;
                pickerButton.title = canPick
                    ? '重新弹一次系统保存对话框，把这份备份写到指定位置；写入完成即自动登记为已备份。'
                    : '当前环境没有可用的系统保存对话框：请用浏览器下载后，在下载列表确认文件，再点“我已在下载列表确认过文件”。';
            }
            if (pendingButtonHelp) pendingButtonHelp.hidden = !prep;
            if (prep) {
                if (pendingActions) pendingActions.hidden = false;
                if (pendingHint) {
                    pendingHint.hidden = false;
                    pendingHint.textContent = `已生成 ${prep.filename}（${ByteTool.format(prep.bytes)}，${prep.count} 条），等待确认保存。确认前不会登记为已备份，清理也不会删除任何记录。`;
                }
                if (backupStateText) backupStateText.textContent = '待确认的备份：请在浏览器下载列表里确认文件确实已保存，然后点“我已在下载列表确认过文件”；也可以点“用系统对话框另存”重新写盘并自动登记。';
            } else {
                if (pendingActions) pendingActions.hidden = true;
                if (pendingHint) { pendingHint.hidden = true; pendingHint.textContent = ''; }
                if (backupStateText) {
                    backupStateText.textContent = meta
                        ? `上次确认备份：${new Date(Number(meta.ts) || Date.now()).toLocaleString()} · ${meta.name || '未记录文件名'} · ${Number(meta.count) || 0} 条 · ${backupMethodLabel(meta.method)}`
                        : '还没有已确认保存的备份。清理过期记录前需要先完成一次。';
                }
            }
            SettingsOperations.sync(overlay);
        };

        // 默认保存目录的状态行：目录名 + 权限是否还有效；不支持目录选择的浏览器直接把“选择目录”置灰。
        const dirNameText = overlay.querySelector('[data-backup-dir-name]');
        const dirPickButton = overlay.querySelector('[data-backup-dir-pick]');
        const dirClearButton = overlay.querySelector('[data-backup-dir-clear]');
        const renderDirState = async () => {
            const support = !!StorageApi._nativeDirectoryPicker();
            let info = { configured: false, name: '', granted: false };
            try { info = await StorageApi.readDefaultBackupDirInfo(); } catch (error) { console.debug('[BVH] 读取默认目录状态失败', error); }
            if (dirNameText) {
                dirNameText.textContent = info.configured
                    ? `📁 ${info.name || '已授权目录'}${info.granted ? '' : '（权限失效，下次导出需重新确认）'}`
                    : '未设置：每次导出都会弹出保存位置';
            }
            if (dirPickButton) {
                dirPickButton.disabled = !support;
                dirPickButton.title = support
                    ? '选择一个固定目录，之后导出直接写进去，不再弹保存对话框。'
                    : '当前浏览器不支持目录选择（需要 File System Access API），只能每次选择保存位置。';
            }
            if (dirClearButton) dirClearButton.disabled = !info.configured;
        };

        const readBackupScope = () => {
            const rawKind = overlay.querySelector('[data-backup-scope]')?.value || 'all';
            // 主存模式下“只导出油猴存储”已无意义（记录都在库里），按全量处理。
            const kind = rawKind === 'gm' && StorageRouter.isPrimaryMode() ? 'all' : rawKind;
            const dayStart = el => {
                const value = el?.value || '';
                const ts = value ? new Date(`${value}T00:00:00`).getTime() : 0;
                return Number.isFinite(ts) ? ts : 0;
            };
            const since = dayStart(overlay.querySelector('[data-backup-since]'));
            const untilDay = dayStart(overlay.querySelector('[data-backup-until]'));
            // 结束日期算到当天最后一毫秒，避免最后一天被排除。
            return { kind, since, until: untilDay ? untilDay + 86400000 - 1 : 0 };
        };

        const finishBackupFlow = (prep, save) => {
            if (save.ok) {
                const result = StorageApi.confirmBackup(prep, save.method);
                renderBackupState();
                if (backupStateText) {
                    backupStateText.textContent = `已保存并登记：${prep.filename}（${ByteTool.format(prep.bytes)}，${result.marked} 条）`
                        + `${result.stale ? `；另有 ${result.stale} 条在生成备份后被改动，未登记为已备份` : ''}`;
                }
                return;
            }
            renderBackupState();
            if (backupStateText) backupStateText.textContent = save.message;
        };

        // 选目录必须在点击手势内完成，所以整个动作放在 SettingsOperations.run 里立即发起。
        SettingsOperations.bind(dirPickButton, 'click', () => SettingsOperations.run(overlay, 'dir-pick', async () => {
            try {
                const handle = await StorageApi.pickDefaultBackupDir();
                if (!handle) return;
                await renderDirState();
                renderBackupState();
                if (backupStateText) backupStateText.textContent = `默认保存目录已设为「${handle.name}」：之后导出直接写进该目录，写入完成即自动登记，不再弹保存对话框。`;
            } catch (error) {
                if (backupStateText) backupStateText.textContent = `设置默认保存目录失败：${error?.message || error}`;
            }
        }));

        SettingsOperations.bind(dirClearButton, 'click', () => SettingsOperations.run(overlay, 'dir-clear', async () => {
            try {
                await StorageApi.clearDefaultBackupDir();
                await renderDirState();
                renderBackupState();
                if (backupStateText) backupStateText.textContent = '已清除默认保存目录：之后导出恢复为每次选择保存位置。';
            } catch (error) {
                if (backupStateText) backupStateText.textContent = `清除默认保存目录失败：${error?.message || error}`;
            }
        }));

        SettingsOperations.bind(overlay.querySelector('[data-backup-export]'), 'click', () => SettingsOperations.run(overlay, 'export', async () => {
            const scope = readBackupScope();
            // 先定目标：已记住的目录一次授权后静默写入；没有才在手势内弹系统保存对话框。
            const target = await StorageApi.requestBackupTarget(StorageApi._backupFileName(scope));
            if (target.cancelled) {
                renderBackupState();
                if (backupStateText) backupStateText.textContent = '已取消保存，未生成备份，也没有登记任何记录。';
                return;
            }
            let prep;
            try {
                prep = await StorageApi.prepareFullBackup(scope);
            } catch (error) {
                if (backupStateText) backupStateText.textContent = error.message;
                return;
            }
            finishBackupFlow(prep, await StorageApi.saveBackupVerified(prep, target.handle, { dir: target.dir, pickerTried: true }));
        }));

        // 系统保存对话框需要新的用户手势，所以单独一个按钮触发，避免生成过程耗尽激活窗口。
        SettingsOperations.bind(pickerButton, 'click', () => SettingsOperations.run(overlay, 'export-save', async () => {
            const prep = StorageApi._pendingBackup;
            if (!prep) {
                renderBackupState();
                if (backupStateText) backupStateText.textContent = '本次没有待保存的备份：请先点上方的“导出完整备份”生成一份，再来另存。';
                return;
            }
            if (!StorageApi._nativeSaveFilePicker()) {
                renderBackupState();
                if (backupStateText) backupStateText.textContent = '当前环境没有可用的系统保存对话框，这次不会重复下载；请在浏览器下载列表确认文件后，点“我已在下载列表确认过文件”。';
                return;
            }
            finishBackupFlow(prep, await StorageApi.saveBackupVerified(prep, null, { pickerTried: false }));
        }));

        SettingsOperations.bind(overlay.querySelector('[data-backup-confirm]'), 'click', () => SettingsOperations.run(overlay, 'export-confirm', async () => {
            const result = StorageApi.confirmPendingBackup('download');
            renderBackupState();
            if (backupStateText) {
                backupStateText.textContent = result.ok
                    ? `已确认并登记 ${result.marked} 条为已备份${result.stale ? `；${result.stale} 条在生成后被改动，未登记` : ''}`
                    : `未登记：${result.reason || '没有待确认的备份'}`;
            }
        }));

        SettingsOperations.bind(overlay.querySelector('[data-backup-cancel]'), 'click', () => {
            StorageApi.cancelPendingBackup();
            renderBackupState();
        });

        SettingsOperations.bind(overlay.querySelector('[data-backup-csv]'), 'click', () => SettingsOperations.run(overlay, 'csv', async () => {
            // 先让遮罩画出来：CSV 整理是同步的，不这样会让整个操作在 1 帧内结束、看不到任何反馈。
            await SettingsOperations.paintBusyFrame();
            try { StorageApi.exportCSVRecords(); }
            catch (error) { if (backupStateText) backupStateText.textContent = reportError('E2006', error.message, { where: 'exportCSVRecords' }); }
        }));

        SettingsOperations.bind(overlay.querySelector('[data-backup-csv-all]'), 'click', () => SettingsOperations.run(overlay, 'csv-all', async () => {
            try { await StorageApi.exportAllCSVRecords(); }
            catch (error) {
                const text = error.message || String(error);
                if (backupStateText) backupStateText.textContent = text;
                alert(`导出全部 CSV 失败：\n${text}`);
            }
        }));

        SettingsOperations.bind(overlay.querySelector('[data-backup-import]'), 'click', () => { if (!overlay._bvhTask) StorageApi.importRecords(); });

        // 官方历史同步原先只能从历史页面板发起；这里给出同一入口，并明确写出前提与结果。
        const syncNote = overlay.querySelector('[data-backup-sync-note]');
        SettingsOperations.bind(overlay.querySelector('[data-backup-sync]'), 'click', () => SettingsOperations.run(overlay, 'sync', async () => {
            const say = text => { if (syncNote) { syncNote.hidden = false; syncNote.textContent = text; } };
            if (!/^\/history(\/|$)/.test(location.pathname)) {
                say('同步只能在 B 站“历史记录”页执行：请先打开 www.bilibili.com/history，再回来点这个按钮。');
                return;
            }
            try {
                const result = await OfficialHistorySync.sync(true);
                if (result && result.error) say(reportError('E6001', String(result.error), { where: 'syncFromSettings' }));
                else if (result && result.skipped) say('上一次同步还没结束，本次已跳过。');
                else {
                    // 静默模式下没有 alert，这里必须把失败明细带出来，否则等于什么都没有。
                    const failures = Array.isArray(result?.failures) ? result.failures : [];
                    if (failures.length) {
                        const head = failures.slice(0, 3).map(item => `${item.key}｜${item.reason}`).join('；');
                        say(`同步结束，但有 ${failures.length} 条失败：${head}${failures.length > 3 ? `…（另有 ${failures.length - 3} 条）` : ''}。完整清单见本页“运行日志”，可一键复制。`);
                    } else {
                        say('同步已结束；本页卡片已刷新，条数与详情以历史页提示为准。');
                    }
                }
                refreshOpenHistoryLists(true);
            } catch (error) {
                say(reportError('E6001', String(error && error.message || error), { where: 'syncFromSettings' }));
            }
        }));

        // ─── 维护工具：原先只在油猴菜单里的操作，以及清理类操作 ───
        // 每个操作都走 SettingsOperations.run，复用同一把忙碌锁，避免与归档/迁移并发改写记录。
        const maintStatus = overlay.querySelector('[data-maint-status]');
        const setMaintStatus = text => { if (maintStatus) maintStatus.textContent = text; };
        // 危险操作的三步确认面板：点按钮时按当前真实数字生成文案，走完三步才进入 run（run 会挂忙碌遮罩、锁住面板）。
        // 返回 null 表示“当场就不能执行”，原因已经写进下方状态行，不再弹面板。
        const DANGER_MAINT_PANELS = {
            'reset-counts': () => {
                const keys = GM_listValues().filter(k => RecordKey.isRecordKey(k));
                if (!keys.length) { setMaintStatus('当前没有任何观看记录，不需要重置。'); return null; }
                return {
                    title: `重置所有观看次数为 1（${keys.length} 条记录）`,
                    cancelText: '已取消重置，所有观看次数保持原样。',
                    steps: [
                        {
                            heading: '第 1 步：这次要做什么',
                            lines: [
                                `把 ${keys.length} 条记录的“观看次数”统一改回 1。`,
                                '只改次数这一个字段：快照、标题、作者、进度、封面和合集结构都原样保留。',
                                '合集容器按分集逐个改；整季的旧累计次数也会一起归 1。'
                            ],
                            confirm: '我看明白了，继续'
                        },
                        {
                            heading: '第 2 步：会失去什么',
                            lines: [
                                '!观看次数的原值不会另存副本，执行后无法恢复成原来的次数。',
                                '!列表默认按观看次数排序，重置后几乎所有记录都会挤在“1 次”这一档，看起来顺序会变。',
                                '想保留原次数，请先在“数据导入导出”里导出完整备份并确认保存。'
                            ],
                            confirm: '这些后果我接受，继续'
                        },
                        {
                            heading: '第 3 步：最后确认',
                            lines: [
                                `即将把 ${keys.length} 条记录的观看次数全部改为 1。`,
                                '执行后列表与索引立即重建，处理条数写在下方状态行。'
                            ],
                            confirm: `确认把 ${keys.length} 条记录的次数改为 1`
                        }
                    ]
                };
            },
            'merge-ep': () => {
                const epCount = GM_listValues().filter(k => RecordKey.isEpisodeKey(k)).length;
                return {
                    title: `归并单集到整季（当前 ${epCount} 个分集键）`,
                    cancelText: '已取消归并，分集记录保持原样。',
                    steps: [
                        {
                            heading: '第 1 步：这次要做什么',
                            lines: [
                                epCount ? `油猴存储里当前有 ${epCount} 个分集键（ep）。` : '油猴存储里当前没有分集键（ep），执行后大概率不会改动任何记录。',
                                '脚本逐个判断每个分集属于哪一季，把它的快照并进那一季的记录，然后删掉这个分集键。',
                                '无法确定归属的分集不会硬塞进某一季，会跳过并计入结果。'
                            ],
                            confirm: '我看明白了，继续'
                        },
                        {
                            heading: '第 2 步：会失去什么',
                            lines: [
                                '!并入后分集键消失：之后没法再按分集单独查看或删除，只能看到季记录里的合并结果。',
                                '!如果某个分集其实属于另一季（旧数据的身份写错了），合并后归属就固定下来，脚本不会自动纠正。',
                                '!季记录的观看次数按合并规则取较大值，不做累加。',
                                '想留底请先在“数据导入导出”里导出完整备份并确认保存。'
                            ],
                            confirm: '这些后果我接受，继续'
                        },
                        {
                            heading: '第 3 步：最后确认',
                            lines: [
                                `即将扫描 ${epCount} 个分集键并归并。`,
                                '处理条数与跳过条数写在下方状态行，同时记入运行日志。'
                            ],
                            confirm: '确认归并单集到整季'
                        }
                    ]
                };
            },
            'migrate': () => {
                // 迁移会删旧键，缺备份时 migrateToContainerStructure 内部也会直接中止（E2004），这里提前说明，别让用户白读三步。
                if (!StorageApi.hasConfirmedBackup()) {
                    setMaintStatus('⚠ 还不能迁移：迁移会删除旧的分P键，开始前必须已有一份“已确认保存”的备份。请到“数据导入导出”导出并确认保存后再来。');
                    return null;
                }
                const allKeys = GM_listValues().filter(k => RecordKey.isRecordKey(k)).length;
                if (!allKeys) { setMaintStatus('当前没有任何记录，不需要迁移。'); return null; }
                return {
                    title: `迁移到合集容器结构（共 ${allKeys} 个键）`,
                    cancelText: '已取消迁移，没有改动任何键。',
                    steps: [
                        {
                            heading: '第 1 步：这次要做什么',
                            lines: [
                                `把 ${allKeys} 个键整理成“合集容器”结构：同一个 BV 的多 P（BV?p=N）并成一个容器，分集进 parts[]。`,
                                '没有任何观看事实、也没有标题/合集信息的空记录按无效记录清掉；有元数据的空记录保留。',
                                '开始前必需的那份“已确认保存”备份，现在已具备。'
                            ],
                            confirm: '我看明白了，继续'
                        },
                        {
                            heading: '第 2 步：会失去什么',
                            lines: [
                                '!会删除旧的分P键和无效空记录，删除后无法恢复；删之前脚本会先把受影响的容器与旧键内容写进一份备份键。',
                                '!键名结构会改变：之后用旧版本脚本或外部工具读这些键会对不上号。',
                                '!扫描完成后如果确实有要删的键，脚本会把键名（最多列 20 条）再问你一次；那一步点取消就整体中止、不删任何键。'
                            ],
                            confirm: '这些后果我接受，继续'
                        },
                        {
                            heading: '第 3 步：最后确认',
                            lines: [
                                `即将扫描并迁移 ${allKeys} 个键。`,
                                '写入容器与删除旧键的条数会写在提示和下方状态行里，同时记入运行日志。'
                            ],
                            confirm: '确认迁移到合集容器'
                        }
                    ]
                };
            },
            'clean-expire': () => {
                let plan;
                try { plan = StorageApi._collectExpireCandidates(); }
                catch (error) { setMaintStatus(`扫描可清理记录失败：${error?.message || error}`); return null; }
                const expired = plan.expiredExported.length;
                const unknown = plan.unknownTimeExported.length;
                const unconfirmed = plan.unconfirmedExpired;
                const hasBackup = StorageApi.hasConfirmedBackup();
                if (!expired && !unknown) {
                    setMaintStatus(
                        `没有可清理的已备份过期记录（条件：已确认保存 + 超过 ${CONFIG.EXPIRE_DAY} 天未更新）` +
                        (unconfirmed ? `；另有 ${unconfirmed} 条已过期但不在已确认备份里，不会删除` : '') + '。'
                    );
                    return null;
                }
                return {
                    title: `清理已备份过期记录（${expired}${unknown ? ` + ${unknown} 条时间不明` : ''} 条）`,
                    cancelText: '已取消清理，没有删除任何记录。',
                    // 面板里显示的就是 plan 里的条数；执行时把同一份 plan 传下去，保证“说的”和“删的”是同一批。
                    answer: value => ({ plan, includeUnknownTime: value === 'include-unknown' }),
                    steps: [
                        {
                            heading: '第 1 步：这次会删什么',
                            lines: [
                                `已确认备份、且超过 ${CONFIG.EXPIRE_DAY} 天没更新的记录：${expired} 条（番剧按分集算）。`,
                                unknown ? `另有 ${unknown} 条虽然已备份，但缺少有效时间戳，无法判断是否过期。` : '',
                                '只有“已确认保存”的备份覆盖到的记录才会被删；范围导出没覆盖到的记录一律保留。',
                                unconfirmed ? `当前有 ${unconfirmed} 条已经过期，但不在已确认备份里，本次会保留。` : '',
                                hasBackup ? '' : '!当前还没有“已确认保存”的备份：执行时不会删除任何记录，请先导出并在设置页确认保存。'
                            ].filter(Boolean),
                            confirm: '我看明白了，继续'
                        },
                        {
                            heading: '第 2 步：会失去什么',
                            lines: [
                                '!删除不可恢复，脚本不保留副本。',
                                '!清掉某一季的最后一集时，这一季的旧累计数据会一起删除。',
                                unknown ? `!时间不明的 ${unknown} 条默认保留；要把它们一起清掉，请在第 3 步点第二个按钮。` : ''
                            ].filter(Boolean),
                            confirm: '这些后果我接受，继续'
                        },
                        {
                            heading: '第 3 步：最后确认',
                            lines: [
                                `即将删除 ${expired} 条已备份且明确过期的记录。`,
                                unknown ? `时间不明的 ${unknown} 条默认保留。` : '',
                                '删除完成后下方状态行会写出实际清理的条数。'
                            ].filter(Boolean),
                            confirm: `确认删除 ${expired} 条过期记录`,
                            extra: unknown ? [{
                                label: `连时间不明的 ${unknown} 条一起清（共 ${expired + unknown} 条）`,
                                value: 'include-unknown'
                            }] : undefined
                        }
                    ]
                };
            },
            'delete-all': () => {
                const count = GM_listValues().filter(k => RecordKey.isRecordKey(k)).length;
                const primary = StorageRouter.isPrimaryMode();
                if (!count) {
                    setMaintStatus(primary
                        ? '当前油猴存储里没有记录：DB 主存模式下记录都在数据库里，这个按钮只清油猴热层；要清数据库请用冷库清单里的入口。'
                        : '当前没有任何记录，不需要清空。');
                    return null;
                }
                return {
                    title: `清空全部观看记录（${count} 条，不可恢复）`,
                    cancelText: '已取消清空，全部记录保持原样。',
                    steps: [
                        {
                            heading: '第 1 步：这次要做什么',
                            lines: [
                                `删除油猴存储里的 ${count} 条观看记录，连同快照、标题、作者、观看次数一起删掉。`,
                                primary
                                    ? '当前是 DB 主存模式：热层本来就是空的，这个按钮只作用于热层，数据库里的记录不受影响。'
                                    : '冷库（IndexedDB）里的记录不受这个按钮影响，要清冷库得用冷库清单里的入口。',
                                '同时会清空“已备份”登记，并重建列表索引。'
                            ],
                            confirm: '我看明白了，继续'
                        },
                        {
                            heading: '第 2 步：会失去什么',
                            lines: [
                                '!删除后无法恢复，脚本不保留任何副本；想留底请先导出完整备份并确认保存。',
                                '!“已备份”登记会一起清空：之后清理功能会认为没有任何记录被备份过，需要重新导出并确认一次。',
                                '!执行完成后这个页面会自动刷新。'
                            ],
                            confirm: '这些后果我接受，继续'
                        },
                        {
                            heading: '第 3 步：最后确认',
                            lines: [
                                `即将删除 ${count} 条记录 → 清空备份登记 → 重建索引并刷新页面。`
                            ],
                            confirm: `确认清空这 ${count} 条记录`
                        }
                    ]
                };
            }
        };
        const MAINT_ACTIONS = {
            'reset-counts': async () => {
                const result = await StorageApi.resetAllWatchCounts({ confirmed: true });
                return result?.cancelled ? '已取消，观看次数保持原样。' : `已把 ${result?.count || 0} 条记录的观看次数重置为 1。`;
            },
            'merge-ep': async () => {
                const result = await StorageApi.mergeEpIntoSeason({ silent: true });
                return `归并完成：处理 ${result.merged?.length || 0} 条单集，跳过 ${result.skipped?.length || 0} 条。`;
            },
            'repair-identity': async () => { await StorageApi.repairBangumiIdentityFromLocalData(); return '分集身份修复已执行。'; },
            'migrate': async () => { await StorageApi.migrateToContainerStructure({ confirmed: true }); return '结构迁移已返回，是否完成见提示与运行日志。'; },
            'clean-expire': async options => {
                const result = StorageApi.cleanExpireRecords({ plan: options?.plan, confirmed: true, includeUnknownTime: options?.includeUnknownTime === true });
                return result?.cleared ? `已清理 ${result.cleared} 条已备份过期记录/分集。` : '本次没有删除任何记录。';
            },
            'clean-short': async () => {
                const result = StorageApi.cleanShortWatchRecords();
                return `短观看清理完成：删除 ${result.deletedRecords} 条记录、${result.deletedSnapshots} 个快照。`;
            },
            'reconcile-titles': async () => {
                // 冷库要整表读，慢的时候得有东西看：先让遮罩画上屏，再按库报进度。
                // 整段包起来，失败也要落到状态行与底部通知，不能只闪一下遮罩就没下文。
                try {
                setSettingsBusyText('正在按 collectionKey 对齐容器标题… 先读冷库，记录多时需要几秒');
                await SettingsOperations.paintBusyFrame(120);
                const report = progress => {
                    if (!progress) return;
                    if (progress.phase === 'start') {
                        setSettingsBusyText(progress.total
                            ? `共 ${progress.total} 个冷库，开始读取…`
                            : '没有可用的冷库，直接对齐热层…');
                    } else if (progress.phase === 'read') {
                        setSettingsBusyText(`正在读取冷库 ${progress.index}/${progress.total}（已扫 ${progress.scanned} 条）…`);
                    } else if (progress.phase === 'write') {
                        setSettingsBusyText(`已读完 ${progress.scanned || 0} 条，共 ${progress.groups || 0} 组（多容器组 ${progress.multi || 0} 个），正在改写标题…`);
                    }
                };
                const { cold, hot, total, groups, multiGroups, probe, videoLike, stuck } = await reconcileCollectionTitlesNow(report);
                let message;
                if (cold.reason === 'tooLarge') {
                    message = `冷库记录已超过 ${cold.scanned} 条上限，本次只处理热层：纠正 ${hot.changed || 0} 个容器。`;
                } else if (!total) {
                    message = `没有需要对齐的容器：扫描冷库 ${cold.databases || 0} 个（${cold.scanned || 0} 条）、热层 ${hot.containers || 0} 个容器，`;
                    message += `按 collectionKey 分成 ${groups || 0} 组，其中多容器组 ${multiGroups || 0} 个；已跳过（未发现“标题等于自身分集视频名”的容器，或候选冲突）。`;
                    message += ` 视频名型容器 ${videoLike?.length || 0} 个${videoLike?.length ? `：${videoLike.slice(0, 4).join('；')}` : ''}。`;
                    if (stuck?.length) message += ` 全视频名型组（本地没有合集名）：${stuck.join('；')}。`;
                    if (probe?.length) message += ` 多容器组样本：${probe.join('；')}`;
                } else {
                    message = `已对齐 ${total} 个容器标题（冷库 ${cold.changed || 0} 个、热层 ${hot.changed || 0} 个）；`;
                    message += `扫描冷库 ${cold.databases || 0} 个（${cold.scanned || 0} 条）、热层 ${hot.containers || 0} 个容器，分成 ${groups || 0} 组（多容器组 ${multiGroups || 0} 个）。`;
                }
                // 任务常常几百毫秒就跑完，遮罩一闪而过什么都看不到：遮罩停半秒，同时弹一条底部通知留 8 秒。
                setSettingsBusyText(message);
                showBvhToast(message);
                await SettingsOperations.paintBusyFrame(500);
                return message;
                } catch (error) {
                    const message = `对齐失败：${error?.message || error}`;
                    setSettingsBusyText(message);
                    showBvhToast(message, 12000);
                    await SettingsOperations.paintBusyFrame(300);
                    return message;
                }
            },
            'delete-all': async () => {
                const changed = StorageApi.deleteAllRecords({ confirmed: true });
                return changed === false ? '已取消，没有删除任何记录。' : '已清空全部记录，页面即将刷新。';
            }
        };
        // 危险按钮：先跑三步确认面板，通过了才进入 run。
        // 面板必须在 run 之前打开——run 会挂全屏忙碌遮罩并禁用所有控件，面板就点不动了。
        overlay.querySelectorAll('[data-maint]').forEach(button => {
            SettingsOperations.bind(button, 'click', async () => {
                if (overlay._bvhTask || overlay._bvhConfirming) return;
                const name = button.dataset.maint;
                const action = MAINT_ACTIONS[name];
                if (!action) return;
                let options = {};
                const buildPanel = DANGER_MAINT_PANELS[name];
                if (buildPanel) {
                    let panel;
                    try { panel = buildPanel(); }
                    catch (error) { setMaintStatus(`无法开始：${error?.message || String(error)}`); return; }
                    if (!panel) return;
                    overlay._bvhConfirming = true;
                    let answer;
                    try { answer = await openTripleConfirm(overlay, { title: panel.title, steps: panel.steps }); }
                    finally { overlay._bvhConfirming = false; }
                    if (!answer) { setMaintStatus(panel.cancelText || '已取消，未改动任何记录。'); return; }
                    options = panel.answer ? panel.answer(answer) : {};
                }
                SettingsOperations.run(overlay, `maint-${name}`, async () => {
                    setMaintStatus('正在执行…');
                    try {
                        const message = await action(options);
                        setMaintStatus(message || '执行完成。');
                    } catch (error) {
                        setMaintStatus(reportError('E5001', error?.message || String(error), { where: `maint:${name}` }));
                    } finally {
                        refreshOpenHistoryLists(true);
                        renderErrorLog();
                    }
                });
            });
        });

        // ── 运行日志：按错误码归类汇总，并提供一键复制 ──
        const errorSummary = overlay.querySelector('[data-error-summary]');
        const errorList = overlay.querySelector('[data-error-list]');
        const renderErrorLog = () => {
            const entries = ErrorLog.read();
            if (errorSummary) {
                errorSummary.textContent = entries.length
                    ? `最近 ${entries.length} 条失败记录，按错误码归类如下：`
                    : '最近没有失败记录。';
            }
            if (!errorList) return;
            errorList.replaceChildren();
            if (!entries.length) return;
            ErrorLog.summarize(entries).forEach(bucket => {
                const row = document.createElement('div');
                row.className = 'bvh-error-row';
                row.textContent = `${bucket.code} · ${bucket.label} ×${bucket.count}${bucket.first ? `｜例：${bucket.first}` : ''}`;
                errorList.appendChild(row);
            });
            entries.slice(-8).reverse().forEach(entry => {
                const row = document.createElement('div');
                row.className = 'bvh-error-entry';
                const when = new Date(Number(entry.ts) || Date.now()).toLocaleString();
                row.textContent = `${when}  ${entry.code}  ${entry.detail || entry.label}${entry.where ? `（${entry.where}）` : ''}`;
                errorList.appendChild(row);
            });
        };
        SettingsOperations.bind(overlay.querySelector('[data-error-copy]'), 'click', async () => {
            const entries = ErrorLog.read();
            const text = entries
                .map(entry => `${new Date(Number(entry.ts) || Date.now()).toLocaleString()} ${entry.code} ${entry.label} ${entry.detail} ${entry.where}`)
                .join('\n') || '（没有失败记录）';
            try {
                await navigator.clipboard.writeText(text);
                if (errorSummary) errorSummary.textContent = `已复制 ${entries.length} 条日志。`;
            } catch (_) {
                if (errorSummary) errorSummary.textContent = `复制失败，请手动选择下方内容：${text}`;
            }
        });
        SettingsOperations.bind(overlay.querySelector('[data-error-clear]'), 'click', () => {
            ErrorLog.clear();
            renderErrorLog();
        });

        // ── 开发者模式：开关本身不改数据，只决定右键菜单里有没有“写回原始数据”。 ──
        // 开启能力等于给了“直接改库”的手，所以同样走三步确认；关闭不改动任何记录，直接生效。
        const devStatus = overlay.querySelector('[data-dev-status]');
        const renderDevStatus = () => {
            if (!devStatus) return;
            const on = DevMode.isOn();
            const backups = DevMode.backupCount();
            devStatus.textContent = on
                ? `当前：已开启（右键记录 → “☠ 开发者：写回原始数据”）。本机留档 ${backups} 份原值，可撤销最近一次。`
                : `当前：已关闭，右键菜单不会出现写回入口。${backups ? `本机仍有 ${backups} 份历史留档，可撤销最近一次。` : ''}`;
        };
        renderDevStatus();
        SettingsOperations.bind(overlay.querySelector('[data-dev="enable"]'), 'click', async () => {
            if (overlay._bvhTask || overlay._bvhConfirming) return;
            if (DevMode.isOn()) { renderDevStatus(); return; }
            overlay._bvhConfirming = true;
            let answer;
            try {
                answer = await openTripleConfirm(overlay, {
                    title: '开启开发者模式',
                    steps: [
                        {
                            heading: '这一步会给脚本“直接改库”的能力。',
                            lines: [
                                '开启后，历史页与冷库搜索结果里每条记录右键都会多出“☠ 开发者：写回原始数据”。',
                                '它把本地这条记录的 JSON 原样摊开，你改完点保存就整条覆盖，不合并、不校验字段含义。',
                            ],
                            confirm: '我知道这只是调试入口'
                        },
                        {
                            heading: '写回没有第二次确认，也没有业务兜底。',
                            lines: [
                                '!保存时只检查能不能解析成 JSON，不检查快照顺序、次数、合集归属是否合理。',
                                '写坏的记录可能丢快照、刷次数、把分集塞错季，只能靠留档撤销或自己导出的备份找回。',
                                '本机会自动留最近 10 份原值，撤销只还原最近那一次，10 次之后最早的一份会被挤掉。',
                            ],
                            confirm: '我接受写坏后可能找回不完整'
                        },
                        {
                            heading: '确认开启？',
                            lines: [
                                '冷库记录同样可以被改写；冷库是多库合并读写，同一键可能被同时写进多个库。',
                                '!建议先在设置页做一次“已确认备份”，再打开这个开关。',
                            ],
                            confirm: '☠ 开启开发者模式'
                        }
                    ]
                });
            } finally { overlay._bvhConfirming = false; }
            if (!answer) { renderDevStatus(); return; }
            DevMode.set(true);
            renderDevStatus();
        });
        SettingsOperations.bind(overlay.querySelector('[data-dev="disable"]'), 'click', () => {
            if (!DevMode.isOn()) { renderDevStatus(); return; }
            DevMode.set(false);
            renderDevStatus();
            refreshOpenHistoryLists();
        });
        SettingsOperations.bind(overlay.querySelector('[data-dev="undo"]'), 'click', async () => {
            const last = DevMode.lastBackup();
            if (!last) { if (devStatus) devStatus.textContent = '没有可撤销的写回留档。'; return; }
            const label = `${last.key}${Array.isArray(last.coldDatabaseIds) && last.coldDatabaseIds.length ? '（冷库）' : '（热层）'}`;
            if (!confirm(`⚠ 撤销最近一次写回？\n\n将把 ${label} 恢复成写回前的样子。\n撤销只处理这一条，不影响其它记录。`)) return;
            try {
                if (Array.isArray(last.coldDatabaseIds) && last.coldDatabaseIds.length) {
                    await ColdArchiveStore.updateMergedRecord(last.coldDatabaseIds, last.key, () => last.data);
                } else {
                    await RecordStore.setCommitted(last.key, RecordNormalizer.normalize(last.data) || last.data);
                }
                DevMode.popBackup();
                renderDevStatus();
                refreshOpenHistoryLists(true);
                if (devStatus) devStatus.textContent = `已恢复 ${last.key} 的原值。`;
            } catch (error) {
                reportError('E5004', `撤销开发者写回失败：${last.key}｜${error?.message || String(error)}`, { where: 'devUndo', silent: true });
                if (devStatus) devStatus.textContent = `撤销失败：${error?.message || String(error)}（已记入运行日志）`;
            }
        });

        // ── 分组导航：点击直接滚到对应分组，解决设置页太长找不到入口 ──
        overlay.querySelectorAll('[data-nav]').forEach(button => {
            SettingsOperations.bind(button, 'click', () => {
                const target = overlay.querySelector(`#${button.dataset.nav}`);
                target?.scrollIntoView({ block: 'start', behavior: 'smooth' });
            });
        });
        const coldAutoControl = overlay.querySelector('[data-cold-auto]');
        const fontSizeControl = overlay.querySelector('#bvh-setting-font-size');
        if (!fontSizeControl.dataset.bvhPreviewBound) {
            fontSizeControl.dataset.bvhPreviewBound = 'true';
            fontSizeControl.addEventListener('change', () => dialog.style.setProperty('--bvh-setting-font-size', `${fontSizeControl.value}px`));
        }
        // 设置控件只在首次创建时包装；重复打开窗口只刷新数值，不能重复插入数字框或滑轨。
        Object.entries(values).forEach(([id, value]) => {
            const input = overlay.querySelector(`#${id}`);
            const output = overlay.querySelector(`#${id}-value`);
            const suffix = id.includes('gap') ? ' 分钟' : id.includes('progress') || id.includes('quota') ? '%'
                : id.includes('expire') || id.includes('retention') || id.includes('cold-age') || id.includes('cold-interval') || id.includes('hot-retain') ? ' 天'
                    : id.includes('short') ? ' 秒' : id.includes('height') ? ' px' : '';
            let control = input.closest('.bvh-setting-control');
            let liquid = control?.querySelector('.bvh-liquid-slider');
            let liquidFill = control?.querySelector('.bvh-liquid-fill');
            let numberInput = control?.querySelector('.bvh-setting-number');
            let markerLayer = control?.querySelector('.bvh-slider-markers');

            const markerValues = {
                'bvh-setting-gap': [1, 5, 10, 15, 30, 60, 120, 180],
                'bvh-setting-progress': [0, 5, 10, 20, 30, 50, 75, 100],
                'bvh-setting-expire': [1, 7, 30, 60, 90, 180, 365],
                'bvh-setting-pages': [1, 5, 10, 20, 30, 50, 100],
                'bvh-setting-recent': [1, 5, 10, 20, 30, 50],
                'bvh-setting-quota': [0, 25, 50, 75, 100],
                'bvh-setting-short': [0, 5, 10, 15, 30, 60, 120],
                'bvh-setting-retention': [0, 1, 3, 7, 14, 30, 90, 180, 365],
                'bvh-setting-cold-age': [0, 1, 3, 7, 14, 30, 60, 90, 180],
                'bvh-setting-cold-interval': [1, 3, 7, 14, 30, 60, 90],
                'bvh-setting-hot-retain': [0, 7, 14, 30, 45, 60, 90, 180, 365],
                'bvh-setting-hp-actions-height': [24, 28, 34, 42, 50, 56]
            };
            const min = Number(input.min || 0);
            const max = Number(input.max || 100);
            const sliderMarkers = markerValues[id] || [];
            const valueToPercent = numeric => {
                if (!sliderMarkers.length) return max > min ? ((numeric - min) / (max - min)) * 100 : 0;
                if (numeric <= sliderMarkers[0]) return 0;
                if (numeric >= sliderMarkers[sliderMarkers.length - 1]) return 100;
                const index = sliderMarkers.findIndex((marker, i) => i < sliderMarkers.length - 1 && numeric <= sliderMarkers[i + 1]);
                const low = sliderMarkers[index], high = sliderMarkers[index + 1];
                return (index + (numeric - low) / (high - low)) / (sliderMarkers.length - 1) * 100;
            };
            const percentToValue = percent => {
                if (!sliderMarkers.length) return min + (max - min) * percent / 100;
                const scaled = Math.max(0, Math.min(100, percent)) / 100 * (sliderMarkers.length - 1);
                const index = Math.min(sliderMarkers.length - 2, Math.floor(scaled));
                const fraction = scaled - index;
                return sliderMarkers[index] + (sliderMarkers[index + 1] - sliderMarkers[index]) * fraction;
            };

            // 这一整行是个 <label>：浏览器会把「行内任意点击」按坐标转交给里面的 range 输入，
            // 于是点到文字、点到空白、甚至点到右侧数字框，都会被换算成最左/最右一格 ——
            // 表现就是「点一下直接回到最开头」。滑轨的取值只交给下面的 pointerdown / 圆点 click，
            // 所以这一行里除 range 自身外的点击全部拦掉 label 的转发（数字框的聚焦在 pointerdown 已完成）。
            const rowLabel = input.closest('label');
            if (rowLabel && !rowLabel.dataset.bvhLabelGuard) {
                rowLabel.dataset.bvhLabelGuard = 'true';
                rowLabel.addEventListener('click', e => {
                    if (e.target === input) return;
                    e.preventDefault();
                });
            }

            if (input.type === 'range' && !control) {
                control = document.createElement('div');
                control.className = 'bvh-setting-control';
                input.parentNode.insertBefore(control, input);
                liquid = document.createElement('div');
                liquid.className = 'bvh-liquid-slider';
                liquid.setAttribute('role', 'group');
                liquid.setAttribute('aria-label', input.getAttribute('aria-label') || id);
                const track = document.createElement('div');
                track.className = 'bvh-liquid-track';
                liquidFill = document.createElement('div');
                liquidFill.className = 'bvh-liquid-fill';
                track.appendChild(liquidFill);
                liquid.appendChild(track);
                markerLayer = document.createElement('div');
                markerLayer.className = 'bvh-slider-markers';
                liquid.appendChild(markerLayer);
                liquid.appendChild(input);
                control.appendChild(liquid);

                numberInput = document.createElement('input');
                numberInput.type = 'number';
                numberInput.className = 'bvh-setting-number';
                numberInput.min = input.min;
                numberInput.max = input.max;
                numberInput.step = input.step || '1';
                numberInput.setAttribute('aria-label', `${id} 数值`);
                numberInput.title = `可直接输入数值，范围 ${input.min}–${input.max}`;
                control.appendChild(numberInput);

                (markerValues[id] || []).forEach(markerValue => {
                    const marker = document.createElement('button');
                    marker.type = 'button';
                    marker.className = 'bvh-slider-node';
                    marker.dataset.value = String(markerValue);
                    marker.style.left = `${valueToPercent(markerValue)}%`;
                    marker.title = `${markerValue}${suffix}`;
                    marker.setAttribute('aria-label', `设为 ${markerValue}${suffix}`);
                    marker.innerHTML = `<span>${markerValue}</span>`;
                    marker.addEventListener('click', e => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (input.disabled) return;
                        input.value = String(markerValue);
                        input.dispatchEvent(new Event('input', { bubbles: true }));
                        // 点圆点也算一次确定的取值：补发 change，让“松手/确定才落盘”的监听能保存。
                        input.dispatchEvent(new Event('change', { bubbles: true }));
                    });
                    markerLayer.appendChild(marker);
                });
            }

            const step = Math.max(Number(input.step || 1), 0.000001);
            const toPercent = valueToPercent;
            const fromPercent = percentToValue;
            const paint = (raw, syncNumber = true) => {
                let numeric = Number(raw);
                if (!Number.isFinite(numeric)) numeric = min;
                numeric = Math.max(min, Math.min(max, numeric));
                numeric = Math.round((numeric - min) / step) * step + min;
                const precision = (String(step).split('.')[1] || '').length;
                const normalized = Number(Math.max(min, Math.min(max, numeric)).toFixed(Math.min(precision, 6)));
                input.value = String(normalized);
                if (numberInput && syncNumber) numberInput.value = String(normalized);
                const percent = Math.max(0, Math.min(100, toPercent(normalized)));
                if (liquidFill) liquidFill.style.width = `${percent}%`;
                if (liquid) liquid.style.setProperty('--bvh-thumb-position', `${percent}%`);
                if (output) output.textContent = `${normalized}${suffix}`;
                if (markerLayer) {
                    markerLayer.querySelectorAll('.bvh-slider-node').forEach(node => {
                        node.classList.toggle('is-active', Number(node.dataset.value) === normalized);
                    });
                }
            };

            if (input.type === 'range') {
                input.value = value;
                paint(value);
                if (!input.dataset.bvhSliderBound) {
                    input.dataset.bvhSliderBound = 'true';
                    input.addEventListener('input', () => paint(input.value));
                    // 常用节点等距排布，节点之间按实际数值线性插值，便于操作密集数值区。
                    let pointerActive = false;
                    const updateFromPointer = e => {
                        if (input.disabled) return;
                        const rect = liquid.getBoundingClientRect();
                        if (!rect.width) return;
                        const percent = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                        input.value = String(fromPercent(percent * 100));
                        input.dispatchEvent(new Event('input', { bubbles: true }));
                    };
                    liquid.addEventListener('pointerdown', e => {
                        if (input.disabled) return;
                        // 按在刻度圆点上交给圆点自己的 click（直接取该点的值），不启动拖动——
                        // 否则按下瞬间会先按坐标取一个中间值，再被 click 覆盖，显得“点哪都跳”。
                        if (e.target.closest('.bvh-slider-node')) return;
                        pointerActive = true;
                        liquid.classList.add('bvh-pointer-dragging');
                        try { liquid.setPointerCapture?.(e.pointerId); } catch (_) { /* 忽略 */ }
                        updateFromPointer(e);
                        e.preventDefault();
                    });
                    liquid.addEventListener('pointermove', e => {
                        if (pointerActive) updateFromPointer(e);
                    });
                    const stopPointer = () => {
                        const wasActive = pointerActive;
                        pointerActive = false;
                        liquid.classList.remove('bvh-pointer-dragging');
                        // 松手补发一次 change：拖动过程中只发 input，change 才是“这次取值定了”。
                        if (wasActive) input.dispatchEvent(new Event('change', { bubbles: true }));
                    };
                    liquid.addEventListener('pointerup', stopPointer);
                    liquid.addEventListener('pointercancel', stopPointer);
                    liquid.addEventListener('lostpointercapture', stopPointer);
                }
                if (numberInput && !numberInput.dataset.bvhNumberBound) {
                    numberInput.dataset.bvhNumberBound = 'true';
                    numberInput.addEventListener('input', () => {
                        if (input.disabled) return;
                        if (numberInput.value === '') return;
                        paint(numberInput.value, false);
                    });
                    const normalizeNumber = () => {
                        if (input.disabled) return;
                        const raw = numberInput.value === '' ? input.min : numberInput.value;
                        paint(raw);
                    };
                    numberInput.addEventListener('change', normalizeNumber);
                    numberInput.addEventListener('blur', normalizeNumber);
                }
            } else {
                input.value = value;
            }
        });
        // ── 面板按钮条高度：调的时候把历史页面板显示到设置窗口左边对照，值随手就存 ──
        // 监听挂在整条控件上：滑轨拖动（input）、点圆点 / 松手（change）、右侧数字框（change）都会冒泡到这里，
        // 所以不管用哪种方式改，值都能落进存储，不依赖“必须点保存设置”。
        const hpActionsInput = overlay.querySelector('#bvh-setting-hp-actions-height');
        const hpControl = hpActionsInput?.closest('.bvh-setting-control');
        const hpActionsStatus = overlay.querySelector('[data-hp-actions-status]');
        const setHpStatus = text => { if (hpActionsStatus) hpActionsStatus.textContent = text; };
        const dropHpPreview = () => {
            const state = overlay._bvhHpPreview;
            if (state && state.timer) { clearTimeout(state.timer); state.timer = 0; }
            endHistoryPanelPreview(state || null);
            overlay._bvhHpPreview = null;
        };
        const ensureHpPreview = () => {
            const state = overlay._bvhHpPreview;
            if (state) {
                if (state.timer) { clearTimeout(state.timer); state.timer = 0; }
                return state;
            }
            const created = beginHistoryPanelPreview(overlay);
            overlay._bvhHpPreview = created;
            return created;
        };
        const scheduleHpPreviewEnd = () => {
            const state = overlay._bvhHpPreview;
            if (!state) return;
            if (state.timer) clearTimeout(state.timer);
            state.timer = setTimeout(() => {
                dropHpPreview();
                setHpStatus('预览已收起；高度已经记住，下次打开面板就是这个高度。');
            }, 1500);
        };
        let hpSaveTimer = 0;
        const commitHpActionsHeight = () => {
            if (!hpActionsInput) return HP_ACTIONS_HEIGHT.default;
            if (hpSaveTimer) { clearTimeout(hpSaveTimer); hpSaveTimer = 0; }
            return writeHpActionsHeight(hpActionsInput.value);
        };
        if (hpControl) {
            SettingsOperations.bind(hpControl, 'input', () => {
                if (!hpActionsInput) return;
                const height = applyHpActionsHeight(hpActionsInput.value);
                const state = ensureHpPreview();
                // 拖动中每 200ms 落一次盘，防止拖到一半直接关窗丢值；松手时 change 立刻再落一次。
                if (hpSaveTimer) clearTimeout(hpSaveTimer);
                hpSaveTimer = setTimeout(() => { hpSaveTimer = 0; writeHpActionsHeight(hpActionsInput.value); }, 200);
                setHpStatus(!state ? `按钮高度 ${height} px（当前页面没有历史页面板，去历史记录页才看得到效果）`
                    : `按钮高度 ${height} px；面板半透明浮在最上层，点它会穿透到设置窗口，不影响继续拖。`);
            });
            SettingsOperations.bind(hpControl, 'change', () => {
                if (!hpActionsInput) return;
                const height = commitHpActionsHeight();
                setHpStatus(`已保存：按钮高度 ${height} px。`);
                scheduleHpPreviewEnd();
            });
        }
        SettingsOperations.bind(overlay.querySelector('[data-hp-actions-preview]'), 'click', () => {
            if (!document.getElementById('bvh-history-page-panel')) {
                // 不在历史页：带标记跳过去，历史页初始化时会自动把面板打开，回来就能对照。
                location.href = 'https://www.bilibili.com/history#bvh-panel-actions';
                return;
            }
            if (overlay._bvhHpPreview) {
                dropHpPreview();
                setHpStatus('预览已收起；面板回到原来的位置与层级。');
                return;
            }
            ensureHpPreview();
            setHpStatus('面板已半透明浮在最上层：拖上面的滑轨就能对照，点面板会穿透过去；再点一次这个按钮收起，关窗也会收起。');
        });
        SettingsOperations.bind(overlay.querySelector('[data-hp-actions-reset]'), 'click', () => {
            if (hpActionsInput) {
                hpActionsInput.value = String(HP_ACTIONS_HEIGHT.default);
                applyHpActionsHeight(HP_ACTIONS_HEIGHT.default);
                commitHpActionsHeight();
                const numberInput = hpControl?.querySelector('.bvh-setting-number');
                if (numberInput) numberInput.value = String(HP_ACTIONS_HEIGHT.default);
                hpActionsInput.dispatchEvent(new Event('input', { bubbles: true }));
            }
            ensureHpPreview();
            setHpStatus(`已恢复默认 ${HP_ACTIONS_HEIGHT.default} px 并保存。`);
            scheduleHpPreviewEnd();
        });
        overlay.style.display = 'flex';
        SettingsOperations.sync(overlay);
        renderBackupState();
        renderDirState();
        renderErrorLog();
        refreshColdDatabaseInfo();
        // 封面（5.16.0）：开关提示 + 补齐入口。
        bindCoverToggles(overlay);
        SettingsOperations.bind(overlay.querySelector('[data-cover-fill]'), 'click', () => openCoverFillPanel(overlay));
    }

    // 封面开关的状态说明：说明开启后的实际行为与代价，而不是只报“已开启”。
    function bindCoverToggles(overlay) {
        const status = overlay.querySelector('[data-cover-status]');
        const say = text => { if (status) status.textContent = text; };
        const record = overlay.querySelector('[data-cover-record]');
        record?.addEventListener('change', () => {
            say(record.checked
                ? '采集将启用：在视频页、番剧页、直播页与官方历史卡片上取封面地址写入记录，需要联网；占用约每条 100 字节。点“保存设置”后生效。'
                : '采集将停用：不再新增封面地址，已采集的地址与显示开关不受影响。点“保存设置”后生效。');
        });
        const show = overlay.querySelector('[data-cover-show]');
        show?.addEventListener('change', () => {
            say(show.checked
                ? '显示将启用：历史列表与分组标题按 16:9 渲染缩略图，尺寸随条目高度自适应；加载失败自动回到纯文字。点“保存设置”后生效。'
                : '显示将停用：列表恢复纯文字排版，已采集的封面地址保留。点“保存设置”后生效。');
        });
    }

    // 补齐封面面板（5.16.0）。
    // 先列清单再执行的原因：每条记录对应一次接口请求，几千条连续请求会触发图床限流。
    // 先把候选列出来由用户取舍（已删除视频、不关心的条目可以勾掉），再按限速参数成批执行。
    // 补齐封面（5.16.0 起，5.16.1 补上冷库）。
    // 候选来自两处：① 热层索引 itemsByKey；② 冷库——归档之后热层副本被释放的记录
    // 已经不在这份索引里，只扫索引永远补不到它们，表现出"冷库的封面补不上"。
    // 冷库逐库顺序扫描，边扫边筛，不把整库读成数组；单库超时或超上限只提示、不中断。
    // 扫冷库是异步的，按钮连点会并发扫同一批库；用一个开关挡住重复进入。
    let coverFillOpening = false;
    async function openCoverFillPanel(overlay = null) {
        if (coverFillOpening) return;
        // 打开面板就等于"这次想再试一次"：把上一轮被限流（throttled）的失败记忆放掉，
        // 那些条目还能重新进候选；而确认没封面（gone）的继续记住，不再反复请求。
        CoverService.resetFailures('throttled');
        const button = overlay?.querySelector ? overlay.querySelector('[data-cover-fill]') : null;
        const sayButton = text => { if (button) { button.disabled = true; button.textContent = text; } };
        const restoreButton = () => { if (button) { button.disabled = false; button.textContent = '补齐封面…'; } };

        const index = HistoryViewIndex._index;
        const indexReady = !!(index && HistoryViewIndex._ready);
        const itemsByKey = indexReady ? (index.itemsByKey || {}) : {};

        // key -> { key, title, lastTs, coldIds: Set, cold }
        const candidates = new Map();
        const pick = (key, title, lastTs) => {
            const id = String(key || '').trim();
            if (!id || !CoverService.endpointOf(id)) return null;
            let entry = candidates.get(id);
            if (!entry) {
                entry = { key: id, title: title || '无标题', lastTs: 0, coldIds: new Set(), cold: false };
                candidates.set(id, entry);
            } else if ((!entry.title || entry.title === '无标题') && title) {
                entry.title = title;
            }
            entry.lastTs = Math.max(entry.lastTs || 0, Number(lastTs) || 0);
            return entry;
        };

        Object.keys(itemsByKey).forEach(key => {
            const item = itemsByKey[key];
            if (!item || item.pic) return;
            const entry = pick(key, item.title, item.lastTs);
            if (!entry) return;
            const ids = item._coldDatabaseIds || (item._coldDatabaseId ? [item._coldDatabaseId] : []);
            ids.filter(Boolean).forEach(id => entry.coldIds.add(id));
        });

        const coldNotes = [];
        let coldScanned = 0;
        coverFillOpening = true;
        let databases = [];
        try {
            databases = (ColdArchiveStore && typeof ColdArchiveStore.list === 'function')
                ? ColdArchiveStore.list().filter(meta => meta && !meta.unavailable)
                : [];
            for (const meta of databases) {
                sayButton(`正在读取冷库 ${meta.name || meta.id}…`);
                const result = await ColdArchiveStore.scanRecords(meta.id, {
                    onRow: row => {
                        const data = row?.data;
                        const key = String(row?.key || data?.key || '').trim();
                        // 容器与扁平记录的封面字段都叫 pic；已经有图的不用再列。
                        if (!key || !data || data.pic) return;
                        const entry = pick(key, data.title, data.lastTs);
                        if (!entry) return;
                        entry.coldIds.add(meta.id);
                        entry.cold = true;
                    }
                });
                coldScanned += Number(result?.scanned) || 0;
                if (result?.stopped === 'timeout' || result?.stopped === 'limit') {
                    coldNotes.push(`「${meta.name || meta.id}」只扫了 ${result.scanned} 条就${result.stopped === 'timeout' ? '超时' : '达到上限'}，可能仍有未列出的记录，稍后可再点一次`);
                }
            }
        } finally {
            coverFillOpening = false;
            restoreButton();
        }

        const missing = [...candidates.values()]
            .map(entry => ({
                key: entry.key,
                title: entry.title,
                lastTs: entry.lastTs,
                coldIds: [...entry.coldIds],
                cold: entry.cold
            }))
            .sort((a, b) => b.lastTs - a.lastTs);

        if (!missing.length) {
            alert(databases.length
                ? '热层与冷库里都没有需要补齐的记录了。'
                : '没有需要补齐的记录了。');
            return;
        }
        const coldCount = missing.filter(entry => entry.cold).length;

        // 耗时的构成：每条的间隔 + 一次接口往返（约 220ms），再除以并发。
        // 用户看到"还要多久、在等什么"就不会以为卡死；估算值会随实际速度修正。
        // 必须定义在面板 DOM 构造之前：面板说明里的休整与冷却时长也要用它格式化。
        const fmtSeconds = value => {
            const seconds = Math.max(0, Math.round(Number(value) || 0));
            if (seconds < 60) return `${seconds} 秒`;
            const minutes = Math.floor(seconds / 60);
            const rest = seconds % 60;
            return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`;
        };

        const mask = document.createElement('div');
        mask.className = 'bvh-cover-fill-mask';
        const panel = document.createElement('div');
        panel.className = 'bvh-cover-fill-panel';
        panel.innerHTML = `
            <div class="bvh-cover-fill-head">
                <span>补齐封面</span>
                <button type="button" data-close aria-label="关闭">✕</button>
            </div>
            <p class="bvh-cover-fill-note">共 <b>${missing.length}</b> 条记录缺少封面地址${coldCount ? `，其中 <b>${coldCount}</b> 条来自冷库归档` : ''}${databases.length ? `（本次扫描 ${databases.length} 个冷库、${coldScanned} 行）` : ''}。取消勾选即跳过该条；写入成功的条目不会再次列出，接口确认取不到的条目记入失败名单、本次会话内不再重复请求。${indexReady ? '' : '热层索引尚未就绪，本次只列出冷库归档记录；先打开一次历史记录页可以连热层记录一起列出。'}${coldNotes.length ? `冷库提示：${coldNotes.join('；')}。` : ''}补齐速度由并发与间隔决定，当前同时跑 <b>${Math.max(1, Math.min(24, Number(CONFIG.COVER_BATCH_CONCURRENCY) || 1))}</b> 条、每条之间停 <b>${Math.max(0, Number(CONFIG.COVER_BATCH_INTERVAL) || 0)}</b> 毫秒。接口配额按账号的<b>累计请求量</b>算，不是按瞬时速度算，所以每补 <b>${Math.max(0, Number(CONFIG.COVER_BATCH_CHUNK) || 0)}</b> 条会主动休整 <b>${fmtSeconds(Number(CONFIG.COVER_BATCH_REST) || 0)}</b>；一旦连续失败到 5 次，会先冷却再继续（第 1/2/3 次冷却依次约 ${fmtSeconds(Number(CONFIG.COVER_BATCH_COOL) || 0)}、${fmtSeconds((Number(CONFIG.COVER_BATCH_COOL) || 0) * 2)}、${fmtSeconds((Number(CONFIG.COVER_BATCH_COOL) || 0) * 4)}），三次冷却后仍被拒才停下。已写入的条目不会再请求一次，下次打开本面板只列还缺封面的。</p>
            <div class="bvh-cover-fill-actions">
                <button type="button" data-all>全选</button>
                <button type="button" data-none>全不选</button>
                <span class="bvh-cover-fill-picked" data-picked></span>
                <button type="button" data-start>开始补齐</button>
                <button type="button" data-stop hidden>停止</button>
            </div>
            <div class="bvh-cover-fill-progress" data-progress hidden></div>
            <ul class="bvh-cover-fill-list" data-list></ul>
        `;

        const listDom = panel.querySelector('[data-list]');
        const pickedLabel = panel.querySelector('[data-picked]');
        const progressDom = panel.querySelector('[data-progress]');

        const startBtn = panel.querySelector('[data-start]');
        const stopBtn = panel.querySelector('[data-stop]');
        const picked = new Set(missing.map(entry => entry.key));
        const coldIdsByKey = new Map(missing.map(entry => [entry.key, entry.coldIds]));
        const syncPicked = () => {
            if (pickedLabel) pickedLabel.textContent = `已选 ${picked.size} / ${missing.length}`;
        };

        missing.forEach(({ key, title, cold }) => {
            const li = document.createElement('li');
            const label = document.createElement('label');
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.checked = true;
            box.value = key;
            box.addEventListener('change', () => {
                if (box.checked) picked.add(key); else picked.delete(key);
                syncPicked();
            });
            const keySpan = document.createElement('span');
            keySpan.className = 'bvh-cover-fill-key';
            keySpan.textContent = key;
            const titleSpan = document.createElement('span');
            titleSpan.className = 'bvh-cover-fill-title';
            titleSpan.textContent = title;
            // 冷库归档的记录热层里已经没有副本，补的时候要走数据库那条写入路径，
            // 标出来让用户知道为什么这条不在列表里见过。
            if (cold) {
                const flag = document.createElement('span');
                flag.className = 'bvh-cover-fill-cold';
                flag.textContent = '冷库';
                label.append(box, keySpan, flag, titleSpan);
            } else {
                label.append(box, keySpan, titleSpan);
            }
            li.appendChild(label);
            listDom.appendChild(li);
        });
        syncPicked();

        const close = () => mask.remove();
        panel.querySelector('[data-close]')?.addEventListener('click', close);
        mask.addEventListener('click', event => { if (event.target === mask) close(); });
        panel.querySelector('[data-all]')?.addEventListener('click', () => {
            picked.clear();
            missing.forEach(entry => picked.add(entry.key));
            listDom.querySelectorAll('input[type="checkbox"]').forEach(box => { box.checked = true; });
            syncPicked();
        });
        panel.querySelector('[data-none]')?.addEventListener('click', () => {
            picked.clear();
            listDom.querySelectorAll('input[type="checkbox"]').forEach(box => { box.checked = false; });
            syncPicked();
        });
        stopBtn?.addEventListener('click', () => { CoverService.abort(); });

        startBtn?.addEventListener('click', async () => {
            const keys = [...picked];
            if (!keys.length) { alert('一条都没选，没法补。'); return; }
            const width = Math.max(1, Math.min(24, Number(CONFIG.COVER_BATCH_CONCURRENCY) || 1));
            const gap = Math.max(0, Number(CONFIG.COVER_BATCH_INTERVAL) || 0);
            const estimatedSeconds = keys.length * (gap + 220) / width / 1000;
            const startedAt = Date.now();
            startBtn.disabled = true;
            startBtn.textContent = '补齐中…';
            stopBtn.hidden = false;
            progressDom.hidden = false;
            progressDom.textContent = `0 / ${keys.length} · 预计 ${fmtSeconds(estimatedSeconds)}`
                + `（并发 ${width}、间隔 ${gap}ms，可随时停止）`;
            const result = await CoverService.fillMany(keys, {
                coldIdsOf: key => coldIdsByKey.get(key) || [],
                onProgress: ({ done, total, filled, failed, stopped, stopReason, coolingSeconds, coolingAttempt, resting, reasons }) => {
                    if (!done) return; // 首帧已经写过预计耗时，别被 0/总数 覆盖掉
                    const elapsed = (Date.now() - startedAt) / 1000;
                    const eta = elapsed > 0 && done > 0 ? elapsed / done * (total - done) : estimatedSeconds;
                    const why = Array.isArray(reasons) && reasons.length ? ` · 最近原因：${reasons.join('、')}` : '';
                    // 冷却与休整要写明「在等什么、等多久」，不然看起来和卡死一样。
                    const phase = coolingSeconds
                        ? ` · 被限流，冷却中 剩 ${fmtSeconds(coolingSeconds)}（第 ${coolingAttempt} 次，冷却后自动继续）`
                        : resting ? ' · 分段休整中' : '';
                    progressDom.textContent = `${done} / ${total} · 成功 ${filled} · 失败 ${failed}`
                        + ` · 已用 ${fmtSeconds(elapsed)} · 剩余约 ${fmtSeconds(eta)}`
                        + phase
                        + (stopped && stopReason === 'throttled' ? ' · 已停止：冷却后仍被限流，过一段时间再点「再补一次」' : '')
                        + why;
                }
            });
            startBtn.disabled = false;
            startBtn.textContent = '再补一次';
            stopBtn.hidden = true;
            progressDom.textContent = `完成：成功 ${result.filled} 条，失败 ${result.failed} 条，共 ${result.total} 条。`
                + (result.cooled ? `期间被限流冷却 ${result.cooled} 次。` : '')
                + (result.stopped && result.stopReason === 'throttled'
                    ? '中途因持续被限流停止：已补的都已写入，剩下的过一段时间再点「再补一次」即可，不会重复请求已完成的条目。'
                    : '')
                + (Array.isArray(result.reasons) && result.reasons.length ? ` 最近原因：${result.reasons.join('、')}` : '');
            try { refreshOpenHistoryLists(); } catch (_) { /* 列表没打开时忽略 */ }
            // 已经补到的条目当场划掉；索引可能还没刷新，所以以本次写入成功的键为准。
            const doneKeys = new Set(Array.isArray(result.filledKeys) ? result.filledKeys : []);
            listDom.querySelectorAll('li').forEach(li => {
                const box = li.querySelector('input[type="checkbox"]');
                const key = box?.value;
                if (key && doneKeys.has(key)) {
                    box.checked = false;
                    box.disabled = true;
                    li.classList.add('is-done');
                    picked.delete(key);
                }
            });
            syncPicked();
        });

        mask.appendChild(panel);
        document.body.appendChild(mask);
    }

    // 启动时检查本地记录格式，只在归一化结果确有变化时写回。
    // 【模块 M35 · 运维层：批量规范化本地记录】
    // 遍历现有本地记录并使用统一规范化规则修整旧字段、快照结构和容器/分集形态。
    // 该过程服务于兼容性维护，不能把索引缓存当作原始记录来源。
    // ── 封面服务（5.16.0）──
    // 【模块 M38 · 采集层：封面链接的获取与批量补齐】
    //
    // 只处理"链接"，不碰图片本体。职责有三块：
    //   1. 按记录键拼出对应的官方接口，拿到封面地址；
    //   2. 把地址写回正确的存储位置（分 P / 分集要落进容器里的那个 part）；
    //   3. 批量补齐时的排队、限速、失败短路。
    //
    // 为什么不用 wbi 签名：实测 x/web-interface/view、pgc/view/web/season、
    // live Room/get_info 三个接口都能直接调，加签名只会多一层失败可能。
    const CoverService = {
        // 本会话内已经确认拿不到封面的键。放在内存里不落盘：
        // 下次打开浏览器值得再试一次，但没有必要在同一次浏览里反复打接口。
        _failed: new Set(),
        _lastError: new Map(),
        // 失败分类：'gone' 表示这条本来就没有封面（已删视频、接口无封面、记录找不到），
        // 不该算进"连续失败"，否则几条死记录就能把整批补齐打断。
        // 'throttled' 表示网络异常、412/403/429 这类可疑限流，才累计。
        _lastKind: new Map(),
        _inflight: new Map(),
        _aborted: false,
        // 批量补齐进行中的标记：这期间不接列表渲染的自动补，避免刷新与排队互相触发。
        _batching: false,

        // 记录键 → 官方接口。不认识的键返回空串，调用方直接跳过。
        endpointOf(key) {
            const raw = String(key || '').trim();
            if (!raw) return '';
            if (/^BV[0-9A-Za-z]+(?:\?p=\d+)?$/.test(raw)) {
                // 多 P 视频的每一 P 共用视频主封面，所以接口只认 BV 本身。
                const bv = raw.split('?')[0];
                return `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bv)}`;
            }
            const ep = raw.match(/^ep(\d+)$/i);
            if (ep) return `https://api.bilibili.com/pgc/view/web/season?ep_id=${ep[1]}`;
            const ss = raw.match(/^ss(\d+)$/i);
            if (ss) return `https://api.bilibili.com/pgc/view/web/season?season_id=${ss[1]}`;
            const live = raw.match(/^live(\d+)$/i);
            if (live) return `https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${live[1]}`;
            return '';
        },

        // 三个接口的封面字段位置各不相同，统一在这里挑。
        pickFromJson(json) {
            if (!json || Number(json.code) !== 0) return '';
            const data = json.data && typeof json.data === 'object' ? json.data : {};
            const result = json.result && typeof json.result === 'object' ? json.result : {};
            return data.pic || result.cover || data.user_cover || data.keyframe || '';
        },

        // 请求一次封面地址。失败抛异常，由上层决定要不要算"这个键没戏"。
        async fetchCover(key) {
            const url = this.endpointOf(key);
            if (!url) return '';
            const response = await fetch(url, { credentials: 'include', cache: 'no-store' });
            if (!response.ok) {
                const error = new Error(`HTTP ${response.status}`);
                error.status = response.status;
                throw error;
            }
            return normalizeCoverUrl(this.pickFromJson(await response.json()));
        },

        // 找出这条记录真实存放的存储键。
        // 分 P（BV?p=N）实际存在 BV 容器里，分集（epN）实际存在 ss 容器里，
        // 直接拿记录键去写会读不到原记录、还会凭空造一条同名扁平记录。
        // 键枚举走 StorageRouter 而不是 GM_listValues：DB 主存模式下记录不在 GM 里，
        // 只查 GM 会把所有记录都判成"不存在"，表现就是补齐永远失败。
        storageKeysOf(key) {
            const list = [];
            const push = value => {
                const text = String(value || '').trim();
                if (text && !list.includes(text)) list.push(text);
            };
            push(key);
            push(RecordKey.getGroupKey(key));
            if (RecordKey.isEpisodeKey(key)) {
                // 容器键不依赖当前页面能不能读到 ep 链接：直接在所有季容器里按 parts 的 epKey 反查。
                const epKey = String(key).toLowerCase();
                try {
                    const seasonKeys = StorageRouter.listValues().filter(name => RecordKey.isSeasonKey(name));
                    for (const seasonKey of seasonKeys) {
                        const container = StorageRouter.getValue(seasonKey, null);
                        const parts = Array.isArray(container?.parts) ? container.parts : [];
                        if (parts.some(part => String(part?.epKey || part?.bv || '').toLowerCase() === epKey)) {
                            push(String(seasonKey).toLowerCase());
                            break;
                        }
                    }
                } catch (_) { /* 存储没就绪时按只有自身键处理，批量补齐会再试 */ }
            }
            return list;
        },

        // 判断某条记录当前能不能读到（热层 GM 或 DB 主存缓存都算）。
        hasRecord(storageKey) {
            try {
                const value = StorageRouter.getValue(storageKey, null);
                return !!value && typeof value === 'object';
            } catch (_) {
                return false;
            }
        },

        // 把封面贴进一条记录的副本里；没有可改的地方返回 null。
        // 分 P 记录要 bv 与 p 同时对得上，否则会把封面写到同一视频的别的 P 上。
        _patchCover(raw, next, target, bvOnly, targetP) {
            if (!raw || typeof raw !== 'object') return null;
            if (Array.isArray(raw.parts)) {
                let hitPart = false;
                const parts = raw.parts.map(part => {
                    if (!part || typeof part !== 'object' || part.pic) return part;
                    const ident = String(part.epKey || part.bv || part.key || '').toLowerCase();
                    const hit = ident === target || (targetP > 0 && ident === bvOnly && Number(part.p) === targetP);
                    if (!hit) return part;
                    hitPart = true;
                    return { ...part, pic: next };
                });
                if (hitPart) return { ...raw, parts };
                // 分集没命中（比如键就是容器键本身）——写到容器级兜底。
                return raw.pic ? null : { ...raw, pic: next };
            }
            return raw.pic ? null : { ...raw, pic: next };
        },

        // 把封面写回热层记录（GM 或 DB 主存）。已经有封面的不动，避免每次渲染都重写一遍。
        async writeCover(key, cover) {
            const next = normalizeCoverUrl(cover);
            if (!next) return false;
            const target = String(key || '').toLowerCase();
            const bvOnly = target.split('?')[0];
            const pMatch = target.match(/[?&]p=(\d+)/);
            const targetP = pMatch ? Number(pMatch[1]) : 0;
            for (const storageKey of this.storageKeysOf(key)) {
                if (!this.hasRecord(storageKey)) continue;
                let changed = false;
                await RecordStore.updateCommitted(storageKey, raw => {
                    const patched = this._patchCover(raw, next, target, bvOnly, targetP);
                    if (!patched) return raw;
                    changed = true;
                    return patched;
                });
                if (changed) return true;
            }
            return false;
        },

        // 归档进冷库的记录不在热层，走这条路：按冷库 id 逐库合并更新。
        // silent 默认开着：补封面是批量任务，不能让每条写入都触发一次整表刷新。
        async writeCoverToCold(coldIds, key, cover, { silent = true } = {}) {
            const list = Array.isArray(coldIds) ? coldIds.filter(Boolean) : [];
            if (!list.length) return false;
            const next = normalizeCoverUrl(cover);
            if (!next) return false;
            const target = String(key || '').toLowerCase();
            const bvOnly = target.split('?')[0];
            const pMatch = target.match(/[?&]p=(\d+)/);
            const targetP = pMatch ? Number(pMatch[1]) : 0;
            let changed = false;
            try {
                await ColdArchiveStore.updateMergedRecord(list, key, data => {
                    const patched = this._patchCover(data, next, target, bvOnly, targetP);
                    if (!patched) return data;
                    changed = true;
                    return patched;
                }, { silent });
            } catch (_) {
                return false;
            }
            return changed;
        },

        // 记一条"这个键彻底没戏"，并把原因留到面板上，用户能看出是接口拒绝还是记录找不到。
        _giveUp(id, reason, kind = 'unknown') {
            this._failed.add(id);
            this._lastKind.set(id, kind);
            if (reason) this._lastError.set(id, String(reason).slice(0, 80));
            return false;
        },

        // 补一条。同一键并发调用会共享同一个请求，不会打两次接口。
        // coldIds 是这条记录所在冷库的 id 列表，热层找不到时用它兜底。
        fillOne(key, coldIds = []) {
            const id = String(key || '').trim();
            if (!id || this._failed.has(id)) return Promise.resolve(false);
            if (this._inflight.has(id)) return this._inflight.get(id);
            const task = (async () => {
                try {
                    const cover = await this.fetchCover(id);
                    if (!cover) return this._giveUp(id, '接口未返回封面', 'gone');
                    let ok = await this.writeCover(id, cover);
                    if (!ok) ok = await this.writeCoverToCold(coldIds, id, cover);
                    if (ok) {
                        this._lastError.delete(id);
                        this._lastKind.delete(id);
                        return true;
                    }
                    return this._giveUp(id, '记录不在热层也没有可用的冷库副本', 'gone');
                } catch (error) {
                    const status = Number(error?.status) || 0;
                    // 412 / 403 / 429 与纯网络异常都按可疑限流处理；其余 4xx 视为这条没有封面。
                    const throttled = !status || status === 412 || status === 403 || status === 429 || status >= 500;
                    const reason = String(error?.message || error || '请求失败');
                    if (devModeCached()) {
                        try { console.debug(`${TAG} [封面] 取不到 ${id}：`, reason); } catch (_) {}
                    }
                    return this._giveUp(id, reason, throttled ? 'throttled' : 'gone');
                } finally {
                    this._inflight.delete(id);
                }
            })();
            this._inflight.set(id, task);
            return task;
        },

        // 列表渲染时按需补：一次最多补 limit 条，且不阻塞渲染。
        // 失败了会被 _failed 记住，不会每次展开列表都重打一次。
        // 入参兼容两种形态：记录键字符串，或 { key, coldIds } 对象（冷库条目要用后者）。
        backfillFromList(entries, limit = 6) {
            if (!CONFIG.COVER_RECORD || !CONFIG.COVER_SHOW) return [];
            // 批量补齐进行中时不接列表渲染的自动补：写库会触发刷新，刷新又渲染、渲染又排队，
            // 两者叠在一起就是"一直跳"的自激循环。
            if (this._batching) return [];
            const pending = (Array.isArray(entries) ? entries : [])
                .map(entry => (entry && typeof entry === 'object'
                    ? { key: String(entry.key || '').trim(), coldIds: entry.coldIds || entry._coldDatabaseIds || [] }
                    : { key: String(entry || '').trim(), coldIds: [] }))
                .filter(item => item.key && !this._failed.has(item.key))
                .slice(0, Math.max(0, limit));
            pending.forEach(item => { this.fillOne(item.key, item.coldIds); });
            return pending.map(item => item.key);
        },

        // 批量补齐。keys 是用户在面板里勾选的键；中途可 abort()。
        async fillMany(keys, { onProgress = null, coldIdsOf = null } = {}) {
            const list = [...new Set((Array.isArray(keys) ? keys : [])
                .map(key => String(key || '').trim())
                .filter(Boolean))];
            this._aborted = false;
            this._batching = true;
            this._stopReason = '';
            const total = list.length;
            let done = 0, filled = 0, failed = 0, consecutiveFail = 0;
            const filledKeys = [];
            const gap = Math.max(0, Number(CONFIG.COVER_BATCH_INTERVAL) || 0);
            // 上限放到 24：实测这个接口在高并发下仍不触发 412，
            // 慢的时候用户可以在控制台把 COVER_BATCH_CONCURRENCY 调高，不会被硬夹回去。
            const width = Math.max(1, Math.min(24, Number(CONFIG.COVER_BATCH_CONCURRENCY) || 1));
            // 累计量才是触发 412 的主因（实测补到约三千条开始被拒），
            // 所以除了调速率，还要在途中主动松手、撞墙后退让。
            const maxFail = Math.max(1, Number(CONFIG.COVER_BATCH_MAX_FAIL) || 5);
            const chunk = Math.max(0, Number(CONFIG.COVER_BATCH_CHUNK) || 0);
            const restSeconds = Math.max(0, Number(CONFIG.COVER_BATCH_REST) || 0);
            const coolSeconds = Math.max(0, Number(CONFIG.COVER_BATCH_COOL) || 0);
            const maxCool = Math.max(0, Number(CONFIG.COVER_BATCH_MAX_COOL) || 0);
            let coolCount = 0;
            const state = { coolingUntil: 0, coolingAttempt: 0, resting: false };
            const report = () => {
                try {
                    const left = state.coolingUntil ? Math.max(1, Math.ceil((state.coolingUntil - Date.now()) / 1000)) : 0;
                    onProgress?.({
                        done, total, filled, failed,
                        stopped: this._aborted,
                        stopReason: this._stopReason,
                        coolingSeconds: left,
                        coolingAttempt: state.coolingAttempt,
                        resting: state.resting,
                        // 最近三条失败原因，用来判断是限流、没这条记录还是接口改结构
                        reasons: [...this._lastError.values()].slice(-3)
                    });
                } catch (_) {}
            };
            report();

            // 可中断的等待：点「停止」立刻返回，不用等冷却或休整走完。
            const wait = ms => new Promise(resolve => {
                const until = Date.now() + Math.max(0, ms);
                const tick = () => {
                    if (this._aborted || Date.now() >= until) { resolve(); return; }
                    setTimeout(tick, Math.min(500, Math.max(0, until - Date.now())));
                };
                tick();
            });

            const queue = list.slice();
            // 分段休整：每补完 chunk 条主动歇一次，把累计请求摊薄。
            // 多个 worker 共享同一道闸，先到的负责开门，其余在门外等。
            let restedAt = 0;
            let restGate = null;
            const restIfNeeded = async () => {
                if (!chunk || !restSeconds || done - restedAt < chunk) return;
                if (restGate) { await restGate; return; }
                restedAt = done;
                state.resting = true;
                report();
                restGate = wait(restSeconds * 1000).then(() => {
                    state.resting = false;
                    restGate = null;
                    report();
                });
                await restGate;
            };
            // 冷却重试：连续失败到阈值时先退让再继续，最多 maxCool 次。
            // 光冷却不够：被 412 的键已经从队列里取走了，冷却完必须放回队列，
            // 否则"冷却后重试"只是空转。所以失败时把这些键攒下来，冷却结束统一重新排队。
            // 一次碰壁就把整批丢掉、让用户从头再来，是最伤人的做法。
            const throttledKeys = [];
            let coolGate = null;
            const coolDown = async () => {
                if (coolGate) { await coolGate; return true; }
                if (coolCount >= maxCool || !coolSeconds) return false;
                coolCount += 1;
                const ms = coolSeconds * 1000 * Math.pow(2, coolCount - 1);
                state.coolingUntil = Date.now() + ms;
                state.coolingAttempt = coolCount;
                report();
                coolGate = wait(ms).then(() => {
                    state.coolingUntil = 0;
                    coolGate = null;
                });
                await coolGate;
                if (this._aborted) return false;
                consecutiveFail = 0;
                // 清掉"被限流"的失败记忆，再把键塞回队列；计数同步回退，
                // 进度会往回退一小格，这是真实情况（这批要重来）。
                this.resetFailures('throttled');
                const retry = throttledKeys.splice(0);
                if (retry.length) {
                    done = Math.max(0, done - retry.length);
                    failed = Math.max(0, failed - retry.length);
                    queue.push(...retry);
                }
                report();
                return true;
            };

            const worker = async () => {
                while (queue.length && !this._aborted) {
                    const key = queue.shift();
                    let ok = false;
                    try {
                        ok = await this.fillOne(key, typeof coldIdsOf === 'function' ? (coldIdsOf(key) || []) : []);
                    } catch (_) {
                        ok = false;
                    }
                    done += 1;
                    if (ok) { filled += 1; filledKeys.push(key); consecutiveFail = 0; } else {
                        failed += 1;
                        // 只有可疑限流才累计连续失败；"这条本来没封面"不该打断整批。
                        if (this._lastKind.get(key) !== 'gone') {
                            consecutiveFail += 1;
                            throttledKeys.push(key);
                        }
                    }
                    report();
                    if (consecutiveFail >= maxFail) {
                        if (await coolDown()) continue;
                        this._stopReason = 'throttled';
                        this._aborted = true;
                        break;
                    }
                    await restIfNeeded();
                    if (queue.length && !this._aborted && gap) await wait(gap);
                }
            };
            try {
                await Promise.all(Array.from({ length: width }, () => worker()));
            } finally {
                this._batching = false;
            }
            report();
            return {
                total, done, filled, failed,
                stopped: this._aborted,
                stopReason: this._stopReason,
                cooled: coolCount,
                filledKeys,
                reasons: [...this._lastError.values()].slice(-3)
            };
        },

        abort() {
            this._aborted = true;
        },

        // 用户在设置里重新打开开关时，清掉失败记忆，允许再试一次。
        // 传 'throttled' 只清被限流的那一批：冷却结束后它们值得再试，
        // 而"这条本来就没封面"（gone）不该被反复请求。
        resetFailures(kind = null) {
            if (!kind) {
                this._failed.clear();
                this._lastError.clear();
                this._lastKind.clear();
                return;
            }
            for (const id of [...this._failed]) {
                if (this._lastKind.get(id) === kind) {
                    this._failed.delete(id);
                    this._lastError.delete(id);
                    this._lastKind.delete(id);
                }
            }
        },
    };

    function normalizeAllLocalRecords() {
        let fixed = 0;
        GM_listValues().filter(k => RecordKey.isRecordKey(k)).forEach(key => {
            const oldValue = GM_getValue(key);
            const current = RecordNormalizer.normalize(oldValue);
            if (!current) return;
            if (JSON.stringify(oldValue) !== JSON.stringify(current)) {
                RecordStore.set(key, current);
                fixed++;
            }
        });
        return fixed;
    }

    // 启动时自动整理本地记录，但绝不自动删除记录。
    // 没有观看事实的记录只标记 emptyRecord=true，保留原始键、标题、作者和合集信息，
    // 供后续合集扫描与本地分集匹配使用。是否删除必须由用户在设置/清理操作中主动决定。
    // 【模块 M36 · 运维层：启动阶段的本地数据修复与清理】
    // 执行有版本标记保护的一次性修复，以及必要的无效/过期数据整理，避免每次启动重复执行同一迁移。
    // 清理条件应与长期记录、短观看记录各自的保留规则一致。
    function repairAndCleanLocalRecords() {
        const doneVersion = Number(GM_getValue(LOCAL_DATA_REPAIR_VERSION_KEY, 0)) || 0;
        if (doneVersion >= 2) return { skipped: true, deletedEmpty: 0, markedEmpty: 0 };

        let markedEmpty = 0;
        let normalizedCount = 0;
        const keys = GM_listValues().filter(key => RecordKey.isRecordKey(key));
        try {
            for (const key of keys) {
                const raw = GM_getValue(key, null);
                const record = RecordNormalizer.normalize(raw);
                if (!record) continue;

                if (record.emptyRecord) markedEmpty++;
                if (JSON.stringify(raw) !== JSON.stringify(record)) {
                    RecordStore.set(key, record);
                    normalizedCount++;
                }
            }

            HistoryViewIndex.reset();
            RecordStore.clearIndex();
            GM_setValue(LOCAL_DATA_REPAIR_VERSION_KEY, 2);
            const result = { skipped: false, scanned: keys.length, deletedEmpty: 0, markedEmpty, normalized: normalizedCount };
            console.info(`${TAG} [本地数据整理] 扫描=${result.scanned}，标记空记录=${markedEmpty}，删除记录=0，格式归一=${normalizedCount}`);
            return result;
        } catch (error) {
            console.error(`${TAG} [本地数据整理] 未完整完成，下次启动会重试：`, error);
            return { skipped: false, deletedEmpty: 0, markedEmpty, normalized: normalizedCount, error };
        }
    }

    // 容器标题对齐每个标签页只跑一次，避免反复读冷库。
    let siblingTitleSyncDone = false;

    // ── 入口：注入样式 → 加载设置 → 注册菜单 → 归一化存量记录 → 启动各子系统 ──
    // 【模块 M37 · 入口层：脚本启动入口】
    // 在页面 DOM 可用后按顺序加载设置、注入样式、初始化存储/索引、执行必要的数据修复，
    // 再根据当前页面类型启动播放采集、卡片标记、悬浮窗或历史页面 UI。
    // 页面专属功能由这里统一调度，避免在不相关页面重复安装监听器或渲染界面。
    async function mainInit() {
        injectStyle();
        loadSettings();
        // 按钮高度是纯显示偏好，存在独立键里，和 CONFIG 的“保存设置”互不影响；这里先应用一次，
        // 保证首屏的历史页面板就是这个高度，不必等打开设置页。
        applyHpActionsHeight(readHpActionsHeight());
        registerMenus();

        if (CONFIG.COLD_PRIMARY_MODE) {
            try { await StorageRouter.initialize(); }
            catch (_) { /* StorageRouter logs the failure and keeps GM records available for recovery. */ }
        }

        normalizeAllLocalRecords();
        repairAndCleanLocalRecords();
        updateCleanupButtonLabels();

        StorageApi.cleanShortWatchRecords();
        setInterval(() => StorageApi.cleanShortWatchRecords(), 6 * 3600 * 1000);

        RecordStore.initRemoteListener();

        // 启动收尾后回刷根节点配色，并在油猴首读为空时按递增间隔重试几次：
        // 浏览器长时间闲置后扩展刚被唤醒，首次 GM_getValue 可能返回空，主题就先落在默认粉，只有下次刷新才对。
        // 首屏颜色由页面镜像保证，这里只负责把油猴里的权威值补上；读到有效值即停，不干扰用户真的选粉色。
        const THEME_READY_RETRY_MS = [500, 1500, 4000, 8000];
        const syncThemeUntilReady = (attempt = 0) => {
            try { applyColorTheme(readColorTheme()); } catch (_) { /* 主题兜底失败可忽略 */ }
            if (GM_getValue(COLOR_THEME_SETTINGS_KEY, null)) return;
            const delay = THEME_READY_RETRY_MS[attempt];
            if (delay === undefined) return;
            setTimeout(() => syncThemeUntilReady(attempt + 1), delay);
        };
        setTimeout(() => syncThemeUntilReady(0), 300);

        PageRecorderController.start();

        if (location.href.startsWith('https://www.bilibili.com/history')) {
            if (window.indexedDB) {
                try { await ColdArchiveStore.reconcileDirectory(); }
                catch (error) { console.warn(`${TAG} 冷库目录校验失败：`, error); }
                // 同 collectionKey 下有多个容器时对齐标题：跨 BV 合集每个 BV 一个容器，
                // 有的容器标题被填成分集视频名，靠这一趟用合集级标题统一。每个标签页只跑一次。
                if (!siblingTitleSyncDone) {
                    siblingTitleSyncDone = true;
                    setTimeout(async () => {
                        try {
                            await reconcileCollectionTitlesNow();
                        } catch (error) {
                            console.warn(`${TAG} 容器标题对齐未完成：`, error);
                        }
                    }, 1800);
                }
                const lastRun = Number(GM_getValue(COLD_ARCHIVE_RUN_KEY, 0)) || 0;
                const intervalMs = Math.max(1, CONFIG.COLD_ARCHIVE_INTERVAL_DAY) * 86400000;
                const archiveDue = !lastRun || Date.now() - lastRun >= intervalMs;
                // 热层延迟删除与归档周期解耦：过了保留期就该清，不必等下一次归档。
                // 只有在“本次归档会顺带处理”时才跳过这次独立释放，避免同一批记录被处理两遍。
                const archiveWillRun = CONFIG.COLD_ARCHIVE_ENABLED && CONFIG.COLD_ARCHIVE_AGE_DAY > 0 && archiveDue;
                const holdDue = !StorageRouter.isPrimaryMode() && Object.keys(ColdArchiveStore.readHold()).length > 0;
                if (holdDue && !archiveWillRun) {
                    setTimeout(async () => {
                        try {
                            const keys = Object.keys(ColdArchiveStore.readHold());
                            const released = await StorageOperations.run(keys, () => ColdArchiveStore.releaseHeldRecords({}));
                            if (released.released) {
                                console.info(`${TAG} 热层延迟删除：${released.released} 条`);
                                refreshOpenHistoryLists(true);
                            }
                        } catch (error) {
                            reportError('E4002', String(error?.message || error), { where: 'releaseHold', silent: true });
                        }
                    }, 1500);
                }
                if (CONFIG.COLD_ARCHIVE_ENABLED && CONFIG.COLD_ARCHIVE_AGE_DAY > 0 && archiveDue) {
                    setTimeout(async () => {
                        try {
                            const meta = await ColdArchiveApi.ensureDefault();
                            const result = await ColdArchiveStore.archiveOldRecords({ ageDays: CONFIG.COLD_ARCHIVE_AGE_DAY, targetId: meta.id });
                            console.info(`${TAG} 自动归档完成：${result.held} 条待延迟删除；${result.released?.released || 0} 条热层副本已删除；跳过失联库 ${result.unavailableDatabases?.length || 0} 个`);
                        } catch (error) {
                            reportError('E4002', String(error?.message || error), { where: 'autoArchive', silent: true });
                            console.warn(`${TAG} 自动归档失败，热层数据保留：`, error);
                        }
                    }, 1500);
                }
            }
            HistoryPageUI.init();
            startHistoryAutoSync();
            return;
        }

        startCardBadgeRenderer();
    }

    mainInit().catch(error => console.error(`${TAG} 脚本初始化失败：`, error));
})(GM_getValue, GM_setValue, GM_deleteValue, GM_listValues);
