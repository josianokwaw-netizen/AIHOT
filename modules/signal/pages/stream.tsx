// 信源汇总：所有抓取工具进存储层的内容在一页看。上面是每个工具的入库量和处理进度，
// 下面是最近入库的条目，标出预筛 / 评分走到了哪一步。点标题进 AIHOT 的内容详情。
import { data, Link } from "react-router";
import { AdminPage, Badge, Card, DataTable, FilterChips, Stat, Time } from "../../../apps/web/app/features/admin/ui";
import { adminPageGet, GRAY_HEADERS } from "../../../apps/web/app/lib/admin.server";

type Tool = "rss" | "rsshub" | "json" | "x" | "mediacrawler" | "mp" | "other";
interface Row {
  id: string; tool: Tool; source_id: string; source_name: string; title: string; url: string; author: string | null;
  discovered_at: string; published_at: string | null; state: string; error: string | null;
  score: number | null; relevance: string | null; title_zh: string | null; reason_zh: string | null; category: string | null;
}
interface Loaded {
  tools: Tool[];
  counts: { tool: Tool; state: string; n: number; day: number }[];
  sources: { tool: Tool; total: number; enabled: number; failing: number }[];
  rows: Row[];
  model: { n: number; last: string | null };
}

export async function loader({ request }: { request: Request }) {
  const sp = new URL(request.url).searchParams;
  const qs = new URLSearchParams({ limit: "150" });
  for (const k of ["tool", "state"]) if (sp.get(k)) qs.set(k, sp.get(k)!);
  const res = await adminPageGet<Loaded>(request, `/api/admin/signal/stream?${qs}`);
  return data(res, { headers: GRAY_HEADERS });
}

export const meta = () => [{ title: "信源汇总 · 后台" }];

const TOOL: Record<Tool, string> = { rss: "RSS", rsshub: "RSSHub", json: "JSON 列表", x: "X", mediacrawler: "MediaCrawler", video: "视频转写", mp: "公众号", other: "其他" };
const STATE: Record<string, { label: string; tone: "ok" | "warn" | "bad" | "muted" | "info" | "accent" }> = {
  new: { label: "待处理", tone: "info" },
  skipped: { label: "预筛跳过", tone: "muted" },
  analyzed: { label: "评分通过", tone: "ok" },
  blocked: { label: "评分拦下", tone: "warn" },
  failed: { label: "出错", tone: "bad" },
};

export default function Stream({ loaderData }: { loaderData: Loaded }) {
  const { tools, counts, sources, rows, model } = loaderData;
  const by = (tool: Tool, state?: string) => counts.filter((c) => c.tool === tool && (!state || c.state === state)).reduce((s, c) => s + c.n, 0);
  const day = (tool: Tool) => counts.filter((c) => c.tool === tool).reduce((s, c) => s + c.day, 0);
  const total = counts.reduce((s, c) => s + c.n, 0);
  const waiting = counts.filter((c) => c.state === "new").reduce((s, c) => s + c.n, 0);
  const passed = counts.filter((c) => c.state === "analyzed").reduce((s, c) => s + c.n, 0);

  return (
    <AdminPage title="信源汇总" subtitle="所有抓取工具（RSS、RSSHub、JSON、X、MediaCrawler、公众号）入库后都在这里：先进存储层，再经预筛和评分，评分通过的才上前台和总控。">
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="入库总数" value={total} />
        <Stat label="评分通过（可进总控）" value={passed} tone="ok" />
        <Stat label="待处理" value={waiting} tone={waiting ? "warn" : undefined} hint={model.n ? undefined : "模型调用已暂停，新内容先存着不评分"} />
        <Stat label="24 小时内模型评分" value={model.n} hint={model.last ? `最近一次 ${new Date(model.last).toLocaleString("zh-CN")}` : "还没有"} />
      </div>

      <Card title="各工具入库与处理进度" pad={false}>
        <DataTable dense rows={tools.filter((t) => by(t) || sources.some((s) => s.tool === t))} rowKey={(t) => t} columns={[
          { key: "t", label: "工具", render: (t) => <Link to={`?tool=${t}`} className="font-medium hover:underline">{TOOL[t]}</Link> },
          { key: "s", label: "信源", align: "right", render: (t) => {
            const s = sources.find((x) => x.tool === t);
            return s ? <span>{s.enabled}/{s.total}{s.failing ? <Badge tone="bad">{s.failing} 异常</Badge> : null}</span> : "—";
          } },
          { key: "d", label: "24h 新增", align: "right", render: (t) => day(t) },
          { key: "all", label: "入库", align: "right", render: (t) => by(t) },
          ...Object.entries(STATE).map(([k, v]) => ({ key: k, label: v.label, align: "right" as const, render: (t: Tool) => by(t, k) || <span className="text-ink-4">0</span> })),
        ]} />
      </Card>
      <div className="h-4" />

      <div className="mb-3 flex flex-col gap-2">
        <FilterChips param="tool" options={[{ value: "", label: "全部工具" }, ...tools.map((t) => ({ value: t, label: TOOL[t], count: by(t) })).filter((o) => o.count)]} />
        <FilterChips param="state" options={[{ value: "", label: "全部状态" }, ...Object.entries(STATE).map(([k, v]) => ({ value: k, label: v.label }))]} />
      </div>
      <Card title={`最近入库（${rows.length} 条）`} pad={false}>
        <DataTable rows={rows} rowKey={(r) => r.id} empty="这个筛选下还没有内容。" columns={[
          { key: "t", label: "入库", render: (r) => <Time at={r.discovered_at} /> },
          { key: "tool", label: "工具", render: (r) => <Badge tone="info">{TOOL[r.tool]}</Badge> },
          { key: "c", label: "内容", render: (r) => (
            <div className="max-w-[640px]">
              <Link to={`/admin/content/${encodeURIComponent(r.id)}`} className="font-medium text-ink hover:underline">{(r.title_zh || r.title).slice(0, 110)}</Link>
              <div className="text-ui-caption text-ink-3">
                {r.source_name}{r.author ? ` · ${r.author}` : ""} · <a href={r.url} target="_blank" rel="noreferrer" className="hover:underline">原文</a>
              </div>
              {r.reason_zh && <div className="text-ui-caption text-ink-3">{r.reason_zh.slice(0, 140)}</div>}
              {r.error && <div className="text-ui-caption text-hot">{r.error.slice(0, 120)}</div>}
            </div>
          ) },
          { key: "s", label: "状态", render: (r) => <Badge tone={STATE[r.state]?.tone ?? "muted"}>{STATE[r.state]?.label ?? r.state}</Badge> },
          { key: "sc", label: "分", align: "right", render: (r) => (r.score === null ? <span className="text-ink-4">—</span> : <span className="num font-medium">{Math.round(r.score)}</span>) },
        ]} />
      </Card>
    </AdminPage>
  );
}
