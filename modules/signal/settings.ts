// 看板设置：原来放在看板（index.html）的「设置」页，2026-12-10 用户要求搬到控制台，看板只读。
// 存在 signal_settings 表的 dashboard 这一行；看板从 signal-api 的 /api/settings 读。
import { z } from "zod";
import { sql } from "@aihot/backend/db";
import { audit } from "@aihot/backend/audit";

export const OVERVIEW_BLOCKS = {
  today: "今天先看",
  flash: "快讯滚动条",
  hot: "今天最热 10 个",
  alerts: "提醒",
  rising: "什么在上升",
  ind: "投资指标",
  src: "信源状态",
  cats: "各类别各 3 条",
} as const;
type Block = keyof typeof OVERVIEW_BLOCKS;
const BLOCK_KEYS = Object.keys(OVERVIEW_BLOCKS) as [Block, ...Block[]];

const Settings = z.object({
  overview: z.array(z.object({ key: z.enum(BLOCK_KEYS), on: z.boolean() })).max(20),
  keywords: z.array(z.string().trim().min(1).max(40)).max(50),
  showPending: z.boolean(),
  motion: z.object({
    flashGap: z.number().int().min(1).max(10),
    indSpeed: z.number().int().min(10).max(80),
    srcSpeed: z.number().int().min(10).max(80),
    hoverPause: z.boolean(),
  }),
});
export type DashboardSettings = z.infer<typeof Settings>;

export const DEFAULT_SETTINGS: DashboardSettings = {
  overview: (["today", "flash", "hot", "alerts", "rising", "ind", "src", "cats"] as Block[]).map((key) => ({ key, on: key !== "cats" })),
  keywords: ["英伟达", "小米"],
  showPending: false,
  motion: { flashGap: 3, indSpeed: 40, srcSpeed: 30, hoverPause: true },
};

/** 读设置：库里没有的项用默认值补上；新加的总览块排在最后、默认关。 */
export async function getDashboardSettings() {
  const [row] = await sql<{ value: Partial<DashboardSettings>; updated_at: string | null; updated_by: string | null }[]>`
    SELECT value, updated_at, updated_by FROM signal_settings WHERE key = 'dashboard'`;
  const v = { ...DEFAULT_SETTINGS, ...(row?.value ?? {}), motion: { ...DEFAULT_SETTINGS.motion, ...(row?.value?.motion ?? {}) } };
  const seen = new Set(v.overview.map((o) => o.key));
  for (const k of BLOCK_KEYS) if (!seen.has(k)) v.overview.push({ key: k, on: false });
  v.overview = v.overview.filter((o) => o.key in OVERVIEW_BLOCKS);
  return { settings: v, blocks: OVERVIEW_BLOCKS, updatedAt: row?.updated_at ?? null, updatedBy: row?.updated_by ?? null };
}

export async function saveDashboardSettings(input: unknown, actor: string) {
  const next = Settings.parse(input);
  next.keywords = [...new Set(next.keywords)];
  const before = (await getDashboardSettings()).settings;
  await sql`INSERT INTO signal_settings (key, value, updated_by, updated_at) VALUES ('dashboard', ${sql.json(next)}, ${actor}, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
  await audit(actor, "signal.settings.update", "signal:settings:dashboard", null, before, next);
  return getDashboardSettings();
}
