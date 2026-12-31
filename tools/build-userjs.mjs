// 把 src/bilibili-history/modules/*.js 按文件名顺序拼成单文件油猴脚本。
// 拆分只是为了让源码好找，作用域没有变化：所有模块仍按原顺序落在同一个 IIFE 里，
// 因此构建结果必须与原单文件逐字节相同。
//
// 用法：
//   node tools/build-userjs.mjs          重新生成 bilibili-history.user.js
//   node tools/build-userjs.mjs --check   只校验产物是否与模块一致（不一致即失败，退出码 1）
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MODULES_DIR = path.join(ROOT, 'src', 'bilibili-history', 'modules');
const TARGET = path.join(ROOT, 'src', 'bilibili-history', 'bilibili-history.user.js');

if (!existsSync(MODULES_DIR)) {
    console.error(`找不到模块目录：${MODULES_DIR}`);
    process.exit(1);
}

const files = readdirSync(MODULES_DIR)
    .filter(name => name.endsWith('.js'))
    .sort();

if (!files.length) {
    console.error('模块目录是空的，构建中止');
    process.exit(1);
}

const content = files.map(name => readFileSync(path.join(MODULES_DIR, name), 'utf8')).join('');
const current = existsSync(TARGET) ? readFileSync(TARGET, 'utf8') : null;
const checkOnly = process.argv.includes('--check');

if (checkOnly) {
    if (current === content) {
        console.log(`产物与模块一致（${files.length} 个模块，${content.length} 字符）`);
        process.exit(0);
    }
    const a = current ? current.length : 0;
    console.error(`产物与模块不一致：产物 ${a} 字符 / 模块合计 ${content.length} 字符`);
    console.error('请运行 node tools/build-userjs.mjs 重新生成后再提交');
    process.exit(1);
}

if (current === content) {
    console.log(`产物已是最新，未改动（${files.length} 个模块，${content.length} 字符）`);
    process.exit(0);
}

writeFileSync(TARGET, content, 'utf8');
console.log(`已生成 ${path.relative(ROOT, TARGET)}：${files.length} 个模块，${content.length} 字符`);
