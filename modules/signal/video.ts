// 视频转写入库（signal-video/transcribe.py 推过来）：YouTube / B 站 / 抖音 / 本地视频的字幕稿。
// 每个平台一个信源「视频转写：YouTube」等，isolated（不进 AIHOT 公开页、不打分）；看板总是显示在「自媒体选题」。
// 认证用 .env 的 INGEST_TOKEN。
import { z } from "zod";
import { sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";

const PLATFORMS = { youtube: "YouTube", bilibili: "B 站", douyin: "抖音", local: "本地视频", other: "其他" } as const;

const Item = z.object({
  id: z.string().min(1).max(200),
  platform: z.enum(Object.keys(PLATFORMS) as [keyof typeof PLATFORMS, ...(keyof typeof PLATFORMS)[]]),
  url: z.string().max(2000),
  title: z.string().max(500),
  author: z.string().max(200).nullable().optional(),
  publishedAt: z.string().nullable().optional(),
  cover: z.string().max(2000).nullable().optional(),
  metrics: z.record(z.string(), z.number().nullable()).default({}),
  transcript: z.string().min(1).max(200_000),
  durationSec: z.number().nullable().optional(),
  transcriptSource: z.string().max(300),
  structure: z.record(z.string(), z.unknown()).default({}),
}).passthrough();
const Body = z.object({ items: z.array(Item).min(1).max(50) });

export async function ingestVideoItems(input: unknown) {
  const b = Body.parse(input);
  let created = 0;
  for (const it of b.items) {
    const sourceId = `video-${it.platform}`;
    await sql`INSERT INTO sources (id, name, kind, config, tier, participation_mode, interval_minutes, enabled, health, tags)
      VALUES (${sourceId}, ${`视频转写：${PLATFORMS[it.platform]}`}, 'external', '{}'::jsonb, 'T2', 'isolated', 1440, true, 'ok', ${["signal:video", `signal:video:${it.platform}`]})
      ON CONFLICT (id) DO NOTHING`;
    const published = it.publishedAt ? new Date(it.publishedAt) : null;
    const metrics = Object.fromEntries(Object.entries(it.metrics).filter(([, v]) => typeof v === "number"));
    const res = await upsertMaterial({
      sourceId,
      url: /^https?:/.test(it.url) ? it.url : `https://signal.local/video/${encodeURIComponent(it.id)}`,
      identityKey: `video:${it.id}`,
      title: it.title.slice(0, 200),
      author: it.author ?? null,
      language: "zh",
      publishedAt: published && Number.isFinite(published.getTime()) ? published : null,
      excerpt: String(it.structure.hook ?? "").slice(0, 500) || it.transcript.slice(0, 500),
      bodyText: it.transcript,
      bodyStatus: "ok",
      media: it.cover && /^https?:/.test(it.cover) ? [{ kind: "image" as const, url: it.cover }] : [],
      raw: { platform: it.platform, video: true, metrics, durationSec: it.durationSec ?? null, transcriptSource: it.transcriptSource, structure: it.structure, localPath: /^https?:/.test(it.url) ? null : it.url },
      via: "signal-video",
    });
    if (res.created) created += 1;
    await sql`UPDATE sources SET last_fetch_at = now(), last_ok_at = now(), fail_count = 0, last_error = NULL, health = 'ok', updated_at = now() WHERE id = ${sourceId}`;
  }
  await sql`INSERT INTO ingest_events (client, kind, status, summary) VALUES ('signal-video', 'items', 'ok', ${sql.json({ received: b.items.length, created })})`;
  return { ok: true, created };
}
