// Signal's additions to the back office (docs/architecture.md「模块」).
import { defineModule } from "@aihot/contracts/modules";

export default defineModule({
  name: "signal",
  pages: [{ path: "signal/targets", file: "pages/targets.tsx", admin: true, nav: "抓取名单" }],
  apiPaths: [/^\/api\/admin\/signal\//],
});
