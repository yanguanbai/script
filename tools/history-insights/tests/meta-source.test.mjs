import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildMetaEndpoint, metaSources, readMetaMaps } from '../meta-source.mjs';

// 本机若已把元数据放进 %APPDATA%\HistoryInsights\data，测试会读到真实表而干扰断言，
// 因此整个文件先把来源指到一个不存在的目录，测完再恢复。
const realAppData = process.env.APPDATA;
process.env.APPDATA = path.join(os.tmpdir(), 'bvh-meta-test-appdata-absent');
test.after(() => {
  if (realAppData === undefined) delete process.env.APPDATA;
  else process.env.APPDATA = realAppData;
});

// 用一个临时目录摆出真实布局：root/data/*.json 与 root/../../platform-meta.json。
function fixture(files) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bvh-meta-'));
  const root = path.join(base, 'tools', 'history-insights');
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(content), 'utf8');
  }
  return root;
}

test('来源顺序覆盖：platform-meta 表比抓取缓存后读，冲突时以导出表为准', () => {
  const root = fixture({
    'data/tag-cache.json': { BV1: ['旧标签'], BV2: ['缓存独有'] },
    'data/region-cache.json': { BV1: { tid: 100 } },
    '../../platform-meta.json': { BV1: { tags: ['新标签'], tid: 183 } }
  });
  const tags = buildMetaEndpoint(root, true);
  assert.deepEqual(tags.BV1, ['新标签']);
  assert.deepEqual(tags.BV2, ['缓存独有']);
  const regions = buildMetaEndpoint(root, false);
  assert.deepEqual(regions.BV1, { tid: 183 });
  // 来源顺序固定：仓库内的四项在前，用户数据目录（若存在）排在最后，靠后读覆盖先读拿到最高优先级。
  const sources = metaSources(root);
  assert.ok(sources.length >= 4);
  assert.equal(sources[0], path.join(root, 'data', 'tag-cache.json'));
  assert.equal(sources[3], path.join(root, '..', '..', 'platform-meta.json'));
  if (sources.length > 4) {
    assert.ok(process.env.APPDATA && sources[4].startsWith(process.env.APPDATA), '多出来的来源只能是用户数据目录');
  }
});

test('单条三种写法都能解析：数组、数字、{tags,tid}', () => {
  const root = fixture({
    '../../platform-meta.json': { BVA: ['a', 'b'], BVB: 202, BVC: { tags: ['c'], tid: 3 }, BVD: { tags: [], tid: 0 } }
  });
  const tags = buildMetaEndpoint(root, true);
  assert.deepEqual(tags.BVA, ['a', 'b']);
  assert.deepEqual(tags.BVC, ['c']);
  assert.equal(tags.BVD, undefined, '空标签不入表');
  assert.equal(tags.BVB, undefined, '纯数字没有标签');
  const regions = buildMetaEndpoint(root, false);
  assert.equal(regions.BVA, undefined);
  assert.deepEqual(regions.BVC, { tid: 3 });
  assert.equal(regions.BVD, undefined, '分区号为 0 视为无值');
});

test('文件损坏时跳过该来源，不抛错', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bvh-meta-bad-'));
  const root = path.join(base, 'tools', 'history-insights');
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'tag-cache.json'), '{ 这不是 JSON', 'utf8');
  // 损坏的那份被跳过；用户数据目录里若本身有缓存，仍会正常返回，所以只断言类型与不抛错。
  const tags = buildMetaEndpoint(root, true);
  assert.equal(typeof tags, 'object');
  assert.ok(tags && !Array.isArray(tags));
  const maps = readMetaMaps(root);
  assert.ok(maps.tags && typeof maps.tags === 'object');
  assert.ok(maps.regions && typeof maps.regions === 'object');
});
