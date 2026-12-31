// 内容域判定的第四个信息来源：B 站视频自身的分区（tid）。
//
// 前三个来源（标题关键词、媒体类型、作者名）都依赖文本推断，标题写得太随意时就判不出来。
// 分区是稿件发布时由平台给定的元数据，可以直接由接口 x/web-interface/view 的 tid 得到，
// 精度远高于文本推断，因此判定顺序上排在证据链最前面。
//
// 字典来源：api.bilibili.com/x/web-interface/ranking/v2 按区遍历采样得到的 tid → 分区名对照；
// 分区名对用户直接可见，tid 对程序可靠，两者都保留。
// 未收录的新分区（如 2026 年新增的 260）按未知处理，不猜。

export const REGION_DICT = {
  17: '单机游戏', 20: '宅舞', 21: '日常', 22: '鬼畜调教', 24: 'MAD·AMV', 25: 'MMD·3D',
  26: '音MAD', 27: '动画综合', 28: '原创音乐', 29: '音乐现场', 30: 'VOCALOID·UTAU',
  31: '翻唱', 37: '人文·历史', 47: '同人·手书', 59: '演奏', 65: '网络游戏', 71: '综艺',
  75: '动物综合', 76: '美食制作', 85: '游戏·小剧场', 86: '特摄', 95: '数码', 121: 'GMV',
  122: '野生技能协会', 124: '社科·法律·心理', 126: '人力VOCALOID', 130: '音乐综合',
  136: '音游', 137: '明星综合', 138: '搞笑', 145: '欧美电影', 146: '日本电影',
  147: '国产电影', 153: '国产动画', 154: '舞蹈综合', 156: '舞蹈教程', 157: '美妆护肤',
  158: '穿搭', 159: '时尚潮流', 161: '手工', 162: '绘画', 164: '健身', 168: '国产原创相关',
  170: '国创资讯', 171: '电子竞技', 172: '手机游戏', 173: '桌游棋牌', 176: '汽车生活',
  178: '科学·探索·自然', 179: '军事', 180: '社会·美食·旅行', 182: '影视杂谈',
  183: '影视剪辑', 184: '预告·资讯', 185: '国产剧', 187: '海外剧', 193: 'MV',
  198: '街舞', 199: '明星舞蹈', 200: '国风舞蹈', 201: '科学科普', 203: '热点',
  205: '热点', 207: '财经商业', 208: '校园学习', 209: '职业职场', 210: '模玩·周边',
  212: '美食侦探', 213: '美食测评', 214: '田园美食', 215: '美食记录', 216: '鬼畜剧场',
  218: '喵星人', 219: '汪星人', 220: '动物二创', 221: '野生动物', 222: '小宠异宠',
  227: '购车攻略', 228: '人文历史', 229: '设计·创意', 230: '软件应用', 231: '计算机技术',
  232: '科工机械', 233: '极客DIY', 235: '篮球', 236: '竞技体育', 237: '运动文化',
  238: '运动综合', 239: '家居房产', 240: '摩托车', 241: '娱乐杂谈', 242: '娱乐粉丝创作',
  243: '乐评盘点', 244: '音乐教学', 245: '赛车', 246: '改装玩车', 247: '新能源车',
  248: '房车', 249: '足球', 250: '出行', 251: '三农', 252: '仿妆cos', 253: '动漫杂谈',
  254: '亲子', 255: '颜值·网红舞', 256: '短片', 257: '配音', 261: '影视综合',
  263: '颜值安利', 265: 'AI音乐', 267: '电台'
};

// 分区 → 内容域。舞蹈类按表演艺术归入音乐，与关键词表口径一致；
// 综艺、特摄、短片归影视；颜值类不单独成域，归生活。
const REGION_DOMAIN = {
  17: 'game', 65: 'game', 85: 'game', 136: 'game', 171: 'game', 172: 'game', 173: 'game',

  20: 'music', 28: 'music', 29: 'music', 30: 'music', 31: 'music', 59: 'music',
  121: 'music', 126: 'music', 130: 'music', 154: 'music', 156: 'music', 193: 'music',
  198: 'music', 199: 'music', 200: 'music', 243: 'music', 244: 'music', 265: 'music', 267: 'music',

  37: 'knowledge', 124: 'knowledge', 178: 'knowledge', 179: 'knowledge', 180: 'knowledge',
  201: 'knowledge', 203: 'knowledge', 205: 'knowledge', 207: 'knowledge', 208: 'knowledge',
  209: 'knowledge', 228: 'knowledge',

  95: 'tech', 229: 'tech', 230: 'tech', 231: 'tech', 232: 'tech', 233: 'tech',

  24: 'media', 25: 'media', 26: 'media', 27: 'media', 47: 'media', 71: 'media', 86: 'media',
  145: 'media', 146: 'media', 147: 'media', 153: 'media', 168: 'media', 170: 'media',
  182: 'media', 183: 'media', 184: 'media', 185: 'media', 187: 'media', 210: 'media',
  253: 'media', 256: 'media', 257: 'media', 261: 'media',

  21: 'life', 22: 'life', 75: 'life', 76: 'life', 122: 'life', 137: 'life', 138: 'life',
  157: 'life', 158: 'life', 159: 'life', 161: 'life', 162: 'life', 164: 'life', 176: 'life',
  216: 'life', 218: 'life', 219: 'life', 220: 'life', 221: 'life', 222: 'life', 227: 'life',
  235: 'life', 236: 'life', 237: 'life', 238: 'life', 239: 'life', 240: 'life', 241: 'life',
  242: 'life', 245: 'life', 246: 'life', 247: 'life', 248: 'life', 249: 'life', 250: 'life',
  251: 'life', 252: 'life', 254: 'life', 255: 'life', 263: 'life'
};

// 泛分区：这些区的视频内容跨度极大（日常、搞笑、热点、综艺式娱乐），
// 分区号只说明"发布者随手选了这个区"，不构成内容证据。
// 与实测一致：日常区里既有时政解读也有番剧讨论，按分区直接判域会引入大量错分。
const GENERIC_TIDS = new Set([21, 122, 138, 203, 205, 241, 242, 263]);

/** 分区号或分区名 → { id, generic }；无法识别返回 null。generic 为真表示该分区不具区分度。 */
export function regionDomainOf({ tid, region } = {}) {
  const id = Number(tid) || 0;
  if (id && REGION_DOMAIN[id]) return { id: REGION_DOMAIN[id], generic: GENERIC_TIDS.has(id) };
  const name = String(region || '').trim();
  if (!name) return null;
  for (const [key, label] of Object.entries(REGION_DICT)) {
    if (label !== name) continue;
    return REGION_DOMAIN[key] ? { id: REGION_DOMAIN[key], generic: GENERIC_TIDS.has(Number(key)) } : null;
  }
  return null;
}

/** 分区名的可读形式，用于报告与导出。 */
export function regionNameOf(tid) {
  return REGION_DICT[Number(tid)] || '';
}

export const REGION_COUNT = Object.keys(REGION_DICT).length;
