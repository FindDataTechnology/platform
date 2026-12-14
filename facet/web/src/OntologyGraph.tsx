import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Maximize2, X, ZoomIn, ZoomOut } from "lucide-react";
import { useTranslation } from "react-i18next";

type Dict = Record<string, unknown>;
type GNode = { key: string; kind: string | null; tier?: string | null; body: string | null; attrs: Dict | null; external?: boolean; scope?: string | null };
type GEdge = { from: string; to: string; kind: string; count: number };
type Graph = { available: boolean; nodes?: GNode[]; edges?: GEdge[]; truncated?: boolean; reason?: string };

const W = 720;
const H = 440;
const PALETTE = ["text-primary", "text-success", "text-warning", "text-destructive", "text-muted-foreground", "text-primary-deep"];

function hashKey(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 确定性力导向布局（简化 FR），同步迭代；同一数据每次结果一致。 */
function layout(nodes: GNode[], edges: GEdge[]): { x: number; y: number }[] {
  const n = nodes.length;
  if (n === 0) return [];
  const idx = new Map(nodes.map((d, i) => [d.key, i]));
  const pos = nodes.map((d) => {
    const h = hashKey(d.key);
    const a = ((h % 360) * Math.PI) / 180;
    const r = (W / 3) * (0.3 + ((h >>> 9) % 100) / 100);
    return { x: W / 2 + Math.cos(a) * r, y: H / 2 + Math.sin(a) * r };
  });
  const k = Math.sqrt((W * H) / n);
  for (let it = 0; it < 220; it++) {
    const disp = pos.map(() => ({ x: 0, y: 0 }));
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = pos[i].x - pos[j].x;
        let dy = pos[i].y - pos[j].y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) {
          dx = (hashKey(nodes[i].key + nodes[j].key) % 7) - 3 || 1;
          dy = 1;
          d2 = dx * dx + dy * dy;
        }
        const d = Math.sqrt(d2);
        const f = (k * k) / d;
        disp[i].x += (dx / d) * f;
        disp[i].y += (dy / d) * f;
        disp[j].x -= (dx / d) * f;
        disp[j].y -= (dy / d) * f;
      }
    }
    for (const e of edges) {
      const i = idx.get(e.from);
      const j = idx.get(e.to);
      if (i == null || j == null || i === j) continue;
      const dx = pos[i].x - pos[j].x;
      const dy = pos[i].y - pos[j].y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const f = (d * d) / k;
      disp[i].x -= (dx / d) * f;
      disp[i].y -= (dy / d) * f;
      disp[j].x += (dx / d) * f;
      disp[j].y += (dy / d) * f;
    }
    for (let i = 0; i < n; i++) {
      // 轻微向心 + 阻尼 + 边界
      disp[i].x += (W / 2 - pos[i].x) * 0.02;
      disp[i].y += (H / 2 - pos[i].y) * 0.02;
      const len = Math.sqrt(disp[i].x * disp[i].x + disp[i].y * disp[i].y) || 1;
      const cap = Math.min(len, 12);
      pos[i].x = Math.max(24, Math.min(W - 24, pos[i].x + (disp[i].x / len) * cap));
      pos[i].y = Math.max(24, Math.min(H - 24, pos[i].y + (disp[i].y / len) * cap));
    }
  }
  // 归一化铺满画布（避免塌缩到一角/留白）
  let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
  for (const p of pos) {
    if (p.x < minx) minx = p.x;
    if (p.x > maxx) maxx = p.x;
    if (p.y < miny) miny = p.y;
    if (p.y > maxy) maxy = p.y;
  }
  const spanX = Math.max(1, maxx - minx);
  const spanY = Math.max(1, maxy - miny);
  const scale = Math.min((W - 120) / spanX, (H - 100) / spanY);
  const cx = (minx + maxx) / 2;
  const cy = (miny + maxy) / 2;
  for (const p of pos) {
    p.x = (p.x - cx) * scale + W / 2;
    p.y = (p.y - cy) * scale + H / 2;
  }
  return pos;
}

export function OntologyGraph({ domain, highlight }: { domain: string; highlight?: string }) {
  const { t } = useTranslation();
  const [graph, setGraph] = useState<Graph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [override, setOverride] = useState<Record<string, { x: number; y: number }>>({});
  const [view, setView] = useState({ x: 0, y: 0, w: W, h: H });
  const [nodeFocus, setNodeFocus] = useState<string | null>(null);
  const [edgeFocus, setEdgeFocus] = useState<string | null>(null);
  const [hoverEdge, setHoverEdge] = useState<string | null>(null);
  const [colorMode, setColorMode] = useState<"kind" | "tier">("kind");
  const bgDragRef = useRef<{ sx: number; sy: number; vx: number; vy: number; vw: number; vh: number } | null>(null);
  function focusNode(key: string) {
    const i = nodes.findIndex((n) => n.key === key);
    if (i < 0) return;
    const p = posOf(i);
    const w = W / 2.5;
    const h = w * (H / W);
    setView({ x: p.x - w / 2, y: p.y - h / 2, w, h });
    setSelected(key);
  }
  function zoomBy(f: number) {
    setView((v) => {
      const nw = Math.max(W / 4, Math.min(W * 2.5, v.w * f));
      const nh = nw * (H / W);
      const cx = v.x + v.w / 2;
      const cy = v.y + v.h / 2;
      return { x: cx - nw / 2, y: cy - nh / 2, w: nw, h: nh };
    });
  }
  const dragRef = useRef<{ key: string } | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    let alive = true;
    setGraph(null);
    setError(null);
    fetch(`/api/bench-asset-graph?domain=${encodeURIComponent(domain)}`, { headers: { accept: "application/json" }, credentials: "include" })
      .then(async (r) => {
        if (r.status === 401) return { available: false, reason: "login_required" } as Graph;
        return (await r.json()) as Graph;
      })
      .then((g) => {
        if (alive && g && g.available) setGraph(g);
        else if (alive) setError((g && g.reason) || "unavailable");
      })
      .catch(() => alive && setError("upstream_unreachable"));
    return () => {
      alive = false;
    };
  }, [domain]);

  const nodes = graph?.nodes ?? [];
  const edges = graph?.edges ?? [];
  const base = useMemo(() => layout(nodes, edges), [nodes, edges]);
  const posOf = (i: number) => override[nodes[i]?.key] ?? base[i] ?? { x: W / 2, y: H / 2 };

  const colorKeyOf = useCallback((n: GNode) => (colorMode === "tier" ? n.tier ?? "—" : n.kind ?? "—"), [colorMode]);
  const kindColor = useMemo(() => {
    const keys = [...new Set(nodes.map((n) => (colorMode === "tier" ? n.tier ?? "—" : n.kind ?? "—")))].sort();
    const map = new Map<string, string>();
    keys.forEach((k, i) => {
      map.set(k, PALETTE[i % PALETTE.length]);
    });
    return map;
  }, [nodes, colorMode]);

  const degrees = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of edges) {
      m.set(e.from, (m.get(e.from) || 0) + 1);
      m.set(e.to, (m.get(e.to) || 0) + 1);
    }
    return m;
  }, [edges]);

  const edgeKinds = useMemo(() => [...new Set(edges.map((e) => e.kind))].sort(), [edges]);
  const kindByKey = useMemo(() => new Map(nodes.map((n) => [n.key, n.kind ?? "—"])), [nodes]);
  const active = hover ?? selected;
  const hl = (highlight ?? "").trim().toLowerCase();
  const matchSet = useMemo(() => {
    if (!hl) return null;
    const set = new Set<string>();
    for (const n of nodes) {
      const hay = `${n.key} ${n.body ?? ""} ${JSON.stringify(n.attrs ?? {})}`.toLowerCase();
      if (hay.includes(hl)) set.add(n.key);
    }
    return set;
  }, [hl, nodes]);
  const neighbors = useMemo(() => {
    if (!active) return null;
    const s = new Set<string>([active]);
    for (const e of edges) {
      if (e.from === active) s.add(e.to);
      if (e.to === active) s.add(e.from);
    }
    return s;
  }, [active, edges]);

  const selectedNode = nodes.find((n) => n.key === selected) ?? null;
  const selectedEdges = selected ? edges.filter((e) => e.from === selected || e.to === selected) : [];

  function onPointerMove(e: React.PointerEvent<SVGSVGElement>) {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const nd = dragRef.current;
    if (nd) {
      const x = view.x + ((e.clientX - rect.left) / rect.width) * view.w;
      const y = view.y + ((e.clientY - rect.top) / rect.height) * view.h;
      setOverride((o) => ({ ...o, [nd.key]: { x, y } }));
      return;
    }
    const bd = bgDragRef.current;
    if (bd) {
      const dx = ((e.clientX - bd.sx) / rect.width) * bd.vw;
      const dy = ((e.clientY - bd.sy) / rect.height) * bd.vh;
      setView((v) => ({ ...v, x: bd.vx - dx, y: bd.vy - dy }));
    }
  }
  function onWheel(e: React.WheelEvent<SVGSVGElement>) {
    e.preventDefault();
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const sx = (e.clientX - rect.left) / rect.width;
    const sy = (e.clientY - rect.top) / rect.height;
    const factor = e.deltaY < 0 ? 0.85 : 1.18;
    setView((v) => {
      const nw = Math.max(W / 4, Math.min(W * 2.5, v.w * factor));
      const nh = nw * (H / W);
      const cx = v.x + sx * v.w;
      const cy = v.y + sy * v.h;
      return { x: cx - sx * nw, y: cy - sy * nh, w: nw, h: nh };
    });
  }

  if (error) return <p className="text-sm text-muted-foreground">{t(`catalog.benchDetail.reason.${error}`, { defaultValue: t("catalog.benchDetail.reason.unavailable") })}</p>;
  if (!graph) return <p className="text-sm text-muted-foreground">{t("catalog.loading")}</p>;
  if (nodes.length === 0) return <p className="text-sm text-muted-foreground">{t("catalog.benchDetail.graphEmpty")}</p>;
  if (matchSet && matchSet.size === 0) return <p className="text-sm text-muted-foreground">{t("catalog.benchDetail.graphNoMatch")}</p>;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <span>{t("catalog.benchDetail.legend")}</span>
        <span className="flex rounded-md border border-border text-xs">
          <button type="button" onClick={() => setColorMode("kind")} className={colorMode === "kind" ? "bg-muted px-1.5 py-0.5 text-foreground" : "px-1.5 py-0.5"}>{t("catalog.benchDetail.colorByKind")}</button>
          <button type="button" onClick={() => setColorMode("tier")} className={colorMode === "tier" ? "bg-muted px-1.5 py-0.5 text-foreground" : "px-1.5 py-0.5"}>{t("catalog.benchDetail.colorByTier")}</button>
        </span>
        {[...kindColor.entries()].map(([k, cls]) => (
          <button
            key={k}
            type="button"
            onClick={() => setNodeFocus((v) => (v === k ? null : k))}
            className={`inline-flex items-center gap-1 rounded px-1 ${nodeFocus === k ? "bg-muted text-foreground" : "hover:text-foreground"}`}
          >
            <span className={`h-2.5 w-2.5 rounded-full ${cls}`} style={{ backgroundColor: "currentColor" }} />
            <span className="font-mono">{k}</span>
          </button>
        ))}
        <span className="ml-2 text-border">|</span>
        {edgeKinds.map((k) => (
          <button
            key={"e-" + k}
            type="button"
            onClick={() => setEdgeFocus((v) => (v === k ? null : k))}
            className={`inline-flex items-center gap-1 rounded px-1 ${edgeFocus === k ? "bg-muted text-foreground" : "hover:text-foreground"}`}
          >
            <span className="h-px w-3 bg-muted-foreground" />
            <span className="font-mono">{k}</span>
          </button>
        ))}
        <span className="ml-auto">
          {nodes.length} {t("catalog.benchDetail.nodesUnit")} · {edges.length} {t("catalog.benchDetail.edgesUnit")}
          {graph.truncated ? ` · ${t("catalog.benchDetail.truncatedShort")}` : ""}
        </span>
      </div>
      <div className="flex items-center justify-end gap-1">
        <button type="button" onClick={() => zoomBy(0.8)} aria-label={t("catalog.benchDetail.zoomOut")} className="rounded border border-border p-1 text-muted-foreground hover:bg-muted"><ZoomOut size={14} /></button>
        <button type="button" onClick={() => zoomBy(1.25)} aria-label={t("catalog.benchDetail.zoomIn")} className="rounded border border-border p-1 text-muted-foreground hover:bg-muted"><ZoomIn size={14} /></button>
        <button type="button" onClick={() => setView({ x: 0, y: 0, w: W, h: H })} aria-label={t("catalog.benchDetail.fit")} className="rounded border border-border p-1 text-muted-foreground hover:bg-muted"><Maximize2 size={14} /></button>
      </div>
      <svg
        ref={svgRef}
        viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
        className="w-full touch-none rounded-md border border-border bg-card"
        onPointerMove={onPointerMove}
        onPointerUp={() => { dragRef.current = null; bgDragRef.current = null; }}
        onPointerLeave={() => { dragRef.current = null; bgDragRef.current = null; }}
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) {
            bgDragRef.current = { sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, vw: view.w, vh: view.h };
          }
        }}
        onWheel={onWheel}
      >
        {edges.map((e) => {
          const fi = nodes.findIndex((n) => n.key === e.from);
          const ti = nodes.findIndex((n) => n.key === e.to);
          if (fi < 0 || ti < 0) return null;
          const a = posOf(fi);
          const b = posOf(ti);
          const hot = neighbors ? neighbors.has(e.from) && neighbors.has(e.to) : false;
          const incidentNode = nodeFocus ? kindByKey.get(e.from) === nodeFocus || kindByKey.get(e.to) === nodeFocus : false;
          const matchesEdge = edgeFocus ? e.kind === edgeFocus : false;
          const eFiltered = (nodeFocus || edgeFocus) ? !(matchesEdge || incidentNode) : false;
          const eMatchDim = matchSet ? !(matchSet.has(e.from) || matchSet.has(e.to)) : false;
          const ekey = `${e.from}|${e.to}|${e.kind}`;
          const showLabel = hoverEdge === ekey;
          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2;
          return (
            <g key={ekey} onPointerEnter={() => setHoverEdge(ekey)} onPointerLeave={() => setHoverEdge((v) => (v === ekey ? null : v))}>
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="transparent" strokeWidth={12} />
              <line
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                className={hot || showLabel ? "text-primary" : "text-muted-foreground/40"}
                stroke="currentColor"
                strokeWidth={hot || showLabel ? 1.8 : 1}
                strokeOpacity={eFiltered || eMatchDim ? 0.1 : neighbors && !hot ? 0.25 : 0.8}
                pointerEvents="none"
              >
                <title>{`${e.from} —${e.kind}→ ${e.to}`}</title>
              </line>
              {showLabel && (
                <text x={mx} y={my - 4} textAnchor="middle" className="fill-current text-[10px] text-foreground" style={{ paintOrder: "stroke", stroke: "var(--color-card)", strokeWidth: 3 }} pointerEvents="none">
                  {e.kind}
                </text>
              )}
            </g>
          );
        })}
        {nodes.map((n, i) => {
          const p = posOf(i);
          const deg = degrees.get(n.key) || 1;
          const r = Math.min(14, 4 + Math.sqrt(deg) * 3);
          const nk = n.kind ?? "—";
          const matchesNode = nodeFocus ? nk === nodeFocus : false;
          const incidentEdge = edgeFocus ? edges.some((e) => e.kind === edgeFocus && (e.from === n.key || e.to === n.key)) : false;
          const filteredOut = (nodeFocus || edgeFocus) ? !(matchesNode || incidentEdge) : false;
          const matchDim = matchSet ? !matchSet.has(n.key) : false;
          const dim = (neighbors && !neighbors.has(n.key)) || filteredOut || matchDim;
          const label = n.external
            ? `${n.scope}:${(n.body ?? "").slice(0, 12)}${(n.body ?? "").length > 12 ? "…" : ""}`
            : n.key.length > 14 ? `${n.key.slice(0, 13)}…` : n.key;
          const ly = p.y + (i % 2 === 0 ? r + 10 : -r - 4);
          return (
            <g
              key={n.key}
              tabIndex={0}
              role="button"
              aria-label={n.key}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSelected(n.key); } }}
              onPointerDown={(e) => { dragRef.current = { key: n.key }; e.stopPropagation(); }}
              onPointerUp={(e) => e.stopPropagation()}
            >
              <title>{n.external ? `${n.key} (${n.scope})` : n.key}</title>
              <circle
                cx={p.x}
                cy={p.y}
                r={r}
                className={kindColor.get(colorKeyOf(n)) ?? "text-muted-foreground"}
                fill="currentColor"
                fillOpacity={n.external ? (dim ? 0.15 : 0.35) : dim ? 0.25 : selected === n.key ? 1 : 0.85}
                stroke={selected === n.key ? "currentColor" : n.external ? "currentColor" : "none"}
                strokeWidth={2}
                strokeDasharray={n.external ? "3 3" : undefined}
                strokeOpacity={n.external ? 0.7 : 1}
                onPointerEnter={() => setHover(n.key)}
                onPointerLeave={() => setHover(null)}
                onClick={() => setSelected(n.key)}
                style={{ cursor: "pointer" }}
              />
              <text x={p.x} y={ly} textAnchor="middle" className="fill-current text-[8px] text-muted-foreground" style={{ opacity: dim ? 0.3 : 0.9 }}>
                {label}
              </text>
            </g>
          );
        })}
      </svg>
      {selectedNode && (
        <EntityPanel node={selectedNode} edges={selectedEdges} domain={domain} onClose={() => setSelected(null)} onSelect={(k) => setSelected(k)} onFocus={focusNode} />
      )}
    </div>
  );
}

function EntityPanel({ node, edges, domain, onClose, onSelect, onFocus }: { node: GNode; edges: GEdge[]; domain: string; onClose: () => void; onSelect: (key: string) => void; onFocus: (key: string) => void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const attrs = node.attrs ? Object.entries(node.attrs) : [];
  return (
    <div className="rounded-md border border-border p-3 text-sm" data-testid="catalog-bench-entity-panel">
      <div className="flex items-start justify-between gap-2">
        <p className="font-mono text-xs break-all">{node.key}</p>
        <div className="flex items-center gap-3">
          {node.kind && <span className="rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">{node.kind}</span>}
          <button type="button" onClick={() => onFocus(node.key)} className="text-xs text-primary hover:underline">{t("catalog.benchDetail.focusInGraph")}</button>
          <a href={`https://lawbench.finddatatech.cloud/d/${encodeURIComponent(domain)}/ontology`} target="_blank" rel="noreferrer" className="text-xs text-muted-foreground hover:text-foreground hover:underline">
            {t("catalog.benchDetail.openLawbench")} ↗
          </a>
          <button
            type="button"
            onClick={() => {
              const clip = navigator.clipboard;
              if (clip && typeof clip.writeText === "function") clip.writeText(JSON.stringify(node, null, 2)).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {});
            }}
            className="text-xs text-primary hover:underline"
          >
            {copied ? t("catalog.benchDetail.copied") : t("catalog.benchDetail.copyEntity")}
          </button>
          <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground" aria-label="close"><X size={14} /></button>
        </div>
      </div>
      {node.body && <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground break-words">{node.body}</p>}
      {attrs.length > 0 && (
        <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
          {attrs.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="font-mono">{k}</dt>
              <dd className="break-words">{typeof v === "object" && v !== null ? JSON.stringify(v) : String(v)}</dd>
            </div>
          ))}
        </dl>
      )}
      {edges.length > 0 && (
        <div className="mt-2">
          <p className="text-xs text-muted-foreground">{t("catalog.benchDetail.neighbors")}</p>
          <ul className="mt-1 space-y-0.5 text-xs">
            {edges.map((e) => {
              const nb = e.from === node.key ? e.to : e.from;
              return (
                <li key={`${e.from}|${e.to}|${e.kind}`} className="break-words">
                  <button type="button" onClick={() => onSelect(nb)} className="font-mono text-primary hover:underline">{nb}</button>
                  <span className="mx-1 text-muted-foreground">—{e.kind}—</span>
                  <span className="font-mono text-muted-foreground">{e.from === node.key ? t("catalog.benchDetail.outgoing") : t("catalog.benchDetail.incoming")}</span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
