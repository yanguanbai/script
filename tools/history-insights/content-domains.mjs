/**
 * 内容域词表（本地规则分类器）。
 *
 * 为什么需要它：B 站历史备份里大多数记录的 mediaType 就是“视频”，
 * mediaTags 也大多是空的，没有可直接用于雷达图的分类字段。
 * 这里用一份人工整理的中文内容域词表，对标题与标签做关键词打分，
 * 把每条记录归到六个固定内容域之一。
 *
 * 2.0 起的三条改动（此前误判主要来自这里）：
 *   1. 词分两档：`keywords` 是能单独定性内容的强词，`weakKeywords` 是只作辅助的弱词。
 *      单字词（歌 / 曲 / 琴）和“现场 / 软件 / 梗 / 故事 / 角色”这类几乎命中一切的泛词
 *      一律清掉，它们以前会把任何标题都拽进某一类。
 *   2. 同一个词在一段文本里只计一次分（以前出现 3 次就累加 3 次，标题里重复写“音乐”
 *      就能把整个域顶到最高）。
 *   3. 加了两个门槛：最高分不到 MIN_SCORE 判为未归类；最高分领先次高分不到 MIN_MARGIN
 *      也判为未归类。宁可留空，也不硬塞进一个“差不多”的域。
 *
 * 分类是“规则打分”，不是模型推断；命中不了就标记为未归类，界面上显示覆盖率。
 */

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
      'dj版', '慢速版', '0.9x', '伴奏版', '翻唱版', '周杰伦', '填词', '编曲', '器乐'
    ],
    weakKeywords: [
      'dj', 'mv', 'amv', 'live', '现场', '神曲', '热门歌曲', '纯享', 'beat', '鼓点', '小曲', '大合唱'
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
      '忍法帖', '原神账号', '深境螺旋', '新角色', '版本更新'
    ],
    weakKeywords: [
      '玩家', '技能', '装备', '版本前瞻', '内鬼', '像素游戏', '彩蛋', 'bug', '武器', '皮肤',
      '国服', '外服', '连招', '手感', '主播操作', '氪金', '战绩', '游戏推荐', '游戏机', '街机'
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
      '马斯克', '荒野求生', '物理学家', '化学家', '数学家', '生物学家', '经济学'
    ],
    weakKeywords: [
      '知识', '战争', '军事', '健康', '心理', '经济', '财经', '英语', '学习', '教授', '博士',
      '图鉴', '讲解', '解析', '为什么', '研究', '思维', '逻辑', '说书', '讲述', '常识', '原理图',
      '教程', '学科', '课堂', '考试', '教学', '效率', '复盘', '干货', '社会', '新闻', '时事'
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
      '比亚迪', '问界', '理想汽车', '小鹏', '特斯拉', '智能驾驶', '车机系统'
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
      '二创', '角色pv', 'pv预告', '复联', '复仇者联盟', '超人', '迪迦', '小剧场', '崩坏3'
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
      '猫咪', '狗狗', '好吃', '做法', '博主', '开盲盒', '小猫', '萌宠', '脆皮'
    ],
    weakKeywords: [
      '生活', '日常', '运动', '猫', '狗', '孩子', '学生', '打工', '赚钱', '挑战', '意外',
      '牙齿', '睡眠', '家庭', '亲戚', '生日', '梗', '离谱', '逆天', '笑死', '父母', '男朋友',
      '女朋友', '直播', '主播', '神人', '企鹅', '小猪', '浣熊', '素颜', '免费', '体验',
      '颜值', '身材', '长相', '表情', '综艺感', '故事', '视角', '路人', '共鸣', '动物', '新手',
      '烟花', '震撼'
    ]
  }
];

/**
 * 判定的三个门槛（2.0 新增）。
 * MIN_SCORE：最高分低于它就算“没命中”，进未归类，不再“沾一个词就归类”。
 * MIN_MARGIN：最高分要领先次高分这么多倍才算有区分度；两个域分数咬得太近时，
 *             说明这条内容本来就是跨界的，硬选一个只会让雷达图更假。
 * 另外还要求至少命中一个强词：只靠“现场/直播/角色”这类弱词堆出来的分不算数。
 */
export const MIN_SCORE = 1.0;
export const MIN_MARGIN = 1.15;

/** 强词 / 弱词的基础分；词越长越具体，再按长度加一点。 */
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
  // 弱词里去掉已经在强词表里的（同一个词不该被算两遍分）。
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
 * 给文本打内容域分数。
 * 命中词越具体得分越高；同一个词重复出现只算一次；差不出区分度就不归类。
 *
 * @param {string} text 标题 + 标签
 * @returns {{id: string, name: string, color: string, score: number, hits: string[]}|null}
 */
export function classifyContent(text) {
  const source = String(text || '').toLowerCase();
  if (source.length < 2) return null;
  const scored = DOMAINS.map(domain => ({ domain, score: 0, strongHits: 0, hits: [] }));
  for (const item of scored) {
    const collect = (list, weight) => {
      for (const keyword of list) {
        // 单字词一律不参与：它们几乎能命中任何标题。
        if (keyword.length < 2 || keyword.length > source.length) continue;
        if (source.indexOf(keyword) === -1) continue;
        item.score += termScore(weight, keyword.length);
        if (weight === STRONG_BASE) item.strongHits++;
        item.hits.push(keyword);
      }
    };
    collect(item.domain.keywords, STRONG_BASE);
    collect(item.domain.weakKeywords, WEAK_BASE);
  }
  const ranked = scored.slice().sort((a, b) => b.score - a.score);
  const best = ranked[0];
  const second = ranked[1];
  if (!best || best.score < MIN_SCORE || best.strongHits === 0) return null;
  if (second && second.score > 0 && best.score < second.score * MIN_MARGIN) return null;
  return {
    id: best.domain.id,
    name: best.domain.name,
    color: best.domain.color,
    score: Number(best.score.toFixed(2)),
    hits: [...new Set(best.hits)]
  };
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

/** 媒体类型优先，关键词兜底。两条入口（导入时补域、统计时算域）都走这里，避免口径不一。
 *  返回形状与 classifyContent 一致（id/name/color/score/hits），source 标出依据来自哪里。 */
export function domainForRecord({ text, mediaType }) {
  const byType = domainFromMediaType(mediaType);
  if (byType) return { id: byType.id, name: byType.name, color: byType.color, score: 0, hits: [], source: 'mediaType' };
  const byText = classifyContent(text);
  return byText ? { ...byText, source: 'keyword' } : null;
}

export const DOMAIN_KEYWORD_COUNT = DOMAINS.reduce((sum, domain) => sum + domain.keywords.length + domain.weakKeywords.length, 0);
export { MAX_KEYWORD_LENGTH };
