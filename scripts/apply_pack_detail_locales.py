#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""一次性文案注入（overhaul-pack-detail-presentation）——最小版。

## 为什么是文本插入、不是 json.dumps

本仓的 locale 文件里存在**缩进不一致的块**（实测 en 的 `inspector` 块内是 4 空格，
别处是 6 空格）。所以 `json.dumps(json.loads(x), indent=2)` 必然改掉那些行，
diff 从「加 N 行」变成「加 N 行 + 改 M 行」，并且**必然与并行会话的 locale 改动
冲突**——2026-11-23 实测五个 locale 五个内容冲突，根因全是这个，不是语义冲突。

## 规则

每个 locale 里，所有新键都挂在 **`packs.specSheet` 这个对象的末尾**，锚点是它的
最后一项 `"compactExternalSystems"`（紧跟其后是 `},`）。插入形态固定：

    "compactExternalSystems": "...",     ← 锚点行补逗号
    "新键A": ...,
    ...
    "新键Z": ...                          ← 末项不加逗号，由原 `},` 收口

一处锚点、一条规则、无分支，每插一处立刻 `json.loads` 校验。sections 与
catalog.lead 用「带旧值的整行替换」（不碰缩进）。幂等：键已存在则跳过。

    python3 scripts/apply_pack_detail_locales.py --dry
    python3 scripts/apply_pack_detail_locales.py
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LOCALES = ["en", "zh-CN", "es", "fr", "ja"]
DRY = "--dry" in sys.argv

NEW = {
    "en": {
        "bindingsTitle": "External systems",
        "bindingsHint": "What this pack needs from your own systems, before you decide to install.",
        "memoryFromPlatform": "platform default",
        "memoryFromRole": "set by this role",
        "memoryCharterAgent": "{{role}}",
        "rosterEdgesList": "handoffs: {{list}}",
        "rosterEdgesEmpty": "no handoff between posts (each is triggered on its own)",
        "acceptance": "Acceptance",
        "acceptanceUndeclared": "This pack declares no acceptance assertions.",
        "acceptanceTarget": "target: {{target}}",
        "acceptanceAnyPost": "any post",
        "monitoring": "Monitoring",
        "monitoringUndeclared": "This pack declares no monitoring.",
        "monitoringCriteria": "What counts as anomalous",
        "monitoringEscalate": "Escalate when",
        "monitoringSeverity": "Default severity: {{severity}}",
        "monitoringNotify": "Notify via {{channel}}",
        "output": "What the team produces",
        "outputUndeclared": "This pack declares no product cards.",
        "outputDiscipline": "How to submit: {{discipline}}",
        "bindingSystem": "System",
        "bindingSurface": "What it touches",
        "bindingDirection": "Direction",
        "bindingCredential": "Credential",
        "bindingRequired": "Required",
        "bindingOptional": "Optional",
        "bindingNote": "Note",
        "expandPersona": "Read the full role brief",
        "collapsePersona": "Collapse",
        "toolkitNarrowing": "Role tool faces",
        "memoryValue": {"empty": "—", "process": {"cold_after_days": "never"}},
        "memoryAxis": {"store": "Where it is stored", "read": "What it reads", "write": "Who may write", "process": "How it is aged"},
        "memorySubkey": {
            "store": {"home": "partition"},
            "read": {"scope": "scope", "budget": "budget"},
            "write": {"authority": "authority"},
            "process": {"distill": "distill", "promote_after": "promote after", "cold_after_days": "cold after (days)"},
        },
        "memoryValueLabel": {
            "store": {"home": {"member": "this member's own partition", "fleet": "the whole team's shared partition", "person": "the owner's personal root"}},
            "read": {"scope": {"own+shared": "own + shared", "shared": "shared only", "off": "off"}},
            "write": {"authority": {"private": "only itself", "shared": "written for the team"}},
            "process": {"distill": {"on": "on", "off": "off", "inherit": "inherit from the level above"}},
        },
        "assertion": {
            "post-materialized": "post materialized",
            "first-round-fired": "first round fired",
            "report-landed": "report landed",
            "escalate-bounded": "escalations bounded",
            "llm-judged": "judged by a model",
        },
        "monitoringSeverityValue": {"low": "low", "normal": "normal", "high": "high"},
        "outputArtifact": {"doc": "document", "dashboard": "dashboard", "form": "form", "record-view": "record view"},
    },
    "zh-CN": {
        "bindingsTitle": "外部系统",
        "bindingsHint": "安装前先看清这个包要用到你自己的哪些系统、碰什么。",
        "memoryFromPlatform": "平台默认",
        "memoryFromRole": "本岗位设定",
        "memoryCharterAgent": "{{role}}",
        "rosterEdgesList": "交接：{{list}}",
        "rosterEdgesEmpty": "岗位之间没有交接（各自按节奏触发）",
        "acceptance": "验收",
        "acceptanceUndeclared": "本包未声明验收断言。",
        "acceptanceTarget": "目标：{{target}}",
        "acceptanceAnyPost": "任一岗位",
        "monitoring": "监控",
        "monitoringUndeclared": "本包未声明监控。",
        "monitoringCriteria": "什么算异常",
        "monitoringEscalate": "什么时候升级",
        "monitoringSeverity": "默认严重度：{{severity}}",
        "monitoringNotify": "通知走 {{channel}}",
        "output": "产出什么",
        "outputUndeclared": "本包未声明产物卡。",
        "outputDiscipline": "投稿方式：{{discipline}}",
        "bindingSystem": "系统",
        "bindingSurface": "碰什么",
        "bindingDirection": "方向",
        "bindingCredential": "凭据",
        "bindingRequired": "必填",
        "bindingOptional": "可选",
        "bindingNote": "说明",
        "expandPersona": "看完整岗位说明",
        "collapsePersona": "收起",
        "toolkitNarrowing": "岗位工具面",
        "memoryValue": {"empty": "—", "process": {"cold_after_days": "不冷却"}},
        "memoryAxis": {"store": "存在哪", "read": "读什么", "write": "谁能写", "process": "怎么老化"},
        "memorySubkey": {
            "store": {"home": "分区"},
            "read": {"scope": "范围", "budget": "上限"},
            "write": {"authority": "权限"},
            "process": {"distill": "蒸馏", "promote_after": "第几次提升", "cold_after_days": "多少天后冷却"},
        },
        "memoryValueLabel": {
            "store": {"home": {"member": "本成员独立分区", "fleet": "全队共享分区", "person": "主人个人根"}},
            "read": {"scope": {"own+shared": "自己的 + 共享的", "shared": "只看共享", "off": "关闭"}},
            "write": {"authority": {"private": "只有自己", "shared": "写给全队"}},
            "process": {"distill": {"on": "开", "off": "关", "inherit": "沿用上一级"}},
        },
        "assertion": {
            "post-materialized": "岗位已落地",
            "first-round-fired": "第一轮已跑",
            "report-landed": "报数已落",
            "escalate-bounded": "升级次数有界",
            "llm-judged": "由模型判定",
        },
        "monitoringSeverityValue": {"low": "低", "normal": "一般", "high": "高"},
        "outputArtifact": {"doc": "文档", "dashboard": "看板", "form": "表单", "record-view": "记录视图"},
    },
    "es": {
        "bindingsTitle": "Sistemas externos",
        "bindingsHint": "Lo que este paquete necesita de tus propios sistemas, antes de instalarlo.",
        "memoryFromPlatform": "valor por defecto de la plataforma",
        "memoryFromRole": "definido por este puesto",
        "memoryCharterAgent": "{{role}}",
        "rosterEdgesList": "traspasos: {{list}}",
        "rosterEdgesEmpty": "sin traspasos entre puestos (cada uno se activa por su ritmo)",
        "acceptance": "Aceptación",
        "acceptanceUndeclared": "Este paquete no declara criterios de aceptación.",
        "acceptanceTarget": "objetivo: {{target}}",
        "acceptanceAnyPost": "cualquier puesto",
        "monitoring": "Monitoreo",
        "monitoringUndeclared": "Este paquete no declara monitoreo.",
        "monitoringCriteria": "Qué cuenta como anomalía",
        "monitoringEscalate": "Escalar cuando",
        "monitoringSeverity": "Gravedad por defecto: {{severity}}",
        "monitoringNotify": "Avisar por {{channel}}",
        "output": "Qué produce el equipo",
        "outputUndeclared": "Este paquete no declara tarjetas de producto.",
        "outputDiscipline": "Cómo enviarlo: {{discipline}}",
        "bindingSystem": "Sistema",
        "bindingSurface": "Qué toca",
        "bindingDirection": "Dirección",
        "bindingCredential": "Credencial",
        "bindingRequired": "Obligatorio",
        "bindingOptional": "Opcional",
        "bindingNote": "Nota",
        "expandPersona": "Leer la descripción completa del puesto",
        "collapsePersona": "Contraer",
        "toolkitNarrowing": "Superficie por puesto",
        "memoryValue": {"empty": "—", "process": {"cold_after_days": "nunca"}},
        "memoryAxis": {"store": "Dónde se guarda", "read": "Qué lee", "write": "Quién puede escribir", "process": "Cómo envejece"},
        "memorySubkey": {
            "store": {"home": "partición"},
            "read": {"scope": "alcance", "budget": "límite"},
            "write": {"authority": "autoridad"},
            "process": {"distill": "destilar", "promote_after": "promover tras", "cold_after_days": "enfriar tras (días)"},
        },
        "memoryValueLabel": {
            "store": {"home": {"member": "partición propia del miembro", "fleet": "partición compartida del equipo", "person": "raíz personal del dueño"}},
            "read": {"scope": {"own+shared": "propias + compartidas", "shared": "solo compartidas", "off": "desactivado"}},
            "write": {"authority": {"private": "solo el propio", "shared": "para todo el equipo"}},
            "process": {"distill": {"on": "activado", "off": "desactivado", "inherit": "heredar del nivel superior"}},
        },
        "assertion": {
            "post-materialized": "puesto creado",
            "first-round-fired": "primera ronda ejecutada",
            "report-landed": "informe registrado",
            "escalate-bounded": "escaladas acotadas",
            "llm-judged": "evaluado por un modelo",
        },
        "monitoringSeverityValue": {"low": "baja", "normal": "normal", "high": "alta"},
        "outputArtifact": {"doc": "documento", "dashboard": "panel", "form": "formulario", "record-view": "vista de registros"},
    },
    "fr": {
        "bindingsTitle": "Systèmes externes",
        "bindingsHint": "Ce dont ce paquet a besoin dans vos propres systèmes, avant d'installer.",
        "memoryFromPlatform": "valeur par défaut de la plateforme",
        "memoryFromRole": "défini par ce poste",
        "memoryCharterAgent": "{{role}}",
        "rosterEdgesList": "passations : {{list}}",
        "rosterEdgesEmpty": "aucune passation entre postes (chacun se déclenche selon son rythme)",
        "acceptance": "Acceptation",
        "acceptanceUndeclared": "Ce paquet ne déclare aucun critère d'acceptation.",
        "acceptanceTarget": "cible : {{target}}",
        "acceptanceAnyPost": "tout poste",
        "monitoring": "Surveillance",
        "monitoringUndeclared": "Ce paquet ne déclare aucune surveillance.",
        "monitoringCriteria": "Ce qui compte comme anomalie",
        "monitoringEscalate": "Escalader quand",
        "monitoringSeverity": "Gravité par défaut : {{severity}}",
        "monitoringNotify": "Notifier via {{channel}}",
        "output": "Ce que l'équipe produit",
        "outputUndeclared": "Ce paquet ne déclare aucune carte de produit.",
        "outputDiscipline": "Comment le soumettre : {{discipline}}",
        "bindingSystem": "Système",
        "bindingSurface": "Ce qu'il touche",
        "bindingDirection": "Sens",
        "bindingCredential": "Identifiant",
        "bindingRequired": "Obligatoire",
        "bindingOptional": "Facultatif",
        "bindingNote": "Note",
        "expandPersona": "Lire la description complète du poste",
        "collapsePersona": "Réduire",
        "toolkitNarrowing": "Surface d'outils par poste",
        "memoryValue": {"empty": "—", "process": {"cold_after_days": "jamais"}},
        "memoryAxis": {"store": "Où c'est stocké", "read": "Ce qu'il lit", "write": "Qui peut écrire", "process": "Comment il vieillit"},
        "memorySubkey": {
            "store": {"home": "partition"},
            "read": {"scope": "portée", "budget": "plafond"},
            "write": {"authority": "autorité"},
            "process": {"distill": "distillation", "promote_after": "promotion après", "cold_after_days": "refroidissement après (jours)"},
        },
        "memoryValueLabel": {
            "store": {"home": {"member": "partition propre au membre", "fleet": "partition partagée de l'équipe", "person": "racine personnelle du propriétaire"}},
            "read": {"scope": {"own+shared": "les siennes + partagées", "shared": "partagées seulement", "off": "désactivé"}},
            "write": {"authority": {"private": "seulement les siennes", "shared": "pour toute l'équipe"}},
            "process": {"distill": {"on": "activée", "off": "désactivée", "inherit": "hériter du niveau supérieur"}},
        },
        "assertion": {
            "post-materialized": "poste créé",
            "first-round-fired": "premier tour exécuté",
            "report-landed": "rapport déposé",
            "escalate-bounded": "escalades bornées",
            "llm-judged": "jugé par un modèle",
        },
        "monitoringSeverityValue": {"low": "faible", "normal": "normale", "high": "élevée"},
        "outputArtifact": {"doc": "document", "dashboard": "tableau de bord", "form": "formulaire", "record-view": "vue d'enregistrements"},
    },
    "ja": {
        "bindingsTitle": "外部システム",
        "bindingsHint": "インストール前に、このパッケージがあなたのシステムの何を必要とするか。",
        "memoryFromPlatform": "プラットフォーム既定値",
        "memoryFromRole": "このポジションが設定",
        "memoryCharterAgent": "{{role}}",
        "rosterEdgesList": "受け渡し：{{list}}",
        "rosterEdgesEmpty": "ポジション間の受け渡しなし（各自のリズムで起動）",
        "acceptance": "受け入れ条件",
        "acceptanceUndeclared": "このパッケージは受け入れ条件を宣言していません。",
        "acceptanceTarget": "対象：{{target}}",
        "acceptanceAnyPost": "すべてのポジション",
        "monitoring": "監視",
        "monitoringUndeclared": "このパッケージは監視を宣言していません。",
        "monitoringCriteria": "何を異常とみなすか",
        "monitoringEscalate": "いつエスカレーションするか",
        "monitoringSeverity": "既定の重大度：{{severity}}",
        "monitoringNotify": "{{channel}} で通知",
        "output": "チームが産出するもの",
        "outputUndeclared": "このパッケージは成果物カードを宣言していません。",
        "outputDiscipline": "投稿の作法：{{discipline}}",
        "bindingSystem": "システム",
        "bindingSurface": "何に触るか",
        "bindingDirection": "方向",
        "bindingCredential": "認証情報",
        "bindingRequired": "必須",
        "bindingOptional": "任意",
        "bindingNote": "説明",
        "expandPersona": "ポジション説明の全文を読む",
        "collapsePersona": "折りたたむ",
        "toolkitNarrowing": "ポジション別ツール面",
        "memoryValue": {"empty": "—", "process": {"cold_after_days": "冷却しない"}},
        "memoryAxis": {"store": "どこに保存するか", "read": "何を読むか", "write": "誰が書けるか", "process": "どう古くなるか"},
        "memorySubkey": {
            "store": {"home": "パーティション"},
            "read": {"scope": "範囲", "budget": "上限"},
            "write": {"authority": "権限"},
            "process": {"distill": "蒸留", "promote_after": "何回で昇格", "cold_after_days": "何日で冷却"},
        },
        "memoryValueLabel": {
            "store": {"home": {"member": "メンバー固有のパーティション", "fleet": "チーム共有パーティション", "person": "所有者の個人ルート"}},
            "read": {"scope": {"own+shared": "自分の + 共有", "shared": "共有のみ", "off": "オフ"}},
            "write": {"authority": {"private": "自分のみ", "shared": "チーム全体へ"}},
            "process": {"distill": {"on": "オン", "off": "オフ", "inherit": "上位から継承"}},
        },
        "assertion": {
            "post-materialized": "ポジション作成済み",
            "first-round-fired": "初回ラウンド実行済み",
            "report-landed": "報告が記録済み",
            "escalate-bounded": "エスカレーション回数が上限内",
            "llm-judged": "モデルによる判定",
        },
        "monitoringSeverityValue": {"low": "低", "normal": "中", "high": "高"},
        "outputArtifact": {"doc": "文書", "dashboard": "ダッシュボード", "form": "フォーム", "record-view": "レコードビュー"},
    },
}

SECTIONS = {
    "en": {"toolkit": "Role tool faces", "acceptance": "Acceptance", "monitoring": "Monitoring", "output": "What the team produces"},
    "zh-CN": {"toolkit": "岗位工具面", "acceptance": "验收", "monitoring": "监控", "output": "产出什么"},
    "es": {"toolkit": "Superficie por puesto", "acceptance": "Aceptación", "monitoring": "Monitoreo", "output": "Qué produce el equipo"},
    "fr": {"toolkit": "Surface d'outils par poste", "acceptance": "Acceptation", "monitoring": "Surveillance", "output": "Ce que l'équipe produit"},
    "ja": {"toolkit": "ポジション別ツール面", "acceptance": "受け入れ条件", "monitoring": "監視", "output": "チームが産出するもの"},
}

BOARD_WORD = {"en": "Dashboard", "zh-CN": "看板", "es": "Panel", "fr": "Tableau de bord", "ja": "ダッシュボード"}

CATALOG_LEAD_OLD = {
    "en": "Six species on one page. Pick a tab to see just that kind — nothing loads the whole inventory at once.",
    "zh-CN": "六个物种，一页看全。选一个页签只看那一类，不会一次加载全部。",
    "es": "Seis especies en una página. Elige una pestaña para ver solo esa clase: nada carga el inventario completo de golpe.",
    "fr": "Six espèces sur une page. Choisissez un onglet pour n’afficher que cette catégorie — rien ne charge tout l’inventaire d’un coup.",
    "ja": "6 種を 1 ページに。タブを選ぶとその種類だけを表示し、全件を一度に読み込むことはありません。",
}
CATALOG_LEAD_NEW = {
    "en": "{{n}} species on one page. Pick a tab to see just that kind — nothing loads the whole inventory at once.",
    "zh-CN": "{{n}} 个物种，一页看全。选一个页签只看那一类，不会一次加载全部。",
    "es": "{{n}} especies en una página. Elige una pestaña para ver solo esa clase — nada carga el inventario completo de una vez.",
    "fr": "{{n}} espèces sur une page. Choisissez un onglet pour ne voir que cette catégorie — rien ne charge tout l'inventaire d'un coup.",
    "ja": "{{n}} 種を 1 ページに。タブを選ぶとその種類だけを表示し、全体を一度に読み込みません。",
}


def js(v):
    return json.dumps(v, ensure_ascii=False)


def render(entries, pad):
    """k:v → 带缩进的行；嵌套 dict 展开；末项无逗号。"""
    out = []
    for k, v in entries.items():
        if isinstance(v, dict):
            inner = render(v, pad + "  ")
            out.append(f'{pad}{js(k)}: {{\n' + ",\n".join(inner) + f"\n{pad}}}")
        else:
            out.append(f"{pad}{js(k)}: {js(v)}")
    return out


for loc in LOCALES:
    path = ROOT / "web" / "src" / "locales" / loc / "common.json"
    text = path.read_text(encoding="utf-8")
    doc = json.loads(text)  # 前置自证
    inserted = replaced = 0
    missing = []

    # ① packs.specSheet 末尾整段插入
    if "memoryAxis" not in doc["packs"]["specSheet"]:
        m = re.search(r'^(\s*)"compactExternalSystems":.*$', text, re.M)
        if not m:
            missing.append("specSheet")
        else:
            pad = m.group(1)
            end = text.index("\n", m.end()) + 1
            line = text[m.start():end - 1]
            if not line.rstrip().endswith(","):
                text = text[:end - 1] + "," + text[end - 1:]
                end += 1
            text = text[:end] + ",\n".join(render(NEW[loc], pad)) + "\n" + text[end:]
            inserted += len(NEW[loc])
            json.loads(text)

    # ② packPage.sections 末尾整段插入
    if doc["packPage"]["sections"].get("toolkit") != SECTIONS[loc]["toolkit"]:
        m = None
        for cand in re.finditer(r'^(\s*)"boundary":\s*"(?:[^"\\]|\\.)*"\s*$', text, re.M):
            ctx = text[max(0, cand.start() - 500):cand.start()]
            if '"deploy"' in ctx and '"facade"' in ctx:
                m = cand
                break
        if not m:
            missing.append("sections")
        else:
            pad = m.group(1)
            end = text.index("\n", m.end()) + 1
            line = text[m.start():end - 1]
            if not line.rstrip().endswith(","):
                text = text[:end - 1] + "," + text[end - 1:]
                end += 1
            text = text[:end] + ",\n".join(render(SECTIONS[loc], pad)) + "\n" + text[end:]
            inserted += len(SECTIONS[loc])
            json.loads(text)

    # ③ 导航 board 与段内 dashboardTitle 同字（按旧值锚定，不碰其他 board）
    old_title = doc["packs"]["specSheet"]["dashboardTitle"]
    if old_title != BOARD_WORD[loc]:
        text = text.replace(f'"dashboardTitle": {js(old_title)}', f'"dashboardTitle": {js(BOARD_WORD[loc])}', 1)
        replaced += 1
        json.loads(text)
    # board 全仓有多处；只改 packPage.sections 的那一枚——它紧跟在
    # "versions"（或新增项）之后、且前面有 "memory"。用带上下文的整段替换。
    m_board = re.search(
        r'("memory":\s*"(?:[^"\\]|\\.)*",\s*\n\s*"versions":\s*"(?:[^"\\]|\\.)*",\s*\n\s*)"board":\s*"(?:[^"\\]|\\.)*"',
        text,
    )
    if m_board and m_board.group(0).split('"board":')[1].strip().strip('"') != BOARD_WORD[loc]:
        start = m_board.start()
        seg = m_board.group(0)
        new_seg = seg[: seg.rindex('"board":')] + f'"board": {js(BOARD_WORD[loc])}'
        text = text[:start] + new_seg + text[m_board.end():]
        replaced += 1
        json.loads(text)

    # ④ catalog.lead 改插值（旧值逐字替换，全仓唯一）
    if doc["catalog"]["lead"] != CATALOG_LEAD_NEW[loc]:
        before = text
        text = text.replace(f'"lead": {js(CATALOG_LEAD_OLD[loc])}', f'"lead": {js(CATALOG_LEAD_NEW[loc])}', 1)
        if text != before:
            replaced += 1
            json.loads(text)

    json.loads(text)
    if DRY:
        print(f"[dry] {loc}: +{inserted} ~{replaced} miss={missing}")
    else:
        path.write_text(text, encoding="utf-8")
        print(f"{loc}: +{inserted} ~{replaced} miss={missing}")
