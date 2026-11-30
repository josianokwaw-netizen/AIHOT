// Signal's backend plug (packages/backend/src/modules.ts): the crawl lists' admin API.
import type { ServerModule } from "@aihot/backend/modules";
import { actorOf } from "@aihot/backend/admin/auth";
import { adminHandler } from "@aihot/api/routes/admin-auth";
import { body, orNotFound, param, q } from "@aihot/api/routes/admin";
import { addTargets, deleteTarget, listTargets, updateTarget } from "./targets.ts";

export default {
  name: "signal",
  http(app) {
    app.get("/api/admin/signal/targets", adminHandler(async (req) => listTargets({ platform: q(req).platform || undefined })));
    app.post("/api/admin/signal/targets", adminHandler(async (req, _reply, admin) => addTargets(body(req), actorOf(admin))));
    app.patch("/api/admin/signal/targets/:id", adminHandler(async (req, reply, admin) =>
      orNotFound(req, reply, await updateTarget(param(req, "id"), body(req), actorOf(admin)))));
    app.delete("/api/admin/signal/targets/:id", adminHandler(async (req, reply, admin) =>
      orNotFound(req, reply, await deleteTarget(param(req, "id"), actorOf(admin)))));
  },
} satisfies ServerModule;
