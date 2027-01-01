// 归档长任务的执行方式：台账释放按库批量、扫其它冷库只取键、各阶段推进度。
//
// 冷库本体依赖 IndexedDB，在 node 里搭不出等价的假实现；这里锁的是"执行方式"——
// 逐条事务、整库读值、无进度回调这三处一旦回退，用户就会再次遇到点了按钮干等十几分钟。
// 断言对象是源码结构，配合实机点一次“立即归档”观察进度行即可闭环。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const modulesDir = path.join(__dirname, '..', 'modules');
const coldSource = fs.readFileSync(path.join(modulesDir, '08-cold-archive-store.js'), 'utf8');
const apiSource = fs.readFileSync(path.join(modulesDir, '10-cold-archive-api.js'), 'utf8');
const settingsSource = fs.readFileSync(path.join(modulesDir, '24-settings-window.js'), 'utf8');

// 取出一个方法体，便于只在该方法的范围内断言，避免命中其它方法里的同名调用。
function methodBody(name) {
    const start = coldSource.indexOf(`async ${name}(`);
    assert.ok(start > 0, `找不到方法 ${name}`);
    const open = coldSource.indexOf('{', coldSource.indexOf(')', start));
    let depth = 0;
    for (let index = open; index < coldSource.length; index += 1) {
        if (coldSource[index] === '{') depth += 1;
        else if (coldSource[index] === '}') {
            depth -= 1;
            if (depth === 0) return coldSource.slice(open, index + 1);
        }
    }
    throw new Error(`方法 ${name} 未闭合`);
}

test('台账释放按库批量：同一库的待释放记录只走一次事务', () => {
    const body = methodBody('releaseHeldRecords');
    assert.doesNotMatch(body, /_putRecords\(meta\.id, \[item\]/, '不能再逐条开事务写冷库');
    assert.match(body, /groups\.set\(meta\.id/, '要先把待释放记录按目标库分组');
    assert.match(body, /_putRecords\(id, items/, '同一库的记录合并成一次批量写');
    assert.match(body, /_readMany\(id, items\.map/, '回读校验也要批量，不能逐条 get');
    assert.match(body, /writeHold\(hold\)/, '每处理完一个库要落一次台账');
});

test('扫其它冷库只取键：不再把整库的值读进内存', () => {
    const body = methodBody('_archiveOldRecords');
    assert.doesNotMatch(body, /readRecords\(dbMeta\.id\)/, '归档扫描不能再整库读值');
    assert.match(body, /scanKeys\(dbMeta\.id\)/, '改用只读键的游标');
    assert.match(coldSource, /async scanKeys\(id, \{/, 'scanKeys 要存在');
    assert.match(coldSource, /openKeyCursor/, '必须用 openKeyCursor，值不进内存');
});

test('回读校验走一次批量取，不再用串行游标链', () => {
    const body = methodBody('_archiveOldRecords');
    assert.match(body, /_readMany\(id, candidates\.map/, '候选校验要批量取');
    assert.doesNotMatch(body, /const next = \(\) =>/, '串行递归的 next 链应已移除');
    assert.match(coldSource, /async _readMany\(id, keys\)/, '_readMany 要存在');
});

test('归档各阶段把进度推给调用方', () => {
    const body = methodBody('_archiveOldRecords');
    for (const phase of ['release', 'scan', 'write', 'verify']) {
        assert.match(body, new RegExp(`report\\('${phase}'`), `阶段 ${phase} 要上报进度`);
    }
    assert.match(body, /const report = \(phase, done, total/, '进度统一走一个 report');
    assert.match(coldSource, /onProgress = null \} = \{\}\)/, 'archiveOldRecords 要接受 onProgress');
    assert.match(apiSource, /archiveNow\(ageDays = CONFIG\.COLD_ARCHIVE_AGE_DAY, retainDays = CONFIG\.COLD_HOT_RETAIN_DAY, onProgress = null\)/, 'archiveNow 要透传 onProgress');
    assert.match(apiSource, /archiveOldRecords\(\{ ageDays, targetId: meta\.id, retainDays, onProgress \}\)/, 'archiveNow 要把 onProgress 传给归档');
});

test('设置面板把进度写成可读文案，结束后恢复原状态行', () => {
    assert.match(settingsSource, /ColdArchiveApi\.archiveNow\(ageDays, retainDays, phaseText\)/, '点击立即归档要接进度回调');
    for (const text of ['正在释放已归档的热层副本', '正在核对其它冷库', '正在写入冷库', '正在回读校验']) {
        assert.ok(settingsSource.includes(text), `进度文案应包含「${text}」`);
    }
    assert.match(settingsSource, /finally \{ if \(status\) status\.textContent = defaultStatus; \}/, '归档结束要还原状态行');
});
