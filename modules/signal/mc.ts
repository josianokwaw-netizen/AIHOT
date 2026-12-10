// MediaCrawler（小红书、抖音、B 站、微博、知乎）：本机跑 signal-mc/mc_runner.py，按抓取名单里的关键词和博主
// 调 MediaCrawler，把它存下的 jsonl 整理成统一格式推到这里入库。每个「平台 + 关键词/博主」是一个 AIHOT 信源
// （kind external，标签 signal:mediacrawler），之后的预筛、评分、归组照常走。
// 认证用 .env 的 INGEST_TOKEN（和 X 抓取程序同一把），不是后台登录。
import { createHash } from "node:crypto";
import { z } from "zod";
import { sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { queueProcessing } from "@aihot/backend/jobs/content";

const MC_PLATFORMS = { xhs: "小红书", douyin: "抖音", bilibili: "B 站", weibo: "微博", zhihu: "知乎" } as const;
type McPlatform = keyof typeof MC_PLATFORMS;

const keyOf = (value: string) => {
  const ascii = value.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30);
  return `${ascii ? `${ascii}-` : ""}${createHash("sha1").update(value).digest("hex").slice(0, 8)}`;
};

/** 抓取名单里 MediaCrawler 平台的关键词和博主，给抓取程序决定跑哪些。 */
export async function mcTargets() {
  const rows = await sql<{ id: string; platform: McPlatform; kind: string; value: string; label: string | null }[]>`
    SELECT id::text, platform, kind, value, label FROM signal_crawl_targets
    WHERE enabled AND platform IN ('xhs', 'douyin', 'bilibili', 'weibo', 'zhihu') AND kind IN ('keyword', 'creator')
    ORDER BY platform, kind, value`;
  return {
    targets: rows.map((r) => ({
      targetId: r.id,
      platform: r.platform,
      kind: r.kind,
      value: r.value.trim(),
      sourceId: `mc-${r.platform}-${r.kind === "creator" ? "u-" : ""}${keyOf(r.value.trim())}`,
      label: r.label || (r.kind === "creator" ? `博主 ${r.value.trim()}` : r.value.trim()),
    })),
  };
}

const Item = z.object({
  id: z.string().min(1).max(120),
  url: z.string().url().max(2000),
  title: z.string().max(500).default(""),
  text: z.string().max(20000).default(""),
  author: z.string().max(200).nullable().optional(),
  publishedAt: z.string().nullable().optional(),
  images: z.array(z.string().url().max(2000)).max(20).default([]),
  metrics: z.record(z.string(), z.number()).default({}),
  tags: z.array(z.string().max(80)).max(30).default([]),
  keyword: z.string().max(200).nullable().optional(),
});
const Body = z.object({
  targetId: z.string().max(40),
  sourceId: z.string().regex(/^mc-[a-z]+-[a-z0-9_-]{1,60}$/),
  platform: z.enum(Object.keys(MC_PLATFORMS) as [McPlatform, ...McPlatform[]]),
  label: z.string().max(200),
  items: z.array(Item).max(300),
});

export async function ingestMcItems(input: unknown) {
  const b = Body.parse(input);
  const name = `${MC_PLATFORMS[b.platform]}：${b.label}（MediaCrawler）`;
  await sql`INSERT INTO sources (id, name, kind, config, tier, participation_mode, interval_minutes, enabled, health, tags)
    VALUES (${b.sourceId}, ${name}, 'external', '{}'::jsonb, 'T2', 'editorial', 360, true, 'ok', ${["signal:mediacrawler", `signal:mc:${b.platform}`]})
    ON CONFLICT (id) DO NOTHING`;
  const [src] = await sql<{ enabled: boolean }[]>`SELECT enabled FROM sources WHERE id = ${b.sourceId}`;
  if (!src?.enabled) return { ok: true, created: 0, paused: true };
  await sql`UPDATE signal_crawl_targets SET source_id = ${b.sourceId}, updated_at = now() WHERE id::text = ${b.targetId} AND source_id IS DISTINCT FROM ${b.sourceId}`;

  let created = 0;
  for (const it of b.items) {
    const text = it.text.trim();
    const title = (it.title.trim() || text.split(/\n/)[0] || "").slice(0, 200) || `${MC_PLATFORMS[b.platform]} ${it.id}`;
    const published = it.publishedAt ? new Date(it.publishedAt) : null;
    const res = await upsertMaterial({
      sourceId: b.sourceId,
      url: it.url,
      identityKey: `mc:${b.platform}:${it.id}`,
      title,
      author: it.author ?? null,
      language: "zh",
      publishedAt: published && Number.isFinite(published.getTime()) ? published : null,
      excerpt: text.slice(0, 500) || null,
      bodyText: text || null,
      bodyStatus: text ? "ok" : "none",
      media: it.images.map((url) => ({ kind: "image" as const, url })),
      raw: { platform: b.platform, metrics: it.metrics, tags: it.tags, keyword: it.keyword ?? null },
      via: "signal-mc",
    });
    if (res.created) created += 1;
    if (res.created || res.revised || res.processingNeeded) await queueProcessing(res.articleId);
  }
  await sql`UPDATE sources SET last_fetch_at = now(), last_ok_at = now(), fail_count = 0, last_error = NULL, health = 'ok', updated_at = now() WHERE id = ${b.sourceId}`;
  await sql`INSERT INTO ingest_events (client, kind, status, summary) VALUES ('signal-mc', 'items', 'ok', ${sql.json({ sourceId: b.sourceId, received: b.items.length, created })})`;
  return { ok: true, created };
}

/** 抓取程序报告某个关键词没跑成（没登录、被风控等）：信源状态变成异常。 */
export async function reportMcFailure(input: unknown) {
  const b = z.object({ sourceId: z.string().regex(/^mc-[a-z]+-[a-z0-9_-]{1,60}$/), error: z.string().max(300) }).parse(input);
  await sql`UPDATE sources SET last_fetch_at = now(), fail_count = fail_count + 1, last_error = ${b.error},
    health = CASE WHEN fail_count + 1 >= 3 THEN 'failing' ELSE 'degraded' END, updated_at = now() WHERE id = ${b.sourceId}`;
  return { ok: true };
}
