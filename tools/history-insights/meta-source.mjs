// 平台元数据来源统一入口：BV → 平台标签、BV → 分区号。
// 来源有两类：脚本「补齐标签与分区…」生成的缓存（data/tag-cache.json、data/region-cache.json），
// 以及脚本导出的 platform-meta 表（{ "BV号": { "tags": [...], "tid": 183 } }）。
// 两者覆盖范围不同，按数组顺序读取、后读覆盖先读，让较新的导出优先；都不含判定逻辑。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function metaSources(root) {
  return [
    join(root, 'data', 'tag-cache.json'),
    join(root, 'data', 'region-cache.json'),
    join(root, 'data', 'platform-meta.json'),
    join(root, '..', '..', 'platform-meta.json')
  ];
}

function readJson(file) {
  try {
    if (!existsSync(file)) return null;
    const data = JSON.parse(readFileSync(file, 'utf8'));
    return data && typeof data === 'object' ? data : null;
  } catch (_) {
    return null;
  }
}

// wantTags 为 true 时返回 BV → 标签数组，否则返回 BV → { tid }。
// 单条同时兼容三种写法：标签直接给数组、分区给数字、以及 { tags, tid } 对象。
export function buildMetaEndpoint(root, wantTags) {
  const out = {};
  for (const file of metaSources(root)) {
    const data = readJson(file);
    if (!data) continue;
    for (const [bvid, value] of Object.entries(data)) {
      if (!bvid) continue;
      if (wantTags) {
        const tags = Array.isArray(value) ? value : (Array.isArray(value?.tags) ? value.tags : null);
        if (tags && tags.length) out[bvid] = tags;
      } else {
        const tid = Number(value && typeof value === 'object' ? value.tid : 0) || 0;
        if (tid) out[bvid] = { tid };
      }
    }
  }
  return out;
}

export function readMetaMaps(root) {
  return { tags: buildMetaEndpoint(root, true), regions: buildMetaEndpoint(root, false) };
}
