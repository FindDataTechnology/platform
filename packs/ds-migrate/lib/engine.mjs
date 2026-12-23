/**
 * 迁移引擎：把「读代码 → 出计划 → 落改动」拆成三步，每步都能单独被 CLI 和 MCP 调用。
 *
 * 设计原则（这是它敢碰存量系统的原因）：
 *   1. **不改没把握的文件。** 只要有一个 prop 映射不到契约，整文件阻塞并把理由写清楚，绝不半迁移。
 *   2. **判据在外面。** 引擎不判断"改得对不对"，只产出改动；对不对交给 ds lint-ast + tsc。
 *   3. **一切可重放。** 计划与结果都写进 ledger，重跑幂等，人接手时知道停在哪。
 */
import ts from 'typescript';

const SKIP_DIRS = new Set(['node_modules', 'out', 'dist', 'build', '.git', '.dsm', 'generated', 'coverage']);

/* ---------------- 读 ---------------- */

const tagText = (n) => n.getText().replace(/\s+/g, '');

const literalOf = (initializer) => {
  if (!initializer) return { kind: 'boolean', value: true };
  if (ts.isStringLiteral(initializer)) return { kind: 'string', value: initializer.text };
  if (ts.isJsxExpression(initializer) && initializer.expression) {
    const e = initializer.expression;
    if (ts.isStringLiteral(e)) return { kind: 'string', value: e.text };
    if (e.kind === ts.SyntaxKind.TrueKeyword) return { kind: 'boolean', value: true };
    if (e.kind === ts.SyntaxKind.FalseKeyword) return { kind: 'boolean', value: false };
    return { kind: 'dynamic', value: null };
  }
  return { kind: 'dynamic', value: null };
};

/** 解析一个文件：来自 antd 的导入、所有 JSX 元素、原生控件用量。 */
export function analyze(file, src) {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const antdNamed = [];
  const otherImports = [];
  const elements = [];
  const raw = { button: 0, input: 0, select: 0, table: 0 };
  const lines = src.split('\n');

  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const from = node.moduleSpecifier.text;
      const names = [];
      const clause = node.importClause;
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) names.push(el.name.text);
      }
      if (from === 'antd') antdNamed.push(...names);
      else otherImports.push({ from, names });
    }

    if (ts.isJsxSelfClosingElement(node) || ts.isJsxElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const tag = tagText(opening.tagName);
      if (/^(button|input|select|table)$/.test(tag)) raw[tag]++;

      const attrs = opening.attributes.properties
        .filter((p) => ts.isJsxAttribute(p))
        .map((a) => {
          const lit = literalOf(a.initializer ?? undefined);
          return {
            name: a.name.getText(),
            nameStart: a.name.getStart(),
            attrStart: a.getStart(),
            attrEnd: a.getEnd(),
            kind: lit.kind,
            value: lit.value,
          };
        });

      // 只认「元素里只有一段纯文本」的情况：能安全搬成 prop，其它一律当复杂子节点
      let childrenText = null;
      if (ts.isJsxElement(node)) {
        const hasNonText = node.children.some((c) => !ts.isJsxText(c) && !ts.isJsxExpression(c));
        const texts = node.children.filter((c) => ts.isJsxText(c) && c.text.trim());
        if (!hasNonText && texts.length === 1) {
          childrenText = { text: texts[0].text.trim(), start: texts[0].getStart(), end: texts[0].getEnd() };
        }
      }

      const hasChildren =
        ts.isJsxElement(node) &&
        node.children.some((c) => ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c) || (ts.isJsxText(c) && c.text.trim()) || ts.isJsxExpression(c));

      elements.push({
        tag,
        hasChildren,
        start: node.getStart(),
        line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        tagStart: opening.tagName.getStart(),
        tagEnd: opening.tagName.getEnd(),
        openTagEnd: opening.getEnd(),
        closeTagStart: ts.isJsxElement(node) && node.closingElement ? node.closingElement.tagName.getStart() : null,
        closeTagEnd: ts.isJsxElement(node) && node.closingElement ? node.closingElement.tagName.getEnd() : null,
        closeElementStart: ts.isJsxElement(node) && node.closingElement ? node.closingElement.getStart() : null,
        closeElementEnd: ts.isJsxElement(node) && node.closingElement ? node.closingElement.getEnd() : null,
        attrs,
        childrenText,
      });
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);

  return { file, lines: lines.length, antdNamed: [...new Set(antdNamed)], otherImports, elements, raw };
}

/* ---------------- 判 ---------------- */

/**
 * 出计划：哪些元素能自动改、改成什么、哪些必须人来做。
 * 只要有一个阻塞项，整个文件就 blocked —— 半迁移的文件比重构前更难维护。
 */
const specOf = (map, tag) => map.components[tag] || map.typography?.[tag] || null;

export function plan(analysis, contract, map) {
  const antdSet = new Set(analysis.antdNamed);
  const actions = [];
  const blockers = [];
  const importedUnmapped = [];

  for (const name of analysis.antdNamed) {
    if (map.unmappable[name]) importedUnmapped.push({ name, reason: map.unmappable[name] });
    else if (!specOf(map, name) && !(map.namespace?.[name] || []).some((m) => specOf(map, m))) {
      importedUnmapped.push({ name, reason: '映射表里没有登记，先补 map.json 再迁' });
    }
  }
  for (const u of importedUnmapped) {
    blockers.push({ kind: 'unmappable-import', at: u.name, reason: u.reason });
  }

  // 命名空间导入（antd 的 Typography.Text）不能用 map.components['Typography'] 表达：
  // 根名 `Typography` 本身没有契约对应物，得看它被用到的成员是不是都映射到了。
  const namespaceReplacements = [];
  const usedMembers = new Map();
  for (const el of analysis.elements) {
    const [root, member] = el.tag.split('.');
    if (!member) continue;
    if (!usedMembers.has(root)) usedMembers.set(root, new Set());
    usedMembers.get(root).add(el.tag);
  }
  for (const name of analysis.antdNamed) {
    if (!map.namespace?.[name]) continue;
    const used = [...(usedMembers.get(name) || [])];
    const specs = used.map((t) => ({ tag: t, spec: specOf(map, t) }));
    const missing = specs.filter((x) => !x.spec);
    if (missing.length) {
      blockers.push({ kind: 'unmappable-member', at: missing.map((m) => m.tag).join(', '), reason: '命名空间成员里有契约没有的东西' });
      continue;
    }
    namespaceReplacements.push({ root: name, targets: [...new Set(specs.map((x) => x.spec.to))] });
  }

  const perElement = [];
  for (const el of analysis.elements) {
    if (!antdSet.has(el.tag.split('.')[0])) continue; // 不是 antd 来的，不碰

    const spec = specOf(map, el.tag);
    if (!spec) {
      blockers.push({ kind: 'unmapped-element', at: `${el.tag}（第 ${el.line} 行）`, reason: map.unmappable[el.tag] || '未登记' });
      continue;
    }
    const target = contract.components[spec.to];
    if (!target) {
      blockers.push({ kind: 'no-contract', at: `${el.tag} → ${spec.to}`, reason: '契约里没有这个组件，先 ds add' });
      continue;
    }
    const allowed = new Set((target.props || []).map((p) => p.name));
    const edits = [];
    const itemBlockers = [];
    const produced = new Set();
    if (el.hasChildren) produced.add('children');   // 容器组件的 children 是 JSX 子节点，天然满足
    let childrenToLabel = null;

    for (const attr of el.attrs) {
      const human = spec.human?.[attr.name];
      if (human) {
        itemBlockers.push({ kind: 'human-prop', at: `${el.tag}.${attr.name}（第 ${el.line} 行）`, reason: human });
        continue;
      }
      const values = spec.propValues?.[attr.name];
      if (values) {
        if (attr.kind !== 'string' && attr.kind !== 'boolean') {
          itemBlockers.push({ kind: 'dynamic-enum', at: `${el.tag}.${attr.name}={…}（第 ${el.line} 行）`, reason: '动态值无法静态落成契约枚举，需人确认取值集合' });
          continue;
        }
        const mapped = values[String(attr.value)];
        if (!mapped) {
          itemBlockers.push({ kind: 'unmapped-value', at: `${el.tag} ${attr.name}="${attr.value}"`, reason: `这个取值在契约里没有对应项` });
          continue;
        }
        const [prop, value] = mapped;
        edits.push({ kind: 'replace-attr', start: attr.attrStart, end: attr.attrEnd, text: `${prop}="${value}"` });
        produced.add(prop);
        actions.push({ kind: 'map-value', at: `${el.tag} ${attr.name}="${attr.value}" → ${prop}="${value}"` });
        continue;
      }
      const boolTo = spec.booleanTo?.[attr.name];
      if (boolTo) {
        if (attr.kind !== 'boolean') {
          itemBlockers.push({ kind: 'weird-boolean', at: `${el.tag}.${attr.name}`, reason: '布尔语义被当成表达式用了，需人确认' });
          continue;
        }
        const [prop, value] = boolTo;
        edits.push({ kind: 'replace-attr', start: attr.attrStart, end: attr.attrEnd, text: `${prop}="${value}"` });
        produced.add(prop);
        actions.push({ kind: 'boolean-to-variant', at: `${el.tag} ${attr.name} → ${prop}="${value}"` });
        continue;
      }
      const renamed = spec.props?.[attr.name];
      const nextName = renamed || attr.name;
      if (allowed.has(nextName)) {
        produced.add(nextName);
        if (renamed && renamed !== attr.name) {
          edits.push({ kind: 'rename-attr', start: attr.nameStart, end: attr.nameStart + attr.name.length, text: renamed });
          actions.push({ kind: 'rename-prop', at: `${el.tag}.${attr.name} → ${renamed}` });
        }
        continue;
      }
      if (nextName === 'children') {
        produced.add('children');
        continue;
      }
      itemBlockers.push({ kind: 'unknown-prop', at: `${el.tag}.${attr.name}（第 ${el.line} 行）`, reason: `契约 ${spec.to} 没有这个 prop` });
    }

    // 子节点变 label（antd 的按钮/标签文案写在 children 里，契约要 label）
    if (spec.childrenTo && !produced.has(spec.childrenTo)) {
      if (el.childrenText && typeof el.childrenText === 'object') {
        childrenToLabel = el.childrenText;
        produced.add(spec.childrenTo);
        actions.push({ kind: 'children-to-prop', at: `${el.tag} 文案「${el.childrenText.text}」→ ${spec.childrenTo}` });
      }
    }

    // 必填项校验：契约说必填、计划里没产出 → 阻塞，不猜
    for (const p of target.props || []) {
      if (p.required && !produced.has(p.name)) {
        const hint = spec.requireHint?.[p.name] || `契约 ${spec.to} 的必填 prop：${p.description || p.name}`;
        itemBlockers.push({ kind: 'missing-required', at: `${el.tag}（第 ${el.line} 行）缺 ${p.name}`, reason: hint });
      }
    }

    if (itemBlockers.length) blockers.push(...itemBlockers);
    else {
      edits.push({ kind: 'rename-tag', start: el.tagStart, end: el.tagEnd, text: spec.to });
      if (el.closeTagStart !== null) edits.push({ kind: 'rename-tag', start: el.closeTagStart, end: el.closeTagEnd, text: spec.to });
      if (childrenToLabel) {
        edits.push({ kind: 'insert-label', start: el.tagEnd, end: el.tagEnd, text: ` ${spec.childrenTo}="${childrenToLabel.text}"` });
        if (el.closeElementStart !== null) {
          // 文案已经是 prop 了，闭标签没有存在意义：<X label="保存" /> 更接近人写出来的样子
          edits.push({ kind: 'self-close', start: el.openTagEnd - 1, end: el.openTagEnd - 1, text: '/' });
          edits.push({ kind: 'drop-close', start: el.closeElementStart, end: el.closeElementEnd, text: '' });
          edits.push({ kind: 'drop-children', start: childrenToLabel.start, end: childrenToLabel.end, text: '' });
        } else {
          edits.push({ kind: 'drop-children', start: childrenToLabel.start, end: childrenToLabel.end, text: '' });
        }
      }
      perElement.push({ tag: el.tag, to: spec.to, line: el.line, edits });
    }
  }

  const mappable = blockers.length === 0 && perElement.length > 0;
  const effort = actions.length + blockers.length * 3;
  return {
    file: analysis.file,
    mappable,
    blocked: blockers.length > 0,
    elements: analysis.elements.filter((e) => antdSet.has(e.tag.split('.')[0])).length,
    perElement,
    actions,
    blockers,
    namespaceReplacements,
    effort,
    estMinutes: Math.round(effort * 1.5 + analysis.lines * 0.15),
  };
}

/* ---------------- 改 ---------------- */

const applyEdits = (src, edits) => {
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let out = src;
  for (const e of sorted) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
};

export function apply(analysis, src, planResult, map) {
  if (!planResult.mappable) return { text: src, changed: false };

  const edits = [];
  for (const el of planResult.perElement) edits.push(...el.edits);

  // import 重写：mapped 走 @ds/ui，未映射（理论上为 0，否则已 blocked）留在 antd
  if (analysis.antdNamed.length) {
    const sf = ts.createSourceFile(analysis.file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    for (const stmt of sf.statements) {
      if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
      if (stmt.moduleSpecifier.text !== 'antd') continue;
      const clause = stmt.importClause;
      if (!clause?.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue;
      const mapped = [];
      const kept = [];
      const nsMap = new Map((planResult.namespaceReplacements || []).map((n) => [n.root, n.targets]));
      for (const el of clause.namedBindings.elements) {
        const name = el.name.text;
        const spec = specOf(map, name);
        if (spec) mapped.push(spec.to);
        else if (nsMap.has(name)) mapped.push(...nsMap.get(name));
        else kept.push(name);
      }
      const lines = [];
      if (mapped.length) lines.push(`import { ${[...new Set(mapped)].join(', ')} } from '${map.target}';`);
      if (kept.length) lines.push(`import { ${kept.join(', ')} } from 'antd';`);
      edits.push({ start: stmt.getStart(), end: stmt.getEnd(), text: lines.join('\n') });
    }
  }

  const text = applyEdits(src, edits);
  return { text, changed: text !== src, edits: edits.length };
}

/* ============================================================================
 * 第二条车道：页面里的原生控件 → 自研原子件（不是 antd → ds）
 *
 * 为什么这条车道必须存在：自有系统里 antd 是 0 处，真正重复的是页面里手搓的
 * `<button className="...">`。它们和原子件是同一层东西的两个写法，所以迁移不是
 * 「换视觉」，而是「把调用点搬到原子件的接入面上」，视觉必须一模一样。
 *
 * 因此目标原子件必须是**裸模式**（variant="bare" / unstyled）：只输出调用方自己的
 * className，不叠加原子件样式。这样标签替换在视觉上是恒等变换，
 * 换来的是：每个交互控件都变成可观测、可统一改版的组件实例。
 *
 * 纪律：
 *   1. 只换标签 + 注入 import，不动任何其它属性（className / data-* / aria-* / onClick 原样）。
 *   2. 认不出的（<table>、多选 select、命名冲突、原子件文件不存在）一律阻塞，不猜。
 *   3. 视觉归一（去掉裸模式、换成 variant/size）是第二阶段，按文件推进、要有视觉验收。
 * ========================================================================== */

const NATIVE_TAGS = new Set(['button', 'input', 'select', 'textarea', 'table']);

/** 读：原生控件 + 本文件已有的 import 形状（判断命名冲突和 import 注入位置） */
export function analyzeNative(file, src) {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const elements = [];
  const imports = [];
  const declared = new Set();

  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const names = [];
      const clause = node.importClause;
      if (clause) {
        if (clause.name) names.push(clause.name.text);
        if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) names.push(el.name.text);
        }
        if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) names.push(clause.namedBindings.name.text);
      }
      imports.push({
        from: node.moduleSpecifier.text,
        names,
        start: node.getStart(),
        end: node.getEnd(),
        namedEnd: clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.getEnd() : null,
        isTypeOnly: !!clause?.isTypeOnly,
      });
    }
    // 文件里自己声明的同名符号（const Button = … / function Button / import 别名）
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) declared.add(node.name.text);
    if (ts.isFunctionDeclaration(node) && node.name) declared.add(node.name.text);
    if (ts.isClassDeclaration(node) && node.name) declared.add(node.name.text);

    if (ts.isJsxSelfClosingElement(node) || ts.isJsxElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const tag = tagText(opening.tagName);
      if (NATIVE_TAGS.has(tag)) {
        const attrs = [];
        let hasSpread = false;
        for (const p of opening.attributes.properties) {
          if (ts.isJsxAttribute(p)) attrs.push({ name: p.name.getText(), kind: literalOf(p.initializer ?? undefined).kind, value: literalOf(p.initializer ?? undefined).value, start: p.getStart(), end: p.getEnd() });
          else hasSpread = true;
        }
        let childKind = 'none';
        if (ts.isJsxElement(node)) {
          const kids = node.children.filter((c) => !(ts.isJsxText(c) && !c.text.trim()));
          if (kids.length === 0) childKind = 'empty';
          else if (kids.every((c) => ts.isJsxText(c))) childKind = 'text';
          else if (kids.every((c) => ts.isJsxSelfClosingElement(c) || ts.isJsxElement(c))) childKind = 'elements';
          else childKind = 'mixed';
        }
        elements.push({
          tag,
          hasSpread,
          childKind,
          attrs,
          line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          tagStart: opening.tagName.getStart(),
          tagEnd: opening.tagName.getEnd(),
          closeTagStart: ts.isJsxElement(node) && node.closingElement ? node.closingElement.tagName.getStart() : null,
          closeTagEnd: ts.isJsxElement(node) && node.closingElement ? node.closingElement.tagName.getEnd() : null,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);

  return { file, imports, declared: [...declared], elements, lines: src.split('\n').length };
}

/** 判：每个原生控件换成哪个原子件；换不了的写明理由 */
export function planNative(analysis, map, opts = {}) {
  const native = map.native || {};
  const atoms = native.atoms || {};
  // 仓级的「按设计保留」由 profile.nativeKeep 提供，和 map 里那几条通用理由合并。
  // 有它，一个仓完全用不上的控件（比如 radix 复合 select）就不会把整个文件冻住：
  // 变成一条写明理由的保留，而不是一个永远等不到的阻塞。
  const keepList = { ...(native.keep || {}), ...(opts.keepExtra || {}) };
  const deferred = native.deferred || {};
  const exists = opts.atomExists || (() => true);
  const atomHome = native.atomHome || [];
  const inAtomHome = atomHome.some((pre) => String(analysis.file).replace(/\\/g, '/').includes(pre));
  const actions = [];
  const blockers = [];
  const keeps = [];
  const debts = [];

  for (const el of analysis.elements) {
    // 原子件本体：原生标签本来就该在这里（它就是包住原生元素的那一层）
    if (inAtomHome) {
      keeps.push({ at: `${el.tag}（第 ${el.line} 行）`, reason: '原子件本体：原生标签是它的实现，不该被换掉' });
      continue;
    }
    const typeAttr = el.attrs.find((a) => a.name === 'type');
    const key = `${el.tag}.${typeAttr ? typeAttr.value : ''}`;
    // 显式「不换」：有理由的保留，会计入 keeps，不会变成沉默
    if (keepList[key] || keepList[el.tag]) {
      keeps.push({ at: `${el.tag}${typeAttr ? ` type="${typeAttr.value}"` : ''}（第 ${el.line} 行）`, reason: keepList[key] || keepList[el.tag] });
      continue;
    }
    // 同一个 tag 因 type 不同可以落到不同原子件：<input type="checkbox"> 是勾选，
    // <input type="text"> 是文本输入，二者语义不同，不能共用一个接入面。
    const spec = atoms[key] || atoms[el.tag];
    if (!spec) {
      blockers.push({ kind: 'no-atom', at: `${el.tag}（第 ${el.line} 行）`, reason: 'map 里没有这个原生标签的原子件，先定接入面' });
      continue;
    }
    if (el.tag === 'select' && el.attrs.some((a) => a.name === 'multiple')) {
      blockers.push({ kind: 'wrong-atom', at: `<select multiple>（第 ${el.line} 行）`, reason: '多选是另一种交互，契约的 Select 是单选' });
      continue;
    }
    if (deferred[`${el.tag}.${typeAttr ? typeAttr.value : ''}`] || deferred[el.tag]) {
      debts.push({ at: `${el.tag}（第 ${el.line} 行）`, reason: deferred[`${el.tag}.${typeAttr ? typeAttr.value : ''}`] || deferred[el.tag] });
    }
    if (!exists(spec.module)) {
      blockers.push({ kind: 'atom-missing', at: `${spec.module}（${el.tag} 第 ${el.line} 行）`, reason: '原子件文件不存在：这个仓还没有接入面，先建' });
      continue;
    }
    // 文件在 ≠ 它是我们的接入面。存量仓常有自己那套 ui/button（shadcn / radix / cva），
    // 没有裸模式；往里注入 variant="bare" 不是恒等变换，是把页面视觉整片换掉。
    // 判据只看一件事：这个原子件认不认「裸」（bare / unstyled）。
    if (opts.atomSupportsBare && !opts.atomSupportsBare(spec.module)) {
      blockers.push({
        kind: 'atom-foreign',
        at: `${spec.module}（${el.tag} 第 ${el.line} 行）`,
        reason: '本仓这个路径上已有一套自己的组件（没有裸模式），不是接入面原子件：先由人决定是替换成接入面，还是把接入面落到别的路径',
      });
      continue;
    }
    // 认「裸」是必要条件，不是充分条件：还得是这个原生标签的包装。
    // 否则会把 `<select><option>` 换成 radix 复合控件，选项静默失效而三道闸门全绿。
    if (opts.atomRendersNative && !opts.atomRendersNative(spec.module, el.tag)) {
      blockers.push({
        kind: 'atom-shape',
        at: `${spec.module}（${el.tag} 第 ${el.line} 行）`,
        reason: `这个原子件不渲染原生 <${el.tag}>（多半是另一套复合控件），机械替换会丢掉语义：先由人决定换组件还是保留原生`,
      });
      continue;
    }
    // 命名冲突：文件里已有同名符号，且不是从该模块导入的。
    // 「同一个模块」必须按解析后的文件判断，不能按字符串判断：把一个文件里已有的
    // `@/components/ui/button` 认成「另一个模块」，就会在旁边再写一条
    // `../components/ui/button`，于是同一个 Button 声明两遍——语法闸门当场报
    // 「The symbol "Button" has already been declared」。
    const sameMod = (from) => (opts.sameModule ? opts.sameModule(from, spec.module) : from === spec.module);
    const fromModule = analysis.imports.find((i) => sameMod(i.from));
    const alreadyFromModule = fromModule && fromModule.names.includes(spec.export);
    const conflict = (analysis.declared.includes(spec.export) || analysis.imports.some((i) => i.from !== spec.module && i.names.includes(spec.export))) && !alreadyFromModule;
    // 同名冲突不再一律暂停：接管面引入的是一个**新符号**，只要这个名字在本文件里还没被占用，
    // 就可以确定性地起别名 `Ds<Export>`（`Button as DsButton`）。这不是猜——名字唯一、规则固定，
    // 且我们只新增 import，不重命名文件里已有的任何符号，所以不会把别人的引用改坏。
    let target = spec.export;
    if (conflict) {
      const alias = `Ds${spec.export}`;
      const taken = analysis.declared.includes(alias) || analysis.imports.some((i) => i.names.includes(alias));
      if (taken) {
        blockers.push({ kind: 'name-conflict', at: `${spec.export}（${el.tag} 第 ${el.line} 行）`, reason: `本文件已有 ${spec.export}，连备选别名 ${alias} 也被占用了，需人定` });
        continue;
      }
      target = alias;
    }
    actions.push({
      kind: 'tag-to-atom',
      at: `<${el.tag}>第 ${el.line} 行 → <${target}${spec.extraProps ? ' ' + spec.extraProps : ''}>`,
      to: target,
    });
  }

  const blocked = blockers.length > 0;
  return {
    file: analysis.file,
    lane: 'native',
    mappable: !blocked && actions.length > 0,
    blocked,
    controls: analysis.elements.length,
    actions,
    blockers,
    keeps,
    debts,
    // 裸模式数量 = 这次替换引入的技术债（下一阶段要按文件还）
    bareDebt: actions.length,
    effort: actions.length + blockers.length * 3,
    estMinutes: Math.round(actions.length * 0.4 + blockers.length * 3 + (analysis.lines || 0) * 0.02),
  };
}

/**
 * 把 map 里的模块标识变成「这个文件里该写的 import 路径」。
 *
 * 有 `@` 别名的仓：`@/components/ui/button` 原样写进去。
 * 没配别名（或配了但 tsconfig 不认）的仓：同一个文件落成相对路径 `../components/ui/button` ——
 * 否则补进去的 import 会让整仓编译不过，这是跨仓迁移第一个会踩的坑。
 */
export function moduleSpecifierFor(spec, file, { importStyle = 'alias', roots = { '@': 'src' } } = {}) {
  const m = String(spec)
  if (importStyle !== 'relative' || !m.startsWith('@/')) return m
  const root = roots['@'] || 'src'
  const target = `${root}/${m.slice(2)}`
  const fromDir = String(file).replace(/\\/g, '/').split('/').slice(0, -1).join('/') || '.'
  const rel = pathRelative(fromDir, target)
  return rel.startsWith('.') ? rel : `./${rel}`
}

function pathRelative(fromDir, to) {
  const a = fromDir.split('/').filter(Boolean)
  const b = to.split('/').filter(Boolean)
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  const up = new Array(a.length - i).fill('..')
  return [...up, ...b.slice(i)].join('/')
}

/** 改：换标签 + 补 import，其它一律不动 */
export function applyNative(analysis, src, planResult, map, opts = {}) {
  if (!planResult.mappable) return { text: src, changed: false, edits: 0 }
  const specifier = opts.specifier || ((m) => m);
  const atoms = (map.native || {}).atoms || {};
  const edits = [];
  const needed = new Map(); // 实际该写的 specifier -> Set(exports)
  const sameMod = (from, target) => (opts.sameModule ? opts.sameModule(from, target) : from === target);
  // 引号跟文件走：混进来的单引号 import 会被 biome/prettier 全文件重排，diff 噪音太大
  const dq = (src.match(/from "/g) || []).length;
  const sq = (src.match(/from '/g) || []).length;
  const Q = dq >= sq ? '"' : "'";

  // 从计划里的行号反查元素（计划是给人读的，落改要用 AST 位置）
  const byLine = new Map();
  for (const el of analysis.elements) {
    if (!byLine.has(el.line)) byLine.set(el.line, []);
    byLine.get(el.line).push(el);
  }
  const byAction = new Map();
  for (const a of planResult.actions) {
    const ln = Number((a.at.match(/第 (\d+) 行/) || [])[1]);
    if (!byAction.has(ln)) byAction.set(ln, a);
  }
  const plannedLines = [...byAction.keys()];

  for (const line of plannedLines) {
    const el = (byLine.get(line) || [])[0];
    if (!el) continue;
    const elType = el.attrs.find((a) => a.name === 'type');
    const spec = atoms[`${el.tag}.${elType ? elType.value : ''}`] || atoms[el.tag];
    if (!spec) continue;
    const target = (byAction.get(line) && byAction.get(line).to) || spec.export;
    edits.push({ kind: 'rename-tag', start: el.tagStart, end: el.tagEnd, text: target });
    if (el.closeTagStart !== null) edits.push({ kind: 'rename-tag', start: el.closeTagStart, end: el.closeTagEnd, text: target });
    if (spec.extraProps) edits.push({ kind: 'insert-props', start: el.tagEnd, end: el.tagEnd, text: ` ${spec.extraProps}` });
    // 原子件已内含该属性的语义时把它删掉：`<input type="checkbox">` → `<Checkbox>`（Checkbox 内部就渲染 type="checkbox"，
    // 外面再传一遍既冗余又过不了类型闸门：CheckboxProps 显式 Omit<"type">）
    for (const name of spec.dropProps || []) {
      const hit = el.attrs.find((a) => a.name === name && a.start !== undefined);
      if (!hit) continue;
      let start = hit.start;
      while (start > 0 && /\s/.test(src[start - 1])) start--;
      edits.push({ kind: 'drop-attr', start, end: hit.end, text: '' });
    }
    // 这个文件里已经用别的写法引过同一个原子件时，沿用它那种写法，
    // 而不是在旁边再引入一份（双份 import 同名符号 = 整个文件编译不过）。
    const reuse = analysis.imports.find((i) => i.namedEnd !== null && sameMod(i.from, spec.module));
    const mod = reuse ? reuse.from : specifier(spec.module, analysis.file);
    if (!needed.has(mod)) needed.set(mod, new Set());
    // 起了别名就记 `Button as DsButton`，导入语句照此写
    needed.get(mod).add(target === spec.export ? spec.export : `${spec.export} as ${target}`);
  }

  // import 注入
  for (const [mod, exports] of needed) {
    const existing = analysis.imports.find((i) => i.from === mod && i.namedEnd !== null);
    if (existing) {
      const missing = [...exports].filter((e) => !existing.names.includes(e.split(' as ')[0]));
      if (missing.length) edits.push({ kind: 'import-add', start: existing.namedEnd - 1, end: existing.namedEnd - 1, text: `, ${missing.join(', ')}` });
    } else {
      const lastImport = analysis.imports[analysis.imports.length - 1];
      const at = lastImport ? lastImport.end : 0;
      edits.push({ kind: 'import-new', start: at, end: at, text: `\nimport { ${[...exports].join(', ')} } from ${Q}${mod}${Q};` });
    }
  }

  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = src;
  for (const e of sorted) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return { text: out, changed: out !== src, edits: edits.length };
}

export function listSources(root, fs, path) {
  const out = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        walk(p);
      } else if (/\.(tsx|jsx|ts)$/.test(ent.name) && !/\.d\.ts$/.test(ent.name)) out.push(p);
    }
  };
  walk(root);
  return out.sort();
}
