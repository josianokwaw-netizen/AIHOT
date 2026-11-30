# Signal 模块

Signal 自己加在 AIHOT 后台里的功能，按 AIHOT 的模块约定放在这里（见 docs/architecture.md「模块」），尽量不改框架文件。

- **抓取名单**（`/admin/signal/targets`）：小红书、抖音、B 站、微博、知乎的关键词和博主，X 账号和列表，YouTube 频道。
  - 都存在 `signal_crawl_targets` 表里。AIHOT 的迁移检查不允许 `CREATE SCHEMA`，所以 Signal 的表不放单独的 schema，改用 `signal_` 前缀区分。
  - X、B 站、YouTube 账号可以一键建成 AIHOT 信源（走 RSSHub 或官方 RSS）。
  - MediaCrawler 以后从 `/api/admin/signal/targets` 读名单。
- 接口都要后台登录，写操作还要 CSRF，并且都记进审计记录。
