// Signal's additions to the back office (docs/architecture.md「模块」).
import { defineModule } from "@aihot/contracts/modules";

export default defineModule({
  name: "signal",
  pages: [
    { path: "signal/stream", file: "pages/stream.tsx", admin: true, nav: "信源汇总" },
    { path: "signal/dashboard", file: "pages/dashboard.tsx", admin: true, nav: "看板设置" },
    { path: "signal/alerts", file: "pages/alerts.tsx", admin: true, nav: "提醒与反馈" },
    { path: "signal/targets", file: "pages/targets.tsx", admin: true, nav: "抓取名单" },
  ],
  apiPaths: [/^\/api\/admin\/signal\//, /^\/api\/signal\//],
});
