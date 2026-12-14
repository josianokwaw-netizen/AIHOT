// 信源汇总：把所有抓取工具（RSS、RSSHub、JSON 列表、X 专用 Chrome、MediaCrawler、公众号）进存储层的内容放在
// 一张表里看，标出每条走到了哪一步：刚入库 → 预筛跳过 / 评分通过 / 评分拦下 / 出错。总控台和看盘台都从这里读。
import { sql } from "@aihot/backend/db";

export const TOOLS = ["rss", "rsshub", "json", "x", "mediacrawler", "video", "mp", "other"] as const;
export type Tool = (typeof TOOLS)[number];
const STATES = ["new", "skipped", "analyzed", "blocked", "failed"] as const;

// 按信源判断是哪个工具抓的。
const TOOL_SQL = sql`CASE
  WHEN 'signal:video' = ANY(s.tags) THEN 'video'
  WHEN 'signal:mediacrawler' = ANY(s.tags) THEN 'mediacrawler'
  WHEN 'signal:x-cdp' = ANY(s.tags) THEN 'x'
  WHEN s.kind = 'rss' AND s.config->>'feedUrl' ILIKE '%rsshub%' THEN 'rsshub'
  WHEN s.kind = 'rss' THEN 'rss'
  WHEN s.kind = 'json_list' THEN 'json'
  WHEN s.kind = 'mp_account' THEN 'mp'
  ELSE 'other' END`;

export async function signalStream(opts: { tool?: string; state?: string; limit?: number }) {
  const tool = TOOLS.includes(opts.tool as Tool) ? (opts.tool as Tool) : null;
  const state = STATES.includes(opts.state as (typeof STATES)[number]) ? opts.state! : null;
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 300);

  const counts = await sql<{ tool: Tool; state: string; n: number; day: number }[]>`
    SELECT ${TOOL_SQL} AS tool, a.processing_state AS state, count(*)::int AS n,
      count(*) FILTER (WHERE a.discovered_at > now() - interval '24 hours')::int AS day
    FROM articles a JOIN sources s ON s.id = a.source_id GROUP BY 1, 2`;
  const sources = await sql<{ tool: Tool; total: number; enabled: number; failing: number }[]>`
    SELECT ${TOOL_SQL} AS tool, count(*)::int AS total, count(*) FILTER (WHERE s.enabled)::int AS enabled,
      count(*) FILTER (WHERE s.enabled AND s.health IN ('degraded', 'failing'))::int AS failing
    FROM sources s GROUP BY 1`;

  const rows = await sql<{
    id: string; tool: Tool; source_id: string; source_name: string; title: string; url: string; author: string | null;
    discovered_at: string; published_at: string | null; state: string; error: string | null;
    score: number | null; relevance: string | null; title_zh: string | null; reason_zh: string | null; category: string | null;
  }[]>`
    SELECT a.id, ${TOOL_SQL} AS tool, s.id AS source_id, s.name AS source_name, a.title, a.url, a.author,
      a.discovered_at, a.published_at, a.processing_state AS state, a.processing_error AS error,
      an.score::float AS score, an.relevance, an.title_zh, an.reason_zh, an.category
    FROM articles a JOIN sources s ON s.id = a.source_id
    LEFT JOIN LATERAL (SELECT score, relevance, title_zh, reason_zh, category FROM analyses
      WHERE article_id = a.id ORDER BY id DESC LIMIT 1) an ON true
    WHERE (${tool}::text IS NULL OR ${TOOL_SQL} = ${tool})
      AND (${state}::text IS NULL OR a.processing_state = ${state})
    ORDER BY a.discovered_at DESC LIMIT ${limit}`;

  const model = await sql<{ n: number; last: string | null }[]>`
    SELECT count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int AS n, max(created_at) AS last FROM analyses WHERE origin = 'model'`;

  return { tools: TOOLS, counts, sources, rows, model: model[0] ?? { n: 0, last: null } };
}
