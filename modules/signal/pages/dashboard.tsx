// 看板设置：看板（localhost:8790 的 index.html）只负责看，所有设置在这里改（用户 2026-12-10）。
// 总览显示哪些块和顺序、关键词订阅（标黄）、日报默认要不要显示未打分的内容、滚动动效的速度。
// 信源、抓取名单、打分规则在控制台各自的页面里改，这里放链接。
import { useEffect, useState } from "react";
import { data, Link, useRevalidator } from "react-router";
import { AdminPage, Badge, Button, Card, Field, Input, Time } from "../../../apps/web/app/features/admin/ui";
import { adminPageGet, GRAY_HEADERS } from "../../../apps/web/app/lib/admin.server";

interface Settings {
  overview: { key: string; on: boolean }[];
  keywords: string[];
  showPending: boolean;
  motion: { flashGap: number; indSpeed: number; srcSpeed: number; hoverPause: boolean };
}
interface Loaded { settings: Settings; blocks: Record<string, string>; updatedAt: string | null; updatedBy: string | null }

export async function loader({ request }: { request: Request }) {
  return data(await adminPageGet<Loaded>(request, "/api/admin/signal/settings"), { headers: GRAY_HEADERS });
}

export const meta = () => [{ title: "看板设置 · 后台" }];

export default function Dashboard({ loaderData }: { loaderData: Loaded }) {
  const { blocks } = loaderData;
  const revalidator = useRevalidator();
  const [s, setS] = useState<Settings>(loaderData.settings);
  const [csrf, setCsrf] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [kw, setKw] = useState("");
  const dirty = JSON.stringify(s) !== JSON.stringify(loaderData.settings);
  useEffect(() => {
    fetch("/api/admin/me", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)).then((me) => me && setCsrf(me.csrf)).catch(() => {});
  }, []);
  useEffect(() => setS(loaderData.settings), [loaderData.settings]);

  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= s.overview.length) return;
    const ov = [...s.overview];
    ov.splice(j, 0, ov.splice(i, 1)[0]!);
    setS({ ...s, overview: ov });
  };
  const addKw = () => {
    const v = kw.trim();
    if (!v || s.keywords.includes(v)) return;
    setS({ ...s, keywords: [...s.keywords, v] });
    setKw("");
  };
  const motion = (k: keyof Settings["motion"], v: number | boolean) => setS({ ...s, motion: { ...s.motion, [k]: v } });

  async function saveAll() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch("/api/admin/signal/settings", {
        method: "POST", credentials: "same-origin",
        headers: { "content-type": "application/json", "x-csrf-token": csrf, "idempotency-key": `${Date.now()}-${Math.random().toString(36).slice(2)}` },
        body: JSON.stringify(s),
      });
      setMsg(r.ok ? { ok: true, text: "已保存。看板刷新一下就会用新设置。" } : { ok: false, text: `没保存成功（${r.status}）：${(await r.text()).slice(0, 200)}` });
      if (r.ok) revalidator.revalidate();
    } finally {
      setBusy(false);
    }
  }

  return (
    <AdminPage title="看板设置" subtitle="看板（localhost:8790）只用来看，设置都在这里改。保存后看板刷新即生效。"
      actions={<>
        <Button size="sm" tone="secondary" disabled={!dirty || busy} onClick={() => setS(loaderData.settings)}>撤销改动</Button>
        <Button size="sm" tone="primary" busy={busy} disabled={!csrf || !dirty} onClick={saveAll}>保存</Button>
      </>}>
      {msg && <div className={`mb-4 rounded-lg px-4 py-2 text-ui-caption-lg ${msg.ok ? "bg-ok/10 text-ok" : "bg-hot-soft text-hot"}`}>{msg.text}</div>}
      <div className="mb-4 text-ui-caption text-ink-3">
        {loaderData.updatedAt ? <>上次保存：<Time at={loaderData.updatedAt} />{loaderData.updatedBy ? ` · ${loaderData.updatedBy}` : ""}</> : "还没保存过，现在显示的是默认值。"}
        {dirty && <Badge tone="warn">有改动没保存</Badge>}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="总览显示哪些块">
          <p className="mb-3 text-ui-caption text-ink-3">勾选的块按这个顺序出现在看板「总览」。</p>
          <ul className="flex flex-col gap-1.5">
            {s.overview.map((o, i) => (
              <li key={o.key} className="flex items-center gap-3 rounded-lg bg-bg-sunk px-3 py-2">
                <label className="flex flex-1 cursor-pointer items-center gap-2">
                  <input type="checkbox" checked={o.on} onChange={(e) => setS({ ...s, overview: s.overview.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)) })} />
                  <span className={o.on ? "text-ink" : "text-ink-3"}>{blocks[o.key] ?? o.key}</span>
                </label>
                <Button size="sm" tone="ghost" disabled={i === 0} onClick={() => move(i, -1)}>↑</Button>
                <Button size="sm" tone="ghost" disabled={i === s.overview.length - 1} onClick={() => move(i, 1)}>↓</Button>
              </li>
            ))}
          </ul>
        </Card>

        <div className="flex flex-col gap-4">
          <Card title="关键词订阅">
            <p className="mb-3 text-ui-caption text-ink-3">标题里出现这些词就在看板上标黄。</p>
            <div className="mb-3 flex flex-wrap gap-1.5">
              {s.keywords.map((k) => (
                <span key={k} className="inline-flex items-center gap-1 rounded-full bg-bg-sunk px-3 py-1 text-ui-caption-lg">
                  {k}
                  <button type="button" className="text-ink-4 hover:text-hot" aria-label={`删除 ${k}`} onClick={() => setS({ ...s, keywords: s.keywords.filter((x) => x !== k) })}>×</button>
                </span>
              ))}
              {!s.keywords.length && <span className="text-ui-caption text-ink-4">还没有关键词</span>}
            </div>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); addKw(); }}>
              <Input value={kw} onChange={(e) => setKw(e.target.value)} placeholder="公司名、人名、产品名" maxLength={40} />
              <Button size="sm" tone="secondary" type="submit" disabled={!kw.trim()}>添加</Button>
            </form>
          </Card>

          <Card title="日报">
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={s.showPending} onChange={(e) => setS({ ...s, showPending: e.target.checked })} />
              <span>默认也显示还没打分的内容（标「待评」）</span>
            </label>
            <p className="mt-2 text-ui-caption text-ink-3">打分暂停期间，关着的话日报只有以前打过分的内容。SEC 公告不打分，总是显示在「投资 / 财经」。</p>
          </Card>

          <Card title="滚动动效">
            <div className="flex flex-col gap-3">
              <Field label={`快讯插入间隔：${s.motion.flashGap} 秒`}>
                <input type="range" min={1} max={10} step={1} value={s.motion.flashGap} onChange={(e) => motion("flashGap", +e.target.value)} />
              </Field>
              <Field label={`投资指标滚动速度：${s.motion.indSpeed} px/s`}>
                <input type="range" min={10} max={80} step={2} value={s.motion.indSpeed} onChange={(e) => motion("indSpeed", +e.target.value)} />
              </Field>
              <Field label={`信源状态滚动速度：${s.motion.srcSpeed} px/s`}>
                <input type="range" min={10} max={80} step={2} value={s.motion.srcSpeed} onChange={(e) => motion("srcSpeed", +e.target.value)} />
              </Field>
              <label className="flex cursor-pointer items-center gap-2">
                <input type="checkbox" checked={s.motion.hoverPause} onChange={(e) => motion("hoverPause", e.target.checked)} />
                <span>鼠标放上去暂停滚动</span>
              </label>
            </div>
          </Card>
        </div>
      </div>

      <div className="h-4" />
      <Card title="其他设置在控制台的这些页面">
        <ul className="flex flex-col gap-1.5 text-ui-caption-lg">
          <li><Link className="text-accent hover:underline" to="/admin/sources">信源</Link>：开关信源、改抓取间隔（原看板「信源表」）。</li>
          <li><Link className="text-accent hover:underline" to="/admin/signal/targets">抓取名单</Link>：X 账号、小红书 / B 站关键词、YouTube 频道（原看板「对标账号」）。</li>
          <li><Link className="text-accent hover:underline" to="/admin/signal/stream">信源汇总</Link>：每个工具入库多少、有没有报错（原看板「交货记录」）。</li>
          <li><Link className="text-accent hover:underline" to="/admin/models">模型</Link>：打分用哪个模型、花了多少（打分规则以后也放这一块）。</li>
        </ul>
      </Card>
    </AdminPage>
  );
}
