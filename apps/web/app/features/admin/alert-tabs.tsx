// Signal：「提醒与反馈」一项下面的两页（提醒层、读者反馈）顶部共用的切换条。没装 Signal 模块时不显示。
import { NavLink } from "react-router";
import { MODULES } from "@aihot/site/modules";

const HAS_ALERTS = MODULES.some((m) => (m.pages ?? []).some((p) => !("layout" in p) && p.path === "signal/alerts"));

export function AlertTabs() {
  if (!HAS_ALERTS) return null;
  const tabs = [{ to: "/admin/signal/alerts", label: "提醒（快讯快评）" }, { to: "/admin/feedback", label: "读者反馈" }];
  return (
    <div className="mb-4 flex gap-1 border-b border-line">
      {tabs.map((t) => (
        <NavLink key={t.to} to={t.to} className={({ isActive }) => `-mb-px border-b-2 px-3 py-2 text-ui-label-lg ${isActive ? "border-accent font-medium text-ink" : "border-transparent text-ink-3 hover:text-ink"}`}>
          {t.label}
        </NavLink>
      ))}
    </div>
  );
}
