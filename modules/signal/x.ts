// X 不走收费接口：本机一个专用 Chrome（登小号）打开 X 列表页 / 账号页，抓取程序 signal-x/x_collector.py
// 从页面自己收到的数据里取出推文，推到这里入库。推文格式和 AIHOT 的 X 信源（SocialData）一致，后面的加工照常走。
// 认证用 .env 的 INGEST_TOKEN（和 /api/ingest/items 同一把），不是后台登录。
import { z } from "zod";
import { sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { queueProcessing } from "@aihot/backend/jobs/content";
import { tweetToCandidate } from "@aihot/backend/sources/x";
import type { SdTweet } from "@aihot/backend/providers/socialdata";

/** 抓取名单里 X 的列表和账号，给抓取程序决定开哪些页面。 */
export async function xTargets() {
  const rows = await sql<{ id: string; kind: string; value: string; label: string | null }[]>`
    SELECT id::text, kind, value, label FROM signal_crawl_targets
    WHERE platform = 'x' AND enabled AND kind IN ('list', 'creator') ORDER BY kind, value`;
  return {
    targets: rows.map((r) => {
      const v = r.value.trim().replace(/^@/, "");
      const listId = r.kind === "list" ? (/lists\/(\d+)/.exec(v)?.[1] ?? (/^\d+$/.test(v) ? v : null)) : null;
      const handle = r.kind === "creator" ? (/x\.com\/([A-Za-z0-9_]+)/.exec(v)?.[1] ?? v) : null;
      const key = listId ? `list-${listId}` : handle ? handle.toLowerCase() : null;
      return key && {
        targetId: r.id,
        sourceId: `x-cdp-${key}`,
        label: r.label || (listId ? `列表 ${listId}` : `@${handle}`),
        url: listId ? `https://x.com/i/lists/${listId}` : `https://x.com/${handle}`,
      };
    }).filter(Boolean),
  };
}

const Tweet = z.object({ id_str: z.string().regex(/^\d+$/), tweet_created_at: z.string(), user: z.object({ screen_name: z.string() }).passthrough() }).passthrough();
const Body = z.object({
  targetId: z.string().max(40),
  sourceId: z.string().regex(/^x-cdp-[a-z0-9_-]{1,60}$/),
  label: z.string().max(200),
  tweets: z.array(Tweet).max(300),
});

export async function ingestXTweets(input: unknown) {
  const b = Body.parse(input);
  await sql`INSERT INTO sources (id, name, kind, config, tier, participation_mode, interval_minutes, enabled, health, tags)
    VALUES (${b.sourceId}, ${`X：${b.label}（专用 Chrome）`}, 'external', '{}'::jsonb, 'T2', 'editorial', 10, true, 'ok', ${["signal:x-cdp"]})
    ON CONFLICT (id) DO NOTHING`;
  const [src] = await sql<{ enabled: boolean }[]>`SELECT enabled FROM sources WHERE id = ${b.sourceId}`;
  if (!src?.enabled) return { ok: true, created: 0, paused: true };
  await sql`UPDATE signal_crawl_targets SET source_id = ${b.sourceId}, updated_at = now() WHERE id::text = ${b.targetId} AND source_id IS DISTINCT FROM ${b.sourceId}`;

  let created = 0;
  for (const t of b.tweets as unknown as SdTweet[]) {
    const c = tweetToCandidate(t);
    const res = await upsertMaterial({ ...c, sourceId: b.sourceId, via: "signal-x" });
    if (res.created) created += 1;
    if (res.created || res.revised || res.processingNeeded) await queueProcessing(res.articleId);
  }
  await sql`UPDATE sources SET last_fetch_at = now(), last_ok_at = now(), fail_count = 0, last_error = NULL, health = 'ok', updated_at = now() WHERE id = ${b.sourceId}`;
  await sql`INSERT INTO ingest_events (client, kind, status, summary) VALUES ('signal-x', 'items', 'ok', ${sql.json({ sourceId: b.sourceId, received: b.tweets.length, created })})`;
  return { ok: true, created };
}

/** 抓取程序报告一个页面打不开或没登录：信源状态变成异常，看盘台和后台都能看到。 */
export async function reportXFailure(input: unknown) {
  const b = z.object({ sourceId: z.string().regex(/^x-cdp-[a-z0-9_-]{1,60}$/), error: z.string().max(300) }).parse(input);
  await sql`UPDATE sources SET last_fetch_at = now(), fail_count = fail_count + 1, last_error = ${b.error},
    health = CASE WHEN fail_count + 1 >= 3 THEN 'failing' ELSE 'degraded' END, updated_at = now() WHERE id = ${b.sourceId}`;
  return { ok: true };
}
