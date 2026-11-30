// signal_crawl_targets: the lists the owner fills in by hand (keywords, creators, accounts) for MediaCrawler,
// RSSHub and the other collectors.
import { z } from "zod";
import { audit } from "@aihot/backend/audit";
import { sql } from "@aihot/backend/db";

export const PLATFORMS = ["xhs", "douyin", "bilibili", "weibo", "zhihu", "x", "youtube", "other"] as const;
export const KINDS = ["keyword", "creator", "post", "list"] as const;

export interface CrawlTarget {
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
  updated_at: string;
}

const Fields = z.object({
  platform: z.enum(PLATFORMS),
  kind: z.enum(KINDS),
  value: z.string().trim().min(1).max(500),
  label: z.string().trim().max(200).nullable().optional(),
  note: z.string().trim().max(2000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  enabled: z.boolean().optional(),
  source_id: z.string().max(80).nullable().optional(),
});
const Create = Fields.strict();
const Patch = Fields.partial().strict();
const Many = z.object({ items: z.array(Create).min(1).max(200) }).strict();

export async function listTargets(filter: { platform?: string }) {
  const rows = await sql<CrawlTarget[]>`
    SELECT id::text, platform, kind, value, label, note, tags, enabled, source_id, created_at, updated_at
    FROM signal_crawl_targets
    WHERE ${filter.platform ? sql`platform = ${filter.platform}` : sql`true`}
    ORDER BY platform, kind, created_at DESC`;
  const counts = await sql<{ platform: string; n: number }[]>`SELECT platform, count(*)::int AS n FROM signal_crawl_targets GROUP BY platform`;
  return { rows, counts: Object.fromEntries(counts.map((c) => [c.platform, c.n])) };
}

/** Adds one or many; a line already on the list is skipped, not duplicated. */
export async function addTargets(input: unknown, actor: string) {
  const items = "items" in (input as object) ? Many.parse(input).items : [Create.parse(input)];
  const added: CrawlTarget[] = [];
  for (const t of items) {
    const [row] = await sql<CrawlTarget[]>`
      INSERT INTO signal_crawl_targets (platform, kind, value, label, note, tags, enabled, source_id)
      VALUES (${t.platform}, ${t.kind}, ${t.value}, ${t.label ?? null}, ${t.note ?? null}, ${t.tags ?? []}, ${t.enabled ?? true}, ${t.source_id ?? null})
      ON CONFLICT (platform, kind, value) DO NOTHING
      RETURNING id::text, platform, kind, value, label, note, tags, enabled, source_id, created_at, updated_at`;
    if (row) added.push(row);
  }
  if (added.length) await audit(actor, "signal.target.add", "signal:targets", null, null, added.map((r) => `${r.platform}/${r.kind}/${r.value}`));
  return { added: added.length, skipped: items.length - added.length };
}

export async function updateTarget(id: string, input: unknown, actor: string) {
  const p = Patch.parse(input);
  const [before] = await sql<CrawlTarget[]>`SELECT * FROM signal_crawl_targets WHERE id = ${id}`;
  if (!before) return null;
  const [after] = await sql<CrawlTarget[]>`
    UPDATE signal_crawl_targets SET
      platform = ${p.platform ?? before.platform}, kind = ${p.kind ?? before.kind}, value = ${p.value ?? before.value},
      label = ${p.label === undefined ? before.label : p.label}, note = ${p.note === undefined ? before.note : p.note},
      tags = ${p.tags ?? before.tags}, enabled = ${p.enabled ?? before.enabled},
      source_id = ${p.source_id === undefined ? before.source_id : p.source_id}, updated_at = now()
    WHERE id = ${id}
    RETURNING id::text, platform, kind, value, label, note, tags, enabled, source_id, created_at, updated_at`;
  await audit(actor, "signal.target.update", `signal:target:${id}`, null, before, after);
  return after;
}

export async function deleteTarget(id: string, actor: string) {
  const [before] = await sql<CrawlTarget[]>`DELETE FROM signal_crawl_targets WHERE id = ${id} RETURNING *`;
  if (!before) return null;
  await audit(actor, "signal.target.delete", `signal:target:${id}`, null, before, null);
  return { deleted: true };
}
