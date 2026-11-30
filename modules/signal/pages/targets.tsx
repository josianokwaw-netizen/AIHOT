// 抓取名单：小红书、抖音、B 站、微博、知乎的关键词和博主，X 账号和列表，YouTube 频道。
// 存在 signal_crawl_targets；X、B 站、YouTube 账号可以一键建成 AIHOT 信源（RSSHub 或官方 RSS）。
import { useEffect, useMemo, useState } from "react";
import { data, useRevalidator } from "react-router";
import { AdminPage, Badge, Button, Card, Empty, Field, Input, Select, Textarea } from "../../../apps/web/app/features/admin/ui";
import { adminPageGet, GRAY_HEADERS } from "../../../apps/web/app/lib/admin.server";

interface Target {
  id: string;
  platform: string;
  kind: string;
  value: string;
  label: string | null;
  note: string | null;
  tags: string[];
  enabled: boolean;
  source_id: string | null;
  created_at: string;
}
interface Loaded { rows: Target[]; counts: Record<string, number> }

export async function loader({ request }: { request: Request }) {
  return data(await adminPageGet<Loaded>(request, "/api/admin/signal/targets"), { headers: GRAY_HEADERS });
}

export const meta = () => [{ title: "抓取名单 · 后台" }];

const PLATFORM: Record<string, string> = { xhs: "小红书", douyin: "抖音", bilibili: "B 站", weibo: "微博", zhihu: "知乎", x: "X", youtube: "YouTube", other: "其他" };
const KIND: Record<string, string> = { keyword: "关键词", creator: "博主 / 账号", post: "指定帖子", list: "列表" };
/** 每个平台填什么：显示在输入框下面。 */
const HINT: Record<string, Partial<Record<string, string>>> = {
  xhs: { keyword: "比如：AI代充", creator: "博主主页链接或用户 ID", post: "帖子链接" },
  douyin: { keyword: "比如：AI代充", creator: "主页链接或 sec_uid", post: "视频链接" },
  bilibili: { keyword: "搜索关键词", creator: "UP 主 UID（数字），可以一键建成信源", post: "视频链接或 BV 号" },
  weibo: { keyword: "搜索关键词", creator: "用户主页链接或 UID", post: "微博链接" },
  zhihu: { keyword: "搜索关键词", creator: "用户主页链接", post: "问题或回答链接" },
  x: { creator: "账号名，不带 @，比如 nvidia；可以一键建成信源", list: "列表 ID（列表网址最后那串数字）", keyword: "关键词或股票代码，比如 $NVDA" },
  youtube: { creator: "频道 ID（UC 开头），可以一键建成信源" },
  other: { keyword: "任意", creator: "任意", post: "任意", list: "任意" },
};

/** RSSHub or official RSS for the entries that can become an AIHOT source; null when there is none. */
function feedFor(t: Pick<Target, "platform" | "kind" | "value">): string | null {
  const v = encodeURIComponent(t.value.trim().replace(/^@/, ""));
  if (t.platform === "x" && t.kind === "creator") return `http://rsshub:1200/twitter/user/${v}`;
  if (t.platform === "x" && t.kind === "list") return `http://rsshub:1200/twitter/list/${v}`;
  if (t.platform === "bilibili" && t.kind === "creator" && /^\d+$/.test(t.value.trim())) return `http://rsshub:1200/bilibili/user/dynamic/${v}`;
  if (t.platform === "youtube" && t.kind === "creator") return `https://www.youtube.com/feeds/videos.xml?channel_id=${v}`;
  return null;
}
const sourceIdFor = (t: Target) => `${t.platform}-${t.kind}-${t.value}`.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).padEnd(3, "0");

/** 模块后台没有引擎后台的 CSRF 上下文，自己取一次。 */
function useApi() {
  const [csrf, setCsrf] = useState("");
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const revalidator = useRevalidator();
  useEffect(() => {
    fetch("/api/admin/me", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)).then((me) => me && setCsrf(me.csrf)).catch(() => {});
  }, []);
  async function call<T = unknown>(method: string, path: string, body?: unknown, ok?: string): Promise<T | null> {
    setBusy(true);
    try {
      const res = await fetch(path, {
        method, credentials: "same-origin",
        headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), "x-csrf-token": csrf, "idempotency-key": `${Date.now()}-${Math.random().toString(36).slice(2)}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      const json = text ? JSON.parse(text) : null;
      if (!res.ok) throw new Error(json?.detail ?? `请求失败（${res.status}）`);
      if (ok) setMsg({ tone: "ok", text: ok });
      revalidator.revalidate();
      return (json ?? {}) as T;
    } catch (e) {
      setMsg({ tone: "bad", text: (e as Error).message });
      return null;
    } finally {
      setBusy(false);
    }
  }
  return { call, msg, setMsg, busy, ready: !!csrf };
}

export default function Targets({ loaderData }: { loaderData: Loaded }) {
  const { call, msg, setMsg, busy, ready } = useApi();
  const [platform, setPlatform] = useState("xhs");
  const [kind, setKind] = useState("keyword");
  const [lines, setLines] = useState("");
  const [note, setNote] = useState("");
  const [filter, setFilter] = useState("all");
  const kinds = Object.keys(HINT[platform] ?? {});
  const rows = useMemo(() => loaderData.rows.filter((r) => filter === "all" || r.platform === filter), [loaderData.rows, filter]);

  async function add() {
    const values = [...new Set(lines.split(/\r?\n/).map((s) => s.trim()).filter(Boolean))];
    if (!values.length) return setMsg({ tone: "bad", text: "先填至少一行" });
    const r = await call<{ added: number; skipped: number }>("POST", "/api/admin/signal/targets", { items: values.map((value) => ({ platform, kind, value, note: note.trim() || null })) });
    if (r) {
      setMsg({ tone: "ok", text: `加了 ${r.added} 条${r.skipped ? `，${r.skipped} 条已经在名单里，跳过` : ""}` });
      setLines("");
    }
  }

  async function makeSource(t: Target) {
    const feedUrl = feedFor(t);
    if (!feedUrl) return;
    setMsg({ tone: "ok", text: `正在试抓 ${t.value}…` });
    const preview = await call<{ count: number }>("POST", "/api/admin/sources/preview", { kind: "rss", config: { feedUrl } });
    if (!preview) return;
    if (!preview.count) return setMsg({ tone: "bad", text: `${t.value}：试抓到 0 条，先不建。X 可能要在 RSSHub 里填 Cookie。` });
    const id = sourceIdFor(t);
    const name = `${PLATFORM[t.platform]}：${t.label || t.value}（抓取名单）`;
    const created = await call<{ created: boolean; duplicate?: { id: string } }>("POST", "/api/admin/sources", { id, name, kind: "rss", config: { feedUrl }, interval_minutes: t.platform === "x" ? 15 : 60, tags: ["抓取名单", PLATFORM[t.platform]!] });
    if (!created) return;
    const sid = created.created ? id : created.duplicate?.id ?? id;
    await call("PATCH", `/api/admin/signal/targets/${t.id}`, { source_id: sid }, created.created ? `已建成信源，试抓 ${preview.count} 条` : "这个地址已经是信源了，已关联");
  }

  return (
    <AdminPage title="抓取名单" subtitle="小红书、抖音、B 站、微博、知乎的关键词和博主，X 账号和列表，YouTube 频道。在这里填，抓取工具从这里读。">
      {msg && (
        <div className={`mb-3 rounded-control px-3 py-2 text-ui-body-sm ring-1 ${msg.tone === "ok" ? "bg-surface text-ink ring-line" : "bg-hot/10 text-hot ring-hot/30"}`} role="status">
          {msg.text}
        </div>
      )}
      <Card title="添加">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="平台">
            <Select value={platform} onChange={(e) => { setPlatform(e.target.value); setKind(Object.keys(HINT[e.target.value] ?? {})[0] ?? "keyword"); }}>
              {Object.entries(PLATFORM).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </Field>
          <Field label="类型">
            <Select value={kind} onChange={(e) => setKind(e.target.value)}>
              {kinds.map((k) => <option key={k} value={k}>{KIND[k]}</option>)}
            </Select>
          </Field>
        </div>
        <div className="mt-3">
          <Field label="内容（一行一个，可以一次贴很多行）" hint={HINT[platform]?.[kind]}>
            <Textarea rows={5} value={lines} onChange={(e) => setLines(e.target.value)} placeholder={HINT[platform]?.[kind]} />
          </Field>
        </div>
        <div className="mt-3">
          <Field label="备注（可不填，给这一批都加上）">
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="比如：对标博主、竞品、关注美光" />
          </Field>
        </div>
        <div className="mt-3 flex items-center gap-2">
          <Button tone="primary" onClick={add} disabled={busy || !ready}>添加到名单</Button>
          {!ready && <span className="text-ui-caption-lg text-ink-4">正在确认登录…</span>}
        </div>
      </Card>

      <div className="mt-4 flex flex-wrap gap-1.5">
        {["all", ...Object.keys(PLATFORM)].map((p) => (
          <button key={p} type="button" onClick={() => setFilter(p)}
            className={`rounded-full px-3 py-1 text-ui-label ring-1 ${filter === p ? "bg-ink text-bg ring-ink" : "bg-surface text-ink-3 ring-line hover:text-ink"}`}>
            {p === "all" ? `全部 ${loaderData.rows.length}` : `${PLATFORM[p]} ${loaderData.counts[p] ?? 0}`}
          </button>
        ))}
      </div>

      <Card className="mt-3" pad={false}>
        {rows.length === 0 ? <Empty>还没有名单。在上面选平台和类型，一行一个贴进去。</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full text-ui-body-sm">
              <thead className="text-left text-ui-caption-lg text-ink-4">
                <tr><th className="px-3 py-2">平台</th><th className="px-3 py-2">类型</th><th className="px-3 py-2">内容</th><th className="px-3 py-2">备注</th><th className="px-3 py-2">信源</th><th className="px-3 py-2">启用</th><th className="px-3 py-2" /></tr>
              </thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={t.id} className={`border-t border-line ${t.enabled ? "" : "opacity-50"}`}>
                    <td className="px-3 py-2"><Badge tone="info">{PLATFORM[t.platform] ?? t.platform}</Badge></td>
                    <td className="px-3 py-2 text-ink-3">{KIND[t.kind] ?? t.kind}</td>
                    <td className="max-w-[320px] break-all px-3 py-2 font-medium text-ink">{t.value}</td>
                    <td className="max-w-[240px] px-3 py-2 text-ink-3">{t.note}</td>
                    <td className="px-3 py-2">
                      {t.source_id ? <a className="text-accent" href={`/admin/sources/${encodeURIComponent(t.source_id)}`}>已建：{t.source_id}</a>
                        : feedFor(t) ? <Button size="sm" tone="secondary" disabled={busy || !ready} onClick={() => makeSource(t)}>建成信源</Button>
                        : <span className="text-ui-caption-lg text-ink-4">{["xhs", "douyin", "weibo", "zhihu"].includes(t.platform) ? "由 MediaCrawler 抓" : "—"}</span>}
                    </td>
                    <td className="px-3 py-2">
                      <input type="checkbox" checked={t.enabled} disabled={busy || !ready} aria-label="启用"
                        onChange={(e) => call("PATCH", `/api/admin/signal/targets/${t.id}`, { enabled: e.target.checked })} />
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Button size="sm" tone="ghost" disabled={busy || !ready}
                        onClick={() => { if (window.confirm(`从名单里删掉「${t.value}」？已经建成的信源不会删。`)) call("DELETE", `/api/admin/signal/targets/${t.id}`, undefined, "已删除"); }}>删除</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </AdminPage>
  );
}
