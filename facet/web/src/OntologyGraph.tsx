import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";

type Dict = Record<string, unknown>;
type GNode = { key: string; kind: string | null; body: string | null; attrs: Dict | null };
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

export function OntologyGraph({ domain }: { domain: string }) {
  const { t } = useTranslation();
  const [graph, setGraph] = useState<Graph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [override, setOverride] = useState<Record<string, { x: number; y: number }>>({});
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

  const kindColor = useMemo(() => {
    const kinds = [...new Set(nodes.map((n) => n.kind ?? "—"))].sort();
    const map = new Map<string, string>();
    kinds.forEach((k, i) => {
      map.set(k, PALETTE[i % PALETTE.length]);
    });
    return map;
  }, [nodes]);

  const degrees = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of edges) {
      m.set(e.from, (m.get(e.from) || 0) + 1);
      m.set(e.to, (m.get(e.to) || 0) + 1);
    }
    return m;
  }, [edges]);

  const edgeKinds = useMemo(() => [...new Set(edges.map((e) => e.kind))].sort(), [edges]);
  const active = hover ?? selected;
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
    const d = dragRef.current;
    if (!d || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * W;
    const y = ((e.clientY - rect.top) / rect.height) * H;
    setOverride((o) => ({ ...o, [d.key]: { x, y } }));
  }

  if (error) return <p className="text-sm text-muted-foreground">{t(`catalog.benchDetail.reason.${error}`, { defaultValue: t("catalog.benchDetail.reason.unavailable") })}</p>;
  if (!graph) return <p className="text-sm text-muted-foreground">{t("catalog.loading")}</p>;
  if (nodes.length === 0) return <p className="text-sm text-muted-foreground">{t("catalog.benchDetail.graphEmpty")}</p>;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <span>{t("catalog.benchDetail.legend")}</span>
        {[...kindColor.entries()].map(([k, cls]) => (
          <span key={k} className="inline-flex items-center gap-1">
            <span className={`h-2.5 w-2.5 rounded-full ${cls}`} style={{ backgroundColor: "currentColor" }} />
            <span className="font-mono">{k}</span>
          </span>
        ))}
        <span className="ml-2 text-border">|</span>
        {edgeKinds.map((k) => (
          <span key={"e-" + k} className="inline-flex items-center gap-1">
            <span className="h-px w-3 bg-muted-foreground" />
            <span className="font-mono">{k}</span>
          </span>
        ))}
        <span className="ml-auto">
          {nodes.length} {t("catalog.benchDetail.nodesUnit")} · {edges.length} {t("catalog.benchDetail.edgesUnit")}
          {graph.truncated ? ` · ${t("catalog.benchDetail.truncatedShort")}` : ""}
        </span>
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="w-full rounded-md border border-border bg-card"
        onPointerMove={onPointerMove}
        onPointerUp={() => (dragRef.current = null)}
        onPointerLeave={() => (dragRef.current = null)}
      >
        {edges.map((e, i) => {
          const fi = nodes.findIndex((n) => n.key === e.from);
          const ti = nodes.findIndex((n) => n.key === e.to);
          if (fi < 0 || ti < 0) return null;
          const a = posOf(fi);
          const b = posOf(ti);
          const hot = neighbors ? neighbors.has(e.from) && neighbors.has(e.to) : false;
          return (
            <line
              key={`${e.from}|${e.to}|${e.kind}`}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              className={hot ? "text-primary" : "text-muted-foreground/40"}
              stroke="currentColor"
              strokeWidth={hot ? 1.8 : 1}
              strokeOpacity={neighbors && !hot ? 0.25 : 0.8}
            >
              <title>{`${e.from} —${e.kind}→ ${e.to}`}</title>
            </line>
          );
        })}
        {nodes.map((n, i) => {
          const p = posOf(i);
          const deg = degrees.get(n.key) || 1;
          const r = Math.min(14, 4 + Math.sqrt(deg) * 3);
          const dim = neighbors && !neighbors.has(n.key);
          const label = n.key.length > 14 ? `${n.key.slice(0, 13)}…` : n.key;
          const ly = p.y + (i % 2 === 0 ? r + 10 : -r - 4);
          return (
            <g key={n.key} onPointerDown={(e) => { dragRef.current = { key: n.key }; e.stopPropagation(); }} onPointerUp={(e) => e.stopPropagation()}>
              <circle
                cx={p.x}
                cy={p.y}
                r={r}
                className={kindColor.get(n.kind ?? "—") ?? "text-muted-foreground"}
                fill="currentColor"
                fillOpacity={dim ? 0.25 : selected === n.key ? 1 : 0.85}
                stroke={selected === n.key ? "currentColor" : "none"}
                strokeWidth={2}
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
        <EntityPanel node={selectedNode} edges={selectedEdges} onClose={() => setSelected(null)} />
      )}
    </div>
  );
}

function EntityPanel({ node, edges, onClose }: { node: GNode; edges: GEdge[]; onClose: () => void }) {
  const { t } = useTranslation();
  const attrs = node.attrs ? Object.entries(node.attrs).slice(0, 10) : [];
  return (
    <div className="rounded-md border border-border p-3 text-sm" data-testid="catalog-bench-entity-panel">
      <div className="flex items-start justify-between gap-2">
        <p className="font-mono text-xs break-all">{node.key}</p>
        <div className="flex items-center gap-3">
          {node.kind && <span className="rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">{node.kind}</span>}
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
            {edges.map((e, i) => (
              <li key={`${e.from}|${e.to}|${e.kind}`} className="break-words">
                <span className="font-mono">{e.from === node.key ? e.to : e.from}</span>
                <span className="mx-1 text-muted-foreground">—{e.kind}—</span>
                <span className="font-mono text-muted-foreground">{e.from === node.key ? t("catalog.benchDetail.outgoing") : t("catalog.benchDetail.incoming")}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
