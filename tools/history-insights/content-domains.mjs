/**
 * 内容域词表（本地规则分类器）。
 *
 * 背景：B 站历史备份中多数记录的 mediaType 为“视频”，mediaTags 基本为空，
 * 不存在可直接用于雷达图的分类字段。因此以人工整理的中文内容域词表对标题、
 * 标签与作者名打分，将记录归入六个固定内容域之一。
 *
 * 判定规则的演进：
 *   2.0：清除单字词与泛词；同一词只计一次；引入最低分与领先幅度两道门槛。
 *   2.1：在 2.0 基础上提高判定覆盖面，改动集中在三处。
 *     1. 排序时强词命中数优先于分数。此前若某域仅由弱词堆分超过仅含强词的域，
 *        强词会被压成次高分并被领先幅度判据挡掉（如“原神角色预告”对“影视”）。
 *     2. 领先幅度判据只在次高分同样含强词时生效；次高分全部来自弱词时，
 *        其证据强度低于最高分，不再构成歧义。
 *     3. 无强词命中时，允许由两个以上弱词共同成立（需同时满足最低分与弱词数量），
 *        用于覆盖“英语听力为什么听不懂”这类缺少强词但领域明确的长标题。
 *     4. 标题与标签均无法判定时，以作者名作为次级依据：B 站创作者领域相对固定，
 *        “西木科普馆”“王者荣耀吕傲天”一类名称可直接给出领域。
 *
 * 2.2：修标签通道的两处系统性偏差。
 *     1. 平台活动话术（“动画种草激励计划”“火影手游高能团”“必剪创作”）不是内容描述，
 *        按原规则参与打分会让同一个活动下的视频成片倒向某一域，这里单独剔除。
 *     2. 形态优先于作品名：同一 IP 会有动画、手游、二创解说多种形态，标签里的品类词
 *        （游戏/番剧/电影/音乐……）比作品名更能确定形态，命中时由品类所属域胜出。
 *
 * 分类为规则打分而非模型推断；三条通道均无法判定时记为未归类，界面显示覆盖率。
 */

/**
 * 平台活动与投稿话术标签。这类标签描述的是参与了什么活动，不描述内容，
 * 但常含“动画”“游戏”等词，参与打分会把整批活动投稿拉向同一域。
 * 单独剔除，不进入任何域的词表匹配。
 */
export const NOISE_TAG_PATTERNS = [
  /激励计划/, /征集令/, /征集/, /挑战赛/, /高能团/, /必剪创作/, /投稿/,
  /创作激励/, /活动/, /大赛/, /周年/, /官方/, /up主/, /up\s*主/, /合集/, /第[一二三四五六七八九十\d]+期/,
  /动画剧场/, /创作营/, /作者团/, /扶持计划/
];

/** 判断单个标签是否为平台活动话术。 */
export function isNoiseTag(tag) {
  const text = String(tag || '').trim();
  if (!text) return true;
  return NOISE_TAG_PATTERNS.some(pattern => pattern.test(text));
}

/**
 * 内容形式词与称谓词。它们说明「这条内容怎么做的」而不是「讲什么」：
 * “奇异博士”会命中“博士”，“架子鼓教学”会命中“教学”。
 * 标签本身很短，单个形式词就足以定域，误差比标题通道大得多，因此标签通道先剔除。
 */
export const FORM_TAG_WORDS = [
  '博士', '教授', '教学视频', '教学', '教程视频', '教程', '讲解', '解析', '盘点',
  '测评', '评测', '分享', '推荐', '记录', '原创', '新人', '挑战', '测试', '素材'
];

/**
 * 形态词：说明「这是什么形态的内容」，与其所属内容域对应。
 * 命中数最多的域在标签判定里优先于靠作品名得分的域。
 */
export const CATEGORY_HINTS = {
  game: ['游戏', '手游', '端游', '单机', '网游', '电竞', '联机', 'steam', '主机', 'switch', 'ps5', 'galgame', '格斗', '决斗', '对局', '抽卡', '上分', '副本', '通关'],
  media: ['番剧', '动画', '动漫', '电影', '电视剧', '剧集', '综艺', '剧场版', '特摄', '漫画', '短片', '预告'],
  music: ['音乐', '歌曲', '歌单', '翻唱', '纯音乐', '伴奏', '演奏', '说唱', '电音', '爵士', '专辑'],
  tech: ['数码', '硬件', '显卡', 'cpu', '芯片', '编程', '代码', '人工智能', '大模型', '软件', '电脑', '笔记本', '耳机', '相机', '路由', '服务器', '科技'],
  knowledge: ['科普', '科学', '历史', '物理', '化学', '数学', '医学', '心理', '经济', '法律', '教育', '纪录', '知识'],
  life: ['美食', '做饭', '探店', '旅行', '健身', '宠物', '穿搭', 'vlog', '篮球', '足球', '钓鱼', '露营', '生活']
};

export const DOMAINS = [
  {
    id: 'music',
    name: '音乐',
    color: '#10B981',
    keywords: [
      '音乐', '歌曲', '歌单', '单曲', '循环歌单', '翻唱', '清唱', '唱歌', '歌手', '歌姬', '歌词',
      '无损', '母带', '音质', '音源', '纯音乐', '背景音乐', '伴奏', '旋律', '电音', '摇滚', '民谣',
      '说唱', '爵士', '古典乐', '钢琴', '吉他', '小提琴', '二胡', '古筝', '琵琶', '演奏', '弹唱',
      '演唱会', '音乐节', '合唱', '声乐', '音乐剧', '交响', '舞蹈', '翻跳', '宅舞', '编舞', '街舞',
      '女团', '男团', 'kpop', 'vocaloid', '初音', 'ost', '主题曲', '片尾曲', '插曲', '唱见', '调音',
      '混音', '华语', '粤语', '情歌', '老歌', '金曲', '专辑', '乐评', '和声', '音色', 'remix',
      '演奏会', '音乐现场', '歌单推荐', '单曲循环', '翻弹', '哼唱', '歌词版', '唱法', '唱功',
      'dj版', '慢速版', '0.9x', '伴奏版', '翻唱版', '周杰伦', '填词', '编曲', '器乐',
      // 2.1：真实数据中高频出现、此前未覆盖的词
      '小曲', 'の小曲', '林俊杰', '陈奕迅', '周深', '邓紫棋', '歌ってみた', '唱见翻唱',
      // 2.2：乐器与乐器教学（“架子鼓教学”此前只命中形式词，被归进知识科普）
      '架子鼓', '打鼓', '鼓手', '鼓组', '贝斯', '电吉他'
    ],
    weakKeywords: [
      'dj', 'mv', 'amv', 'live', '现场', '神曲', '热门歌曲', '纯享', 'beat', '鼓点', '大合唱',
      '纯享版', '完整版'
    ]
  },
  {
    id: 'game',
    name: '游戏',
    color: '#06B6D4',
    keywords: [
      '游戏', '实况', '攻略', '通关', '无伤', '速通', 'boss', '副本', '战力', '抽卡', '卡池',
      '满命', '命座', '深渊', '圣遗物', '原神', '崩坏', '星穹铁道', '绝区零', '鸣潮', '燕云十六声',
      '塞尔达', '宝可梦', '王者荣耀', '英雄联盟', 'lol', 'dota', '手游', '端游', '单机', 'steam',
      'ps5', 'switch', '主机', '电竞', '排位', '对局', '联机', '我的世界', 'minecraft', '泰拉瑞亚',
      '星露谷', '动森', '开黑', '模组', '存档', '塔防', '肉鸽', 'roguelike', '战棋', '独立游戏',
      '游戏解说', '游戏测评', '赛季', '段位', '外挂', '封号', '关卡', '团本', '吃鸡', 'galgame',
      '上分', '流派', '养成', '堡垒之夜', '无畏契约', '永劫无间', '三角洲', '光遇', '蛋仔',
      '第五人格', '明日方舟', '开荒', '打野', '奶妈', '游戏史', '怀旧游戏', '联机游戏', '刷本',
      '求生之路', '使命召唤', 'codm', 'csgo', 'cs2', 'apex', '幻兽帕鲁', '忍界', '高招',
      '忍法帖', '原神账号', '深境螺旋', '新角色', '版本更新',
      // 2.2：IP 手游与竞技对局，避免同一 IP 的手游内容被判进影视动漫
      '火影忍者手游', '火影手游', '异人之下游戏', '一人之下游戏', '格斗游戏', '决斗场',
      '侠盗猎车手', 'gta', '体验服', '对局', '联机对战'
    ],
    weakKeywords: [
      '玩家', '技能', '装备', '版本前瞻', '内鬼', '像素游戏', '彩蛋', 'bug', '武器', '皮肤',
      '国服', '外服', '连招', '手感', '主播操作', '氪金', '战绩', '游戏推荐', '游戏机', '街机',
      '金身', '水门', '千代', '副本掉落', '团本', '排位赛', '观战'
    ]
  },
  {
    id: 'knowledge',
    name: '知识科普',
    color: '#8B5CF6',
    keywords: [
      '科普', '科学', '历史', '考古', '生物', '物理', '化学', '数学', '天文', '宇宙', '地理',
      '地质', '医学', '心理学', '哲学', '经济学', '法律', '教育', '考研', '论文', '冷知识',
      '原理', '揭秘', '纪录片', '文明', '人类', '智人', '进化', '基因', '鼠疫', '病毒', '疫苗',
      '博物馆', '文物', '史料', '王朝', '帝国', '世界史', '中国史', '硬核', '实验', '学术',
      '认知', '百科', '通识', '战争史', '权谋', '科学家', '发明', '起源', '神话', '传说',
      '民族', '语言', '文字', '高考', '课程', '讲义', '知识区', '深度解析', '病理', '诊断',
      '症状', '药理', '营养', '解剖', '急救', '演化', '心电图', '税费', '知识点', '方法论',
      '房颤', '早搏', '心内科', '世卫组织', '时政', '地缘', '国际关系', '历史学',
      '马斯克', '荒野求生', '物理学家', '化学家', '数学家', '生物学家', '经济学',
      // 2.1：真实数据中高频出现的科普与时政词
      '鱼博士', '偏口鱼', '俄乌', '北韩', '北棒', '四六级', '雅思', '托福', '教师资格',
      '高血压', '糖尿病', '癌症', '中医', '养生', '睡眠障碍', '社会学',
      // 2.2：财经、时政、民生类，此前只有“财经”一个弱词，常判不出
      '股市', '股票', '基金', '财报', '纳斯达克', '标普', '巴菲特', '两会', '民生',
      '外交', '大国外交', '国际新闻', '养老金', '房地产', '房价', '就业'
    ],
    weakKeywords: [
      '知识', '战争', '军事', '健康', '心理', '经济', '财经', '英语', '学习', '教授', '博士',
      '图鉴', '讲解', '解析', '为什么', '研究', '思维', '逻辑', '说书', '讲述', '常识', '原理图',
      '教程', '学科', '课堂', '考试', '教学', '效率', '复盘', '干货', '社会', '新闻', '时事',
      '投资', '资讯', '热点', '资讯观察', '纪录片'
    ]
  },
  {
    id: 'tech',
    name: '科技数码',
    color: '#F59E0B',
    keywords: [
      '人工智能', '大模型', 'deepseek', '豆包', 'chatgpt', 'claude', '算法', '编程', '代码',
      '前端', '后端', 'python', 'java', 'rust', 'linux', '开源', 'github', '服务器', '部署',
      '显卡', 'cpu', '芯片', '处理器', '手机', '平板', '笔记本', '耳机', '相机', '镜头', '显示器',
      '键盘', '鼠标', '硬盘', '固态', 'nas', '路由', '快充', '电池', '拆解', '开箱', '跑分',
      '数码', '极客', '装机', '刷机', '固件', '插件', '脚本', '自动化', '机器人', '无人机',
      '智驾', '电车', '智能家居', '投影', 'vivo', '华为', '苹果', '小米', 'oppo', '荣耀', '联想',
      'intel', 'amd', 'nvidia', '骁龙', '天玑', 'bios', '超频', '散热', '机箱', '爬虫',
      '虚拟机', 'docker', 'excel', 'ppt', '驾考', '驾照', '车评', '新能源', '车机', '油耗',
      '违章', '年检', '驾驶证', 'rvc', '提示词', '工作流', '私有部署', '模型微调',
      '鸿蒙', 'wireshark', 'gns3', '路由器', '智能手表', '抓包分析', '重装系统',
      '比亚迪', '问界', '理想汽车', '小鹏', '特斯拉', '智能驾驶', '车机系统',
      // 2.2：汽车知识、车评与可穿戴，真实数据里成批出现却只有弱词
      '汽车知识', '车型', '丰田', '法拉利', '保时捷', '本田', '科目二', '车祸', '交通事故',
      '电梯', 'garmin', '手表系统', '嵌入式', 'rtos', '穿戴设备'
    ],
    weakKeywords: [
      'ai', 'gpt', '评测', '性能', '软件', '应用', '硬件', '驱动', '网络', '配置', '重装',
      '系统安装', '办公', '表格', 'word', '备份', '格式化', '分区', '汽车', '自动挡', '手动挡',
      '驾驶', '交通事故', '停车', '发动机', '机动车', '刹车', '车主', '交警', '保险', '交通',
      '车辆', '通行', '限速', '路况', '地铁', '高铁', 'windows', 'macos', 'ios', 'android',
      'rtx', 'gpu', '主板', '内存', '交换机', '网卡', '手表', '效率工具'
    ]
  },
  {
    id: 'media',
    name: '影视动漫',
    color: '#3B82F6',
    keywords: [
      '电影', '影视解说', '拉片', '剧集', '电视剧', '网剧', '短剧', '综艺', '番剧', '动漫',
      '动画', '国创', '漫画', '漫改', '漫威', '蜘蛛侠', '火影忍者', '海贼王', '咒术回战',
      '鬼灭之刃', '进击的巨人', '名侦探柯南', '高达', '奥特曼', '假面骑士', '特摄', '手办',
      '声优', '配音', '剧场版', '预告片', '混剪', '名场面', '彩蛋解析', '影评', '结局', '片头',
      '片尾', '同人', '二次元', 'cosplay', '番外', 'ova', '新番', '追番', '动画短片', '动画电影',
      '高分剧', '轻小说', '春物', '雪之下', '剧场', '解说电影',
      '异人之下', '异人', '火影', '海贼', '咒术', '鬼灭', '柯南', '死神', '银魂', 'jojo',
      'mygo', 'mujica', '孤独摇滚', '芙莉莲', '间谍过家家', '电锯人', '国漫', '连载番',
      '第一季', '第二季', '第三季', '第四季', '若叶睦', '高松灯', '千早爱音', '爱音',
      '二创', '角色pv', 'pv预告', '复联', '复仇者联盟', '超人', '迪迦', '小剧场', '崩坏3',
      // 2.1：真实数据中高频出现的作品与角色名
      '卡卡西', '佐助', '宇智波', '鸣人', '雏田', '陆玲珑', '一人之下',
      '灌篮高手', '排球少年', '赛马娘', '蓝色监狱', '葬送的芙莉莲',
      // 2.2：虚拟偶像与原创动画，此前只能靠角色名零星命中
      '虚拟偶像', 'vtuber', '原创动画', '动画短片集', '超级英雄', '漫剧', '微短剧'
    ],
    weakKeywords: [
      '影视', '预告', '剪辑', '幕后', '导演', '演员', 'acg', 'cos', '男主', '女主', 'op', 'ed',
      '短片', '神作', '第一集', '大结局', '番剧推荐', '剧情', '角色', '特效', '台词', '桥段',
      '原作', '主线剧情'
    ]
  },
  {
    id: 'life',
    name: '生活娱乐',
    color: '#EC4899',
    keywords: [
      '美食', '做饭', '厨房', '探店', '外卖', '摆摊', '旅行', '旅游', '自驾', '露营', '健身',
      '减肥', '跑步', '篮球', '足球', '羽毛球', '骑行', '钓鱼', '宠物', '育儿', '校园', '宿舍',
      '兼职', '理财', '省钱', '好物', '搞笑', '沙雕', '抽象', '整活', '段子', '鬼畜', '翻车',
      'vlog', '手工', '装修', '家装', '穿搭', '时尚', '美妆', '护肤', '家常菜', '火锅', '奶茶',
      '烘焙', '夜市', '料理', '卤味', '烧烤', '情感', '恋爱', '相亲', '剧本', '整蛊', '开店',
      '副业', '早餐', '午饭', '夜宵', '小馆', '路边摊', '下饭', '妆容', '妆造', '食堂', '餐厅',
      '零食', '快递', '水果', '拼多多', '拼夕夕', '淘宝', '团购', '哈基米', '真人秀',
      '直播回放', '单身', '暧昧', '情侣', '闺蜜', '侄女', '爸系男友', '职场', '入职',
      '期末', '复习', '樱花妹', '情商', '社交',
      '猫咪', '狗狗', '好吃', '做法', '博主', '开盲盒', '小猫', '萌宠', '脆皮',
      // 2.1：真实数据中高频出现的梗与生活类词
      '凑企鹅', '表情包', '助眠', '哄睡', '睡前故事', '整点', '开箱视频', '合租', '相亲角',
      // 2.2：宠物、校园、社媒类短标签，此前缺词导致整批判不出
      '喵星人', '汪星人', '萌宠', '小狗', '试吃', '吃货', '下厨房',
      '学校', '开学', '军训', '同学', '校长', '班级', '网红', '明星', '带货', '创业', '负债', '吐槽'
    ],
    weakKeywords: [
      '生活', '日常', '运动', '猫', '狗', '孩子', '学生', '打工', '赚钱', '挑战', '意外',
      '牙齿', '睡眠', '家庭', '亲戚', '生日', '梗', '离谱', '逆天', '笑死', '父母', '男朋友',
      '女朋友', '直播', '主播', '神人', '企鹅', '小猪', '浣熊', '素颜', '免费', '体验',
      '颜值', '身材', '长相', '表情', '综艺感', '故事', '视角', '路人', '共鸣', '动物', '新手',
      '烟花', '震撼', 'belike'
    ]
  }
];

/**
 * 判定门槛。
 * MIN_SCORE：最高分低于该值记为未命中。
 * MIN_MARGIN：最高分相对次高分的最小领先倍数；仅在次高分同样含强词时适用。
 * MIN_WEAK_SCORE / MIN_WEAK_HITS：无强词命中时，由弱词组合成立所需的最低分与最少弱词命中数。
 */
export const MIN_SCORE = 1.0;
export const MIN_MARGIN = 1.15;
export const MIN_WEAK_SCORE = 1.2;
export const MIN_WEAK_HITS = 2;
/**
 * 标签通道单独放宽的弱词门槛。
 * 标签是发布者挑出的名词，一条就足以说明领域（“汽车”“股市”“喵星人”），
 * 而标题需要两词互相印证，因为标题里的词可能是修辞。合并文本里“汽车”记 0.9 分，
 * 因此标签通道的最低分定在 0.8。
 */
export const TAG_MIN_WEAK_SCORE = 0.8;

/** 平台标签的权重倍数与领先倍数：标签由发布者逐条标注，噪声远小于标题。 */
const TAG_BOOST = 2;
const TAG_MARGIN = 1.1;

/** 强词 / 弱词的基础分；词越长越具体，按长度递增。 */
const STRONG_BASE = 1;
const WEAK_BASE = 0.45;
const LONG_BONUS = 0.35;
const MAX_TERM_SCORE = 3;

/** 同一关键词出现在多个域时，按 DOMAINS 的先后顺序只保留第一次出现。 */
const OWNERS = new Map();
for (const domain of DOMAINS) {
  const unique = [];
  for (const keyword of domain.keywords) {
    const key = keyword.toLowerCase();
    if (OWNERS.has(key)) continue;
    OWNERS.set(key, domain.id);
    unique.push(key);
  }
  domain.keywords = unique;
  // 弱词中去掉已经出现在强词表里的词，同一个词不重复计分
  const weakSeen = new Set(domain.keywords);
  domain.weakKeywords = (domain.weakKeywords || []).filter(keyword => {
    const key = keyword.toLowerCase();
    if (weakSeen.has(key) || OWNERS.has(key)) return false;
    weakSeen.add(key);
    OWNERS.set(key, domain.id);
    return true;
  });
}

const MAX_KEYWORD_LENGTH = Math.max(...DOMAINS.flatMap(domain => [...domain.keywords, ...domain.weakKeywords].map(item => item.length)));

function termScore(weight, length) {
  return Math.min(MAX_TERM_SCORE, weight * (1 + Math.max(0, length - 2) * LONG_BONUS));
}

/**
 * 对文本按内容域打分。返回值按「是否含强词」优先、分数次序排列：
 * 仅由弱词堆分的域不会排在含强词的域之前。
 *
 * @param {string} text 待判定文本（标题、标签或作者名）
 * @returns {Array<{domain: object, score: number, strongHits: number, weakHits: number, hits: string[]}>|null}
 */
function scoreDomains(text, boost = 1) {
  const source = String(text || '').toLowerCase();
  if (source.length < 2) return null;
  const scored = DOMAINS.map(domain => ({ domain, score: 0, strongHits: 0, weakHits: 0, hits: [] }));
  for (const item of scored) {
    const collect = (list, weight, isStrong) => {
      for (const keyword of list) {
        // 单字词不参与判定：几乎可以命中任意标题
        if (keyword.length < 2 || keyword.length > source.length) continue;
        if (source.indexOf(keyword) === -1) continue;
        item.score += termScore(weight * boost, keyword.length);
        if (isStrong) item.strongHits += 1; else item.weakHits += 1;
        item.hits.push(keyword);
      }
    };
    collect(item.domain.keywords, STRONG_BASE, true);
    collect(item.domain.weakKeywords, WEAK_BASE, false);
  }
  return scored.sort((a, b) => (Number(b.strongHits > 0) - Number(a.strongHits > 0)) || (b.score - a.score));
}

function toResult(best) {
  return {
    id: best.domain.id,
    name: best.domain.name,
    color: best.domain.color,
    score: Number(best.score.toFixed(2)),
    hits: [...new Set(best.hits)]
  };
}

/**
 * 按标题与标签判定内容域。
 * 无强词命中时要求至少两个弱词共同成立；领先幅度仅在次高分同含强词时参与判定。
 *
 * @param {string} text 标题 + 标签
 * @returns {{id: string, name: string, color: string, score: number, hits: string[]}|null}
 */
export function classifyContent(text) {
  const ranked = scoreDomains(text);
  if (!ranked) return null;
  const best = ranked[0];
  const second = ranked[1];
  if (best.score < MIN_SCORE) return null;
  if (best.strongHits === 0 && (best.weakHits < MIN_WEAK_HITS || best.score < MIN_WEAK_SCORE)) return null;
  if (second && second.score > 0 && second.strongHits > 0 && best.score < second.score * MIN_MARGIN) return null;
  return toResult(best);
}

/**
 * 按平台标签判定内容域。
 *
 * 标签由发布者逐条标注，是比标题更强的证据：标题带情绪化修辞和标题党式省略，
 * 标签则基本是名词或领域词（"汽车/自动挡/变速箱"、"蜘蛛侠/漫威/影视剪辑"）。
 * 因此这一路把命中权重加倍，并在出现强词时直接采信，不再要求两个弱词凑数。
 *
 * @param {string[]} tags 平台标签列表
 * @returns {{id: string, name: string, color: string, score: number, hits: string[]}|null}
 */
export function classifyTags(tags) {
  // 先去活动话术：它们描述参加什么活动，不描述内容；再剔除形式词，避免“博士”“教学”定域。
  const kept = (Array.isArray(tags) ? tags : []).filter(tag => !isNoiseTag(tag));
  const list = kept
    .map(item => {
      let text = String(item || '').trim();
      for (const word of FORM_TAG_WORDS) text = text.split(word).join('');
      return text.trim();
    })
    .filter(Boolean);
  const text = list.join(' ');
  if (text.length < 2) return null;
  const ranked = scoreDomains(text, TAG_BOOST);
  if (!ranked) return null;
  const best = ranked[0];
  const second = ranked[1];
  // 无强词时改按标签门槛判定：标签里“汽车”“生活记录”这类单词已足以说明领域，
  // 若沿用标题的 1.0 分门槛，这类标签会全部落到分区兜底，反而更不准。
  if (best.strongHits === 0) {
    if (best.weakHits < 1 || best.score < TAG_MIN_WEAK_SCORE) return null;
  } else if (best.score < MIN_SCORE) return null;
  if (second && second.score > 0 && second.strongHits > 0 && best.score < second.score * TAG_MARGIN) return null;

  // 形态优先：作品名给出 IP（火影忍者、异人之下），品类词给出形态（游戏、番剧）。
  // 同一 IP 的动画、手游、二创混剪都在同一个标签池里，形态词更具体，命中时改由它定域。
  const form = formDomainOf(list, ranked);
  if (form && form.domain.id !== best.domain.id) {
    return { ...toResult(form), source: 'tag-form' };
  }
  return toResult(best);
}

/**
 * 在标签里找形态词最多且已达到判定门槛的内容域。
 * 只在形态命中数与领先度都成立时返回，避免单个“游戏”字样压过整片明确的作品标签。
 */
function formDomainOf(list, ranked) {
  const joined = list.join(' ');
  let picked = null;
  for (const entry of ranked) {
    const hints = CATEGORY_HINTS[entry.domain.id];
    if (!hints) continue;
    const hits = hints.filter(word => joined.includes(word));
    if (!hits.length) continue;
    if (entry.score < MIN_SCORE) continue;
    if (!picked || hits.length > picked.hits.length) picked = { ...entry, hits };
  }
  if (!picked || picked.hits.length < 1) return null;
  return picked;
}

/**
 * 按作者名判定内容域，作为标题与标签无法判定时的次级依据。
 * 创作者更新内容领域相对固定，但作者名信息量低，因此只采信强词命中，不接受弱词组合。
 *
 * @param {string} authorName 作者名
 * @returns {{id: string, name: string, color: string, score: number, hits: string[]}|null}
 */
export function classifyAuthor(authorName) {
  const ranked = scoreDomains(authorName);
  if (!ranked) return null;
  const best = ranked[0];
  const second = ranked[1];
  if (best.strongHits === 0 || best.score < MIN_SCORE) return null;
  if (second && second.score > 0 && second.strongHits > 0 && second.score > 0 && best.score < second.score * MIN_MARGIN) return null;
  return toResult(best);
}

export function domainById(id) {
  return DOMAINS.find(domain => domain.id === id) || null;
}

/**
 * 平台自带的媒体类型本身就是强信号：番剧/电影这类天生属于影视，
 * 纪录片属于知识，综艺属于生活娱乐。整个“视频”“已收藏”等状态字段不参与判定。
 * 2.0 起这个判断优先于关键词 —— 一条番剧的 OP 翻唱标题里带“翻唱”，
 * 按关键词会归到音乐，按媒体类型才是对的。
 */
const MEDIA_TYPE_DOMAINS = {
  '番剧': 'media', '国创': 'media', '动漫': 'media', '动画': 'media',
  '电影': 'media', '电视剧': 'media', '短片': 'media',
  '纪录片': 'knowledge', '综艺': 'life', '真人秀': 'life'
};

export function domainFromMediaType(mediaType) {
  const id = MEDIA_TYPE_DOMAINS[String(mediaType || '').trim()];
  return id ? domainById(id) : null;
}

/** 判定顺序：媒体类型 > 标题与标签 > 作者名。两条入口（导入时补域、统计时算域）统一走这里，
 *  避免口径不一致。返回形状与 classifyContent 一致（id/name/color/score/hits），source 标明依据来源。 */
export function domainForRecord({ text, mediaType, author }) {
  const byType = domainFromMediaType(mediaType);
  if (byType) return { id: byType.id, name: byType.name, color: byType.color, score: 0, hits: [], source: 'mediaType' };
  const byText = classifyContent(text);
  if (byText) return { ...byText, source: 'keyword' };
  const byAuthor = classifyAuthor(author);
  return byAuthor ? { ...byAuthor, source: 'author' } : null;
}

export const DOMAIN_KEYWORD_COUNT = DOMAINS.reduce((sum, domain) => sum + domain.keywords.length + domain.weakKeywords.length, 0);
export { MAX_KEYWORD_LENGTH };
