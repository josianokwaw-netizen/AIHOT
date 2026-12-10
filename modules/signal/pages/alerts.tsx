// 提醒层：快讯快评分高的快讯（以后还有公告、系统故障等）都写进 signal_alerts，这里按时间倒序看。
// 下面一块是最近被快评过的快讯和它们的分数，用来检查快评判得准不准。
import { useEffect, useState } from "react";
import { data, useRevalidator } from "react-router";
import { AdminPage, Badge, Button, Card, DataTable, Stat, Time } from "../../../apps/web/app/features/admin/ui";
import { adminPageGet, GRAY_HEADERS } from "../../../apps/web/app/lib/admin.server";
import { AlertTabs } from "../../../apps/web/app/features/admin/alert-tabs";

interface Alert { id: number; kind: string; level: string; title: string; body: string | null; url: string | null; source_id: string | null; score: number | null; payload: { reason?: string; tickers?: string[] }; created_at: string; read_at: string | null }
interface FlashRow { article_id: string; source_id: string; score: number | null; level: string; title: string | null; reason: string | null; tickers: string[]; error: string | null; created_at: string; article_title: string; url: string }
interface Loaded {
  alerts: { rows: Alert[]; counts: { unread: number; today: number } };
  flash: { rows: FlashRow[]; stats: { total: number; avg: number | null; alerts: number; errors: number } };
}

export async function loader({ request }: { request: Request }) {
  const [alerts, flash] = await Promise.all([
    adminPageGet<Loaded["alerts"]>(request, "/api/admin/signal/alerts?limit=200"),
    adminPageGet<Loaded["flash"]>(request, "/api/admin/signal/flash?limit=150"),
  ]);
  return data({ alerts, flash }, { headers: GRAY_HEADERS });
}

export const meta = () => [{ title: "提醒与反馈 · 后台" }];

const LEVEL: Record<string, { label: string; tone: "bad" | "warn" | "muted" | "info" }> = {
  urgent: { label: "紧急", tone: "bad" },
  important: { label: "重要", tone: "warn" },
  none: { label: "不提醒", tone: "muted" },
  repeat: { label: "重复", tone: "info" },
  error: { label: "出错", tone: "info" },
};
const SOURCE: Record<string, string> = { "rsshub-cls-telegraph": "财联社", "rsshub-jin10": "金十", "rsshub-wallstreetcn-live": "华尔街见闻", "rsshub-gelonghui-live": "格隆汇" };

export default function Alerts({ loaderData }: { loaderData: Loaded }) {
  const { alerts, flash } = loaderData;
  const revalidator = useRevalidator();
  const [csrf, setCsrf] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    fetch("/api/admin/me", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)).then((me) => me && setCsrf(me.csrf)).catch(() => {});
    // 每 30 秒刷新一次，盯盘时开着就行。
    const t = setInterval(() => revalidator.revalidate(), 30_000);
    return () => clearInterval(t);
  }, []);

  async function markAllRead() {
    const ids = alerts.rows.filter((a) => !a.read_at).map((a) => a.id);
    if (!ids.length) return;
    setBusy(true);
    try {
      await fetch("/api/admin/signal/alerts/read", {
        method: "POST", credentials: "same-origin",
        headers: { "content-type": "application/json", "x-csrf-token": csrf, "idempotency-key": `${Date.now()}-${Math.random().toString(36).slice(2)}` },
        body: JSON.stringify({ ids }),
      });
      revalidator.revalidate();
    } finally {
      setBusy(false);
    }
  }

  return (
    <AdminPage title="提醒与反馈" subtitle="快讯快评 70 分以上的进这里，85 分以上标「紧急」。以后 Telegram、飞书、GrokBot 和 Agent 都从这里读。页面每 30 秒自动刷新。"
      actions={<Button size="sm" busy={busy} disabled={!csrf || !alerts.counts.unread} onClick={markAllRead}>全部标为已读</Button>}>
      <AlertTabs />
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="未读提醒" value={alerts.counts.unread} tone={alerts.counts.unread ? "warn" : undefined} />
        <Stat label="24 小时内提醒" value={alerts.counts.today} />
        <Stat label="24 小时内快评" value={flash.stats.total} hint={flash.stats.avg === null ? undefined : `平均 ${flash.stats.avg} 分`} />
        <Stat label="快评出错" value={flash.stats.errors} tone={flash.stats.errors ? "bad" : undefined} />
      </div>
      <Card title="提醒" pad={false}>
        <DataTable rows={alerts.rows} rowKey={(a) => a.id} empty="还没有提醒。快讯进来后一两分钟内会有快评。" columns={[
          { key: "t", label: "时间", render: (a) => <Time at={a.created_at} /> },
          { key: "l", label: "级别", render: (a) => <Badge tone={LEVEL[a.level]?.tone ?? "muted"}>{LEVEL[a.level]?.label ?? a.level}{a.score !== null ? ` ${a.score}` : ""}</Badge> },
          { key: "c", label: "内容", render: (a) => (
            <div className={a.read_at ? "text-ink-3" : "font-medium text-ink"}>
              {a.url ? <a href={a.url} target="_blank" rel="noreferrer" className="hover:underline">{a.title}</a> : a.title}
              {a.payload?.reason && <div className="text-ui-caption text-ink-3">{a.payload.reason}</div>}
            </div>
          ) },
          { key: "k", label: "相关", render: (a) => (a.payload?.tickers ?? []).join(" ") },
          { key: "s", label: "来源", render: (a) => SOURCE[a.source_id ?? ""] ?? a.source_id ?? a.kind },
        ]} />
      </Card>
      <div className="h-4" />
      <Card title="最近的快评（检查判得准不准）" pad={false}>
        <DataTable dense rows={flash.rows} rowKey={(f) => f.article_id} empty="还没有快评。" columns={[
          { key: "t", label: "时间", render: (f) => <Time at={f.created_at} /> },
          { key: "s", label: "分", align: "right", render: (f) => <Badge tone={LEVEL[f.level]?.tone ?? "muted"}>{f.score ?? "—"}</Badge> },
          { key: "c", label: "快讯", render: (f) => (
            <div>
              <a href={f.url} target="_blank" rel="noreferrer" className="hover:underline">{f.article_title.slice(0, 90)}</a>
              <div className="text-ui-caption text-ink-3">{f.error ? `出错：${f.error.slice(0, 80)}` : f.reason}</div>
            </div>
          ) },
          { key: "k", label: "相关", render: (f) => f.tickers.join(" ") },
          { key: "src", label: "来源", render: (f) => SOURCE[f.source_id] ?? f.source_id },
        ]} />
      </Card>
    </AdminPage>
  );
}
