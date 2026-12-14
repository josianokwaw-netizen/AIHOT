// Signal's backend plug (packages/backend/src/modules.ts): the crawl lists' admin API, the flash quick-take
// (快讯快评) schedule and the alerts layer (提醒层).
import type { ServerModule } from "@aihot/backend/modules";
import { actorOf } from "@aihot/backend/admin/auth";
import { adminHandler } from "@aihot/api/routes/admin-auth";
import { body, orNotFound, param, q } from "@aihot/api/routes/admin";
import { addTargets, deleteTarget, listTargets, updateTarget } from "./targets.ts";
import { authorized, unauthorized } from "@aihot/api/routes/ingest";
import { ingestXTweets, reportXFailure, xTargets } from "./x.ts";
import { ingestMcItems, mcTargets, reportMcFailure } from "./mc.ts";
import { signalStream } from "./stream.ts";
import { ingestVideoItems } from "./video.ts";
import { getDashboardSettings, saveDashboardSettings } from "./settings.ts";
import { FLASH_STEP, FLASH_USE, flashEnabled, listAlerts, listFlashScores, markAlertsRead, runFlash } from "./flash.ts";

export default {
  name: "signal",
  http(app) {
    app.get("/api/admin/signal/targets", adminHandler(async (req) => listTargets({ platform: q(req).platform || undefined })));
    app.post("/api/admin/signal/targets", adminHandler(async (req, _reply, admin) => addTargets(body(req), actorOf(admin))));
    app.patch("/api/admin/signal/targets/:id", adminHandler(async (req, reply, admin) =>
      orNotFound(req, reply, await updateTarget(param(req, "id"), body(req), actorOf(admin)))));
    app.delete("/api/admin/signal/targets/:id", adminHandler(async (req, reply, admin) =>
      orNotFound(req, reply, await deleteTarget(param(req, "id"), actorOf(admin)))));

    app.get("/api/admin/signal/alerts", adminHandler(async (req) => listAlerts({ level: q(req).level || undefined, limit: Number(q(req).limit) || undefined })));
    app.post("/api/admin/signal/alerts/read", adminHandler(async (req) => markAlertsRead((body(req) as { ids?: unknown }).ids)));
    // X 专用 Chrome 抓取程序（signal-x/）用：拿名单、推推文、报失败。用 INGEST_TOKEN，不用后台登录。
    app.get("/api/signal/x/targets", async (req, reply) => (authorized(req) ? xTargets() : unauthorized(reply)));
    app.post("/api/signal/x/tweets", async (req, reply) => {
      if (!authorized(req)) return unauthorized(reply);
      try { return await ingestXTweets(req.body); } catch (e) { return reply.code(400).send({ ok: false, error: String(e).slice(0, 300) }); }
    });
    app.post("/api/signal/x/failure", async (req, reply) => (authorized(req) ? reportXFailure(req.body) : unauthorized(reply)));
    // MediaCrawler 抓取程序（signal-mc/）用：小红书/抖音/B 站/微博/知乎，同样用 INGEST_TOKEN。
    app.get("/api/signal/mc/targets", async (req, reply) => (authorized(req) ? mcTargets() : unauthorized(reply)));
    app.post("/api/signal/mc/items", async (req, reply) => {
      if (!authorized(req)) return unauthorized(reply);
      try { return await ingestMcItems(req.body); } catch (e) { return reply.code(400).send({ ok: false, error: String(e).slice(0, 300) }); }
    });
    // 视频转写（signal-video）：字幕稿入库
    app.post("/api/signal/video/items", async (req, reply) => {
      if (!authorized(req)) return unauthorized(reply);
      try { return await ingestVideoItems(req.body); } catch (e) { return reply.code(400).send({ ok: false, error: String(e).slice(0, 300) }); }
    });
    app.post("/api/signal/mc/failure", async (req, reply) => (authorized(req) ? reportMcFailure(req.body) : unauthorized(reply)));
    // 信源汇总：所有工具（RSS / RSSHub / JSON / X / MediaCrawler / 公众号）入库的内容和处理状态。
    app.get("/api/admin/signal/stream", adminHandler(async (req) => signalStream({
      tool: q(req).tool || undefined, state: q(req).state || undefined, limit: Number(q(req).limit) || undefined,
    })));
    // 看板设置（原来在 index.html 的「设置」页）：控制台改，看板通过 signal-api 只读。
    app.get("/api/admin/signal/settings", adminHandler(async () => getDashboardSettings()));
    app.post("/api/admin/signal/settings", adminHandler(async (req, _reply, admin) => saveDashboardSettings(body(req), actorOf(admin))));
    app.get("/api/admin/signal/flash", adminHandler(async (req) => listFlashScores({ limit: Number(q(req).limit) || undefined })));
  },
  models: {
    [FLASH_STEP]: { label: "快讯快评（Signal）", env: "SIGNAL_FLASH_MODEL", purposes: ["signal_flash"] },
  },
  sourceUses: {
    [FLASH_USE]: { label: "快讯快评", minutes: 2 },
  },
  schedules: [
    { name: "signal.flash", cron: "* * * * *", missed: "skip", when: flashEnabled, run: runFlash },
  ],
} satisfies ServerModule;
