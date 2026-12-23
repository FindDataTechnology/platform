#!/usr/bin/env node
/**
 * 契约级 lint —— AST 版（v0.5）。
 *
 * 为什么换掉正则：agent 的每一次「改完再跑」都依赖这个反馈的准确性。
 * 正则版会把注释与字符串里的词当成代码（假阳性），也会漏掉嵌套/多行/展开（假阴性）。
 * 在「重写全部存量系统」的规模上，假绿比报错危险得多。
 *
 * 错误码、severity、fix 文案与正则版逐字一致 —— 换的是实现，不是规则。
 * 需要对比两版时可跑：node scripts/lint-regex.mjs <file>（保留作对照）。
 *
 * 用法：node scripts/lint-ast.mjs <file...> [--json]
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONTRACT = join(ROOT, 'contract');
const readJson = (rel) => JSON.parse(readFileSync(join(CONTRACT, rel), 'utf8'));

const conventions = readJson('conventions.json');
const surfaces = readJson('surfaces.json').surfaces;
const components = readdirSync(join(CONTRACT, 'components'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => readJson(join('components', f)));

const byName = new Map(components.map((c) => [c.name, c]));
const known = new Set(components.map((c) => c.name));
const bannedRoots = ['antd', '@mui', '@radix-ui', 'element-plus', 'naive-ui', '@chakra-ui', '@headlessui'];
const NATIVE_BANNED = new Set(['button', 'input', 'select', 'textarea']);
const COLOR_PROPS = new Set(['color', 'background', 'backgroundColor', 'borderColor', 'outlineColor', 'fill', 'stroke', 'boxShadow']);

const args = process.argv.slice(2);
const jsonOut = args.includes('--json');
const files = args.filter((a) => !a.startsWith('--'));
if (!files.length) {
  console.error('用法：node scripts/lint-ast.mjs <file...> [--json]');
  process.exit(2);
}

const findings = [];
const meta = (code) => conventions.errorCodes.find((e) => e.code === code) || { severity: 'error', title: code, fix: '' };
const push = (code, file, sf, pos, message, fixOverride) => {
  const m = meta(code);
  const { line, character } = sf.getLineAndCharacterOfPosition(Math.max(0, pos));
  findings.push({
    code,
    severity: m.severity,
    file,
    line: line + 1,
    col: character + 1,
    message: message || m.title,
    fix: fixOverride ?? m.fix,
  });
};

const attrNameText = (a) => (ts.isJsxAttribute(a) ? a.name.getText() : null);

/** 字符串字面量取值；表达式 / 展开一律返回 undefined（不猜） */
const literalOf = (a) => {
  if (!a.initializer) return undefined; // 裸属性：<Button danger>
  if (ts.isStringLiteral(a.initializer)) return a.initializer.text;
  if (ts.isJsxExpression(a.initializer) && a.initializer.expression && ts.isStringLiteral(a.initializer.expression)) {
    return a.initializer.expression.text;
  }
  return undefined;
};

/** 裸属性（<Button danger>）等价于 true */
const isBare = (a) => !a.initializer;

function lintFile(file) {
  const text = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const rel = relative(ROOT, file).split('\\').join('/');
  const inAdapters = rel.startsWith('adapters/');

  /* ---- 模块级：import 映射 + 本文件定义的组件 + 顶层 pragma ---- */
  const importFrom = new Map(); // localName -> module
  const importErrors = [];
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st)) continue;
    const mod = st.moduleSpecifier.getText(sf).replace(/^['"]|['"]$/g, '');
    const clause = st.importClause;
    if (!clause) continue;
    if (clause.name) importFrom.set(clause.name.text, mod);
    const nb = clause.namedBindings;
    if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) importFrom.set((el.name || el.propertyName).text, mod);
    if (bannedRoots.some((b) => mod === b || mod.startsWith(b + '/'))) importErrors.push({ mod, pos: st.getStart(sf) });
  }

  const localDefs = new Set();
  const collectDefs = (node) => {
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) localDefs.add(node.name.text);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && /^[A-Z]/.test(node.name.text)) localDefs.add(node.name.text);
    ts.forEachChild(node, collectDefs);
  };
  collectDefs(sf);

  const head = text.slice(0, 600);
  const surfaceKey = (head.match(/@surface\s+([A-Za-z]+)/) || [])[1];
  const allowedExtra = new Set([...head.matchAll(/@allow-component\s+([A-Z][A-Za-z0-9]*)/g)].map((m) => m[1]));

  // DS007 直连底座：每个 import 只报一次（适配器目录是唯一例外）
  if (!inAdapters) {
    for (const e of importErrors) {
      push('DS007', file, sf, e.pos, `禁止从 "${e.mod}" 直接引用，业务只能用 ${conventions.package}`, `改为 import ... from '${conventions.package}'`);
    }
  }

  /* ---- 遍历 ---- */
  const ancestors = [];
  const seenSurfaceTags = new Set();

  const visit = (node) => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const tag = opening.tagName.getText(sf);
      const base = tag.split('.')[0];
      const attrs = opening.attributes.properties.filter((p) => ts.isJsxAttribute(p));
      const attrMap = new Map(attrs.map((a) => [attrNameText(a), a]));

      // DS010 手搓原生控件
      if (NATIVE_BANNED.has(tag)) {
        push('DS010', file, sf, opening.getStart(sf), `手写原生 <${tag}>，会绕过尺寸/焦点/错误态`, `改用 ${tag === 'button' ? 'Button' : 'Input'} 等 DS 组件`);
      }

      // DS013 未登记组件
      const fromDS = importFrom.get(base) === conventions.package;
      const invented = !importFrom.has(base) && !localDefs.has(base);
      if (/^[A-Z]/.test(base) && !known.has(base) && !allowedExtra.has(base) && (fromDS || invented)) {
        push('DS013', file, sf, opening.getStart(sf), `<${base}> 不在契约里（${fromDS ? `声称来自 ${conventions.package}` : '本文件既没定义也没 import 它'}）`,
          `改用 surfaces 允许的组件；确实需要新组件：先在 contract/components/ 建契约，再 gen`);
      }

      const def = byName.get(base);
      if (def) {
        // DS004 枚举越界
        if (def.variants) {
          for (const [dim, allowed] of Object.entries(def.variants)) {
            const a = attrMap.get(dim);
            if (!a) continue;
            const v = literalOf(a);
            if (v !== undefined && !allowed.includes(v)) {
              push('DS004', file, sf, a.getStart(sf), `${base} 没有 ${dim}="${v}"，合法值：${allowed.join(' | ')}`,
                `改成 ${allowed.map((x) => `${dim}="${x}"`).join(' / ')} 之一`);
            }
          }
        }
        // DS014 用了底层库的记忆型 prop
        for (const alias of conventions.priorAliases?.items || []) {
          if (alias.antd === alias.ours) continue;
          const a = attrMap.get(alias.antd);
          if (!a) continue;
          if (alias.value !== '*' && alias.value !== 'true') {
            const v = literalOf(a);
            if (v !== undefined && v !== alias.value) continue;
          }
          if (attrMap.has(alias.ours)) continue;
          const shown = isBare(a) ? alias.antd : `${alias.antd}${literalOf(a) !== undefined ? `="${literalOf(a)}"` : ''}`;
          const want = alias.ourValue === 'true' ? alias.ours : `${alias.ours}="${alias.ourValue}"`;
          push('DS014', file, sf, a.getStart(sf), `${base} 写了 ${shown}（底层库的词），契约里没有这个 prop`, `改成 ${want}`);
        }
        // DS005 图标按钮缺 label
        if (base === 'Button' && attrMap.has('isIconOnly') && !attrMap.has('label')) {
          push('DS005', file, sf, opening.getStart(sf), 'isIconOnly 的 Button 没有 label，读屏会得到空节点');
        }
      }

      // DS011 手写弹层
      const roleAttr = attrMap.get('role');
      if (roleAttr && literalOf(roleAttr) === 'dialog' && tag !== 'dialog' && base !== 'Modal') {
        push('DS011', file, sf, opening.getStart(sf), `用 <${tag}> 手写弹层，缺少焦点陷阱与 inert 背景`, '改用 Modal（其行为由 @ds/ui 的适配器提供）');
      }
      // DS012 combobox 缺 aria
      if (roleAttr && literalOf(roleAttr) === 'combobox') {
        const missing = ['aria-expanded', 'aria-controls'].filter((x) => !attrMap.has(x));
        if (missing.length) push('DS012', file, sf, opening.getStart(sf), `combobox 缺 ${missing.join(' / ')}，读屏无法播报展开状态`, '改用 Select，或补齐这两个属性');
      }

      // DS001 / DS002 只查 style 对象字面量，不碰字符串
      const styleAttr = attrMap.get('style');
      if (styleAttr && styleAttr.initializer && ts.isJsxExpression(styleAttr.initializer)) {
        const expr = styleAttr.initializer.expression;
        if (expr && ts.isObjectLiteralExpression(expr)) {
          for (const p of expr.properties) {
            if (!ts.isPropertyAssignment(p)) continue;
            const key = p.name.getText(sf).replace(/^['"]|['"]$/g, '');
            const val = p.initializer;
            const v = ts.isStringLiteral(val) ? val.text : undefined;
            if (!v) continue;
            if (COLOR_PROPS.has(key) && /^(#|rgb|hsl|oklch)/.test(v)) push('DS001', file, sf, p.getStart(sf), `硬编码颜色 "${v}"`);
            if (/^\d+(\.\d+)?(px|rem)$/.test(v)) push('DS002', file, sf, p.getStart(sf), `硬编码尺寸 "${key}: ${v}"`);
          }
        }
      }

      // DS006 页面越界
      if (surfaceKey && surfaces[surfaceKey] && known.has(base) && !seenSurfaceTags.has(base)) {
        seenSurfaceTags.add(base);
        const s = surfaces[surfaceKey];
        if (!s.allowed.includes(base)) {
          const forbidden = (s.forbidden || []).find((f) => f.component === base);
          push('DS006', file, sf, opening.getStart(sf), `${base} 不允许出现在 ${s.title}${forbidden ? `：${forbidden.because}` : ''}`,
            `改用 ${s.allowed.slice(0, 4).join(' / ')} 等允许的组件`);
        }
      }
      // DS008 裸 Input（看祖先里有没有 FormField）
      if (base === 'Input' && !ancestors.includes('FormField')) {
        push('DS008', file, sf, opening.getStart(sf), 'Input 未包在 FormField 里，label 与错误态会丢失');
      }
    }

    // DS003 !important：任何 JSX 文本 / 模板串里出现都算（这本来就是给 CSS 内容用的）
    if (ts.isJsxText(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
      const t = node.getText(sf);
      const i = t.indexOf('!important');
      if (i >= 0) push('DS003', file, sf, node.getStart(sf) + i);
    }

    if (ts.isJsxElement(node)) {
      ancestors.push(node.openingElement.tagName.getText(sf).split('.')[0]);
      for (const c of node.children) visit(c);
      ancestors.pop();
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

for (const f of files) lintFile(f);

findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col);
const errors = findings.filter((f) => f.severity === 'error').length;
const warns = findings.length - errors;

if (jsonOut) {
  console.log(JSON.stringify({ ok: errors === 0, summary: { errors, warnings: warns }, findings }, null, 2));
} else {
  let last = null;
  for (const f of findings) {
    if (f.file !== last) {
      console.log(`\n${relative(process.cwd(), f.file)}`);
      last = f.file;
    }
    console.log(`  ${f.line}:${f.col}  ${f.code}  ${f.severity === 'error' ? '✗' : '!'}  ${f.message}`);
    if (f.fix) console.log(`             → ${f.fix}`);
  }
  console.log(`\n${errors} error, ${warns} warning`);
}
process.exit(errors > 0 ? 1 : 0);
