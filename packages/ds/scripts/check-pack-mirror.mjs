#!/usr/bin/env node
// 第二十道闸门：pack 里的模板必须是库实现的镜像。
//
// 为什么需要这一道：`dsm init` 会把 packs/ds-migrate/atoms/ 里的文件复制进宿主。
// 那个目录曾经长期落后于 ds/atoms/（button 是 10 件时代的版本，Card/Label/Switch/Tooltip/Tabs/Dialog
// 六件根本不在里面）。后果不是报错，是**新仓天生成缺**——它的接入面只有 13 件，
// 而它的 verify 照样绿，因为没有任何一道闸门比过「库有什么、模板有什么」。
//
// 判据是逐字节相等。允许的例外只有一个：recipes.ts。
// 它是「本仓的设计决策」模板，每仓一份，本来就不该跟库同步（库里根本没有这个文件）。
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DS = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIB = join(DS, 'atoms');
const TPL = join(DS, 'packs', 'ds-migrate', 'atoms');
// recipes 是每仓的设计决策，不是库的一部分；README 是说明文档，不进模板
const EXCLUDE = new Set(['recipes.ts', 'README.md']);

if (!existsSync(TPL)) {
  console.error(`✗ 找不到模板目录 ${TPL}`);
  process.exit(1);
}

const libFiles = readdirSync(LIB).filter((f) => !EXCLUDE.has(f));
const tplFiles = readdirSync(TPL).filter((f) => !EXCLUDE.has(f));

const missing = libFiles.filter((f) => !tplFiles.includes(f));
const extra = tplFiles.filter((f) => !libFiles.includes(f));
const drifted = [];
for (const f of libFiles) {
  if (!tplFiles.includes(f)) continue;
  const a = readFileSync(join(LIB, f), 'utf8');
  const b = readFileSync(join(TPL, f), 'utf8');
  if (a !== b) drifted.push(f);
}

const problems = [];
if (missing.length) problems.push(`模板缺件（新仓会天生少这些）：${missing.join(' ')}`);
if (extra.length) problems.push(`模板多件（库里没有，来源不明）：${extra.join(' ')}`);
if (drifted.length) problems.push(`模板与库不一致（init 复制出去的就是旧实现）：${drifted.join(' ')}`);

if (problems.length) {
  console.error('✗ pack 模板不是库实现的镜像：');
  for (const p of problems) console.error(`  ${p}`);
  console.error('\n  修法：把 ds/atoms/ 里对应的文件复制进 packs/ds-migrate/atoms/（recipes.ts 除外）。');
  console.error('  不要手改模板——模板只有一份事实源，就是 ds/atoms/。');
  process.exit(1);
}

console.log(`✓ pack 模板 = 库实现镜像（${libFiles.length} 个文件逐字节相同，recipes.ts 按设计例外）`);
