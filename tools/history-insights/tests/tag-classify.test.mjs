/**
 * 标签判类的回归测试。
 *
 * 覆盖 2.2 的三处改动：活动话术标签剔除、形态优先于作品名、形式词不参与定域；
 * 以及「分区只做兜底」这条判定顺序。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { classifyTags, isNoiseTag } from '../content-domains.mjs';
import { enrichRecord, keywordsFor, setRegionLookup, setTagLookup } from '../analytics.mjs';

test('活动话术标签不参与判类', () => {
    // “动画种草激励计划”整条是活动名，单独出现时不能因为没有内容标签就判成影视动漫
    assert.equal(isNoiseTag('动画种草激励计划'), true);
    assert.equal(isNoiseTag('火影手游高能团'), true);
    assert.equal(isNoiseTag('必剪创作'), true);
    assert.equal(isNoiseTag('UP动画剧场'), true);
    assert.equal(isNoiseTag('番剧'), false);
    assert.equal(isNoiseTag('火影忍者手游'), false);
});

test('形态词优先于作品名', () => {
    // 同一个 IP 的手游内容，标签里既有“火影忍者”也有手游形态，应判游戏而不是影视动漫
    const result = classifyTags(['火影手游', '决斗场', '火影忍者', '手机游戏']);
    assert.equal(result && result.id, 'game');
    // 纯 IP 标签没有形态词时仍归影视动漫
    const anime = classifyTags(['mygo', '高松灯', '千早爱音']);
    assert.equal(anime && anime.id, 'media');
    // 足球视频带了一个活动话术标签，不能被“动画”带走
    const ball = classifyTags(['UP动画剧场', '梅西', '巴萨', '足球']);
    assert.equal(ball && ball.id, 'life');
});

test('形式词不参与定域', () => {
    // “奇异博士3”里的“博士”是称谓，不能说明这是知识科普
    const movie = classifyTags(['影视神仙剪刀手', '超级英雄', '奇异博士3']);
    assert.equal(movie && movie.id, 'media');
    // “架子鼓教学”里的“教学”同理，应判音乐
    const drum = classifyTags(['架子鼓', '教学', '教学视频', '打鼓']);
    assert.equal(drum && drum.id, 'music');
});

test('单个领域名词标签足以定域', () => {
    // 标签是精选名词，一条“汽车”就足以说明领域，不应落到分区兜底
    const car = classifyTags(['汽车', '汽车知识']);
    assert.equal(car && car.id, 'tech');
    const life = classifyTags(['生活记录']);
    assert.equal(life && life.id, 'life');
});

test('分区只做兜底，不抢标签判定', () => {
    setTagLookup(() => null);
    // 172 为游戏区，但标签明确指向生活，仍应以标签为准
    setRegionLookup(bv => (bv === 'BV1TEST' ? 172 : 0));
    const record = enrichRecord({ key: 'BV1TEST', title: '随便拍拍', tags: ['生活记录'], snapshots: [], count: 1, mediaTid: 0 });
    assert.equal(record.domain, 'life');
    assert.equal(record.domainSource, 'tag');
});

test('没有标签时才用分区兜底', () => {
    setTagLookup(() => null);
    setRegionLookup(bv => (bv === 'BV2TEST' ? 172 : 0));
    const record = enrichRecord({ key: 'BV2TEST', title: '', tags: [], snapshots: [], count: 1, mediaTid: 0 });
    assert.equal(record.domain, 'game');
    assert.equal(record.domainSource, 'region');
});

// 词云里“计划”“激励”霸榜的根因：keywordsFor 直接拿原始标签分词，
// 活动话术标签“动画种草激励计划”被切成“动画/种草/激励/计划”四条内容词。
// 整条剔除后，标签里真正的内容词仍要留下。
test('活动话术标签不进关键词', () => {
    const words = keywordsFor({ key: 'BVKW1', title: '猫咪日常', tags: ['动画种草激励计划', '萌宠'] }, 8);
    assert.ok(!words.includes('计划'), `不应出现“计划”：${words.join('、')}`);
    assert.ok(!words.includes('激励'), `不应出现“激励”：${words.join('、')}`);
    assert.ok(!words.includes('种草'), `不应出现“种草”：${words.join('、')}`);
    assert.ok(words.includes('萌宠'), `内容标签应保留：${words.join('、')}`);
});

// 标题里漏出的活动词同样没有信息量，但内容词要保住。
test('标题里的活动词不进关键词，内容词保留', () => {
    const words = keywordsFor({ key: 'BVKW2', title: '28天形象改造计划', tags: [] }, 8);
    assert.ok(!words.includes('计划'), `不应出现“计划”：${words.join('、')}`);
    assert.ok(words.includes('形象'), `内容词应保留：${words.join('、')}`);
});
