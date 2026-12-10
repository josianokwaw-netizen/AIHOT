"""Signal 的 X 抓取程序：不走收费接口，用一个专用 Chrome（登小号）看 X 列表页 / 账号页。

用法（在 A:\\Projects\\aihot 下）：
  python signal-x\\x_collector.py --login   打开专用 Chrome 到 X 登录页，你自己登小号（只要登一次）
  python signal-x\\x_collector.py --once    抓一轮就退出（测试用）
  python signal-x\\x_collector.py           一直跑，每 25–40 分钟抓一轮（夜里更稀），一轮最多看 5 个页面

要抓什么：后台「抓取名单」里平台选 X、类型选「列表」（填列表网址或编号）或「账号」（填 @用户名）。
做法：Chrome 打开页面时，X 自己的网页会去取推文数据；程序在旁边把这份数据记下来，整理后推到 AIHOT
（/api/signal/x/tweets，用 .env 的 INGEST_TOKEN）。不点赞、不关注、不发帖，只看。
"""
from __future__ import annotations

import argparse
import json
import random
import re
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
PROFILE = HERE / "chrome-profile"  # 小号的登录状态只存在这里，不进 git
CDP_PORT = 9223
CHROME = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
AIHOT = "http://localhost:3000"
# ── 节奏：慢一点、像人在看，别被当成机器（用户 2026-12-04 要求） ──
ROUND_MINUTES = (25, 40)        # 两轮之间随机隔 25–40 分钟
NIGHT_MINUTES = (70, 110)       # 北京时间 1 点到 7 点更稀：隔 70–110 分钟
PAGES_PER_ROUND = 5             # 一轮最多打开 5 个页面，名单长就分几轮轮流看
PAGES_PER_DAY = 120             # 一天最多打开 120 个页面，到了就等明天
GAP_SECONDS = (45, 120)         # 两个页面之间随机停 45–120 秒
BACKOFF_MINUTES = 180           # 遇到限流或没收到数据：停 3 小时再试
# X 会改这些请求的名字（2026-12 账号页叫 UserOriginalsTimeline），所以按「名字里有 Timeline 或 Tweets」认。
TIMELINE_OP = re.compile(r"/graphql/[^/]+/\w*(Timeline|Tweets)\w*")


def env_token() -> str:
    for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
        if line.startswith("INGEST_TOKEN="):
            return line.split("=", 1)[1].strip()
    sys.exit(".env 里没有 INGEST_TOKEN")


TOKEN = env_token()


def api(path: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(AIHOT + path, method="POST" if body is not None else "GET",
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


def cdp_up() -> bool:
    try:
        urllib.request.urlopen(f"http://127.0.0.1:{CDP_PORT}/json/version", timeout=2)
        return True
    except Exception:
        return False


def ensure_chrome(first_url: str = "about:blank") -> None:
    """专用 Chrome 没开就开一个（单独的用户资料夹，和你平时的 Chrome 分开）。"""
    if cdp_up():
        return
    PROFILE.mkdir(exist_ok=True)
    subprocess.Popen([CHROME, f"--remote-debugging-port={CDP_PORT}", "--remote-debugging-address=127.0.0.1",
                      f"--user-data-dir={PROFILE}", "--no-first-run", "--no-default-browser-check", first_url])
    for _ in range(30):
        if cdp_up():
            return
        time.sleep(1)
    sys.exit("专用 Chrome 没能打开")


# ── 把 X 网页里的推文数据整理成 AIHOT 认的格式（和 SocialData 的字段一样） ──

def _user(res: dict) -> dict | None:
    if not res:
        return None
    if res.get("__typename") == "UserUnavailable":
        return None
    core, leg = res.get("core") or {}, res.get("legacy") or {}
    sn = core.get("screen_name") or leg.get("screen_name")
    if not sn:
        return None
    return {"id_str": res.get("rest_id"), "screen_name": sn, "name": core.get("name") or leg.get("name") or sn,
            "profile_image_url_https": (res.get("avatar") or {}).get("image_url") or leg.get("profile_image_url_https")}


def to_tweet(r: dict | None, depth: int = 0) -> dict | None:
    if not r:
        return None
    if r.get("__typename") == "TweetWithVisibilityResults":
        r = r.get("tweet") or {}
    leg = r.get("legacy")
    if not leg or not r.get("rest_id"):
        return None
    user = _user(((r.get("core") or {}).get("user_results") or {}).get("result") or {})
    if not user:
        return None
    note = ((((r.get("note_tweet") or {}).get("note_tweet_results") or {}).get("result")) or {})
    created = datetime.strptime(leg["created_at"], "%a %b %d %H:%M:%S %z %Y").astimezone(timezone.utc)
    t = {
        "id_str": r["rest_id"],
        "tweet_created_at": created.isoformat().replace("+00:00", "Z"),
        "full_text": note.get("text") or leg.get("full_text") or "",
        "lang": leg.get("lang"),
        "user": user,
        "in_reply_to_status_id_str": leg.get("in_reply_to_status_id_str"),
        "in_reply_to_screen_name": leg.get("in_reply_to_screen_name"),
        "entities": {"urls": (note.get("entity_set") or leg.get("entities") or {}).get("urls", []),
                     "media": (leg.get("entities") or {}).get("media")},
        "extended_entities": leg.get("extended_entities"),
        "favorite_count": leg.get("favorite_count"),
        "retweet_count": leg.get("retweet_count"),
        "reply_count": leg.get("reply_count"),
        "quote_count": leg.get("quote_count"),
        "views_count": int((r.get("views") or {}).get("count") or 0) or None,
        "is_retweet": bool(leg.get("retweeted_status_result")),
    }
    if depth == 0:
        q = to_tweet(((r.get("quoted_status_result") or {}).get("result")), 1)
        if q:
            t["quoted_status"] = q
    return t


def tweets_in(payload: dict) -> list[dict]:
    """时间线里的每条推文（不往引用推文里面再找，引用的另算在 quoted_status 里）。"""
    found: list[dict] = []

    def walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                if k == "tweet_results":
                    t = to_tweet((v or {}).get("result"))
                    if t:
                        found.append(t)
                else:
                    walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)

    walk(payload)
    return found


def keep(t: dict) -> bool:
    if t.pop("is_retweet", False):
        return False  # 转推不要，原帖作者在名单里的话会单独抓到
    if t.get("in_reply_to_status_id_str") and (t.get("in_reply_to_screen_name") or "").lower() != t["user"]["screen_name"].lower():
        return False  # 回复别人的不要，自己的连续推保留
    return True


def read_page(page, url: str) -> tuple[list[dict], str | None]:
    caught: list[dict] = []

    def on_response(resp):
        if TIMELINE_OP.search(resp.url.split("?")[0]):
            try:
                caught.append(resp.json())
            except Exception:
                pass

    page.on("response", on_response)
    try:
        page.goto(url, wait_until="domcontentloaded", timeout=45_000)
        page.wait_for_timeout(random.randint(7000, 13000))  # 先看一会儿第一屏
        if "/login" in page.url or "/i/flow" in page.url:
            return [], "专用 Chrome 里的 X 没登录（运行 --login 重新登）"
        # 像人一样慢慢往下滑：每次滑一小段，停一下；一共滑一到两屏
        for _ in range(random.randint(3, 6)):
            page.mouse.wheel(0, random.randint(350, 750))
            page.wait_for_timeout(random.randint(1500, 4500))
    finally:
        page.remove_listener("response", on_response)
    if not caught:
        return [], "页面打开了，但没收到推文数据（可能被限流或页面改版）"
    seen, out = set(), []
    for p in caught:
        for t in tweets_in(p):
            if t["id_str"] not in seen and keep(t):
                seen.add(t["id_str"])
                out.append(t)
    return out, None


STATE = {"offset": 0, "day": "", "pages": 0}


def one_round(browser) -> bool:
    """抓一轮；返回 False 表示遇到限流或异常，要停久一点。"""
    targets = api("/api/signal/x/targets")["targets"]
    if not targets:
        print("抓取名单里还没有 X 的列表或账号")
        return True
    today = datetime.now().strftime("%Y-%m-%d")
    if STATE["day"] != today:
        STATE.update(day=today, pages=0)
    # 名单长时轮流看：这一轮从上次停下的地方接着看，最多 PAGES_PER_ROUND 个
    n = min(PAGES_PER_ROUND, len(targets), PAGES_PER_DAY - STATE["pages"])
    if n <= 0:
        print("今天的页面数用完了，明天再看")
        return True
    start = STATE["offset"] % len(targets)
    batch = (targets[start:] + targets[:start])[:n]
    STATE["offset"] = start + n
    random.shuffle(batch)
    ctx = browser.contexts[0]
    page = ctx.pages[0] if ctx.pages else ctx.new_page()  # 一直用同一个标签页，不开一堆新标签
    for k, tg in enumerate(batch):
        if k:
            time.sleep(random.randint(*GAP_SECONDS))
        STATE["pages"] += 1
        tweets, err = read_page(page, tg["url"])
        stamp = datetime.now().strftime("%H:%M:%S")
        if err:
            print(f"{stamp} {tg['label']}: {err}")
            api("/api/signal/x/failure", {"sourceId": tg["sourceId"], "error": err})
            return False  # 一出问题整轮停下，不继续开别的页面
        res = api("/api/signal/x/tweets", {"targetId": tg["targetId"], "sourceId": tg["sourceId"], "label": tg["label"], "tweets": tweets[:300]})
        print(f"{stamp} {tg['label']}: 看到 {len(tweets)} 条，新入库 {res.get('created', 0)} 条")
    return True


def rest_minutes(ok: bool) -> float:
    if not ok:
        return BACKOFF_MINUTES + random.randint(0, 30)
    hour_bj = (datetime.now(timezone.utc).hour + 8) % 24
    lo, hi = NIGHT_MINUTES if 1 <= hour_bj < 7 else ROUND_MINUTES
    return random.uniform(lo, hi)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--login", action="store_true", help="打开专用 Chrome 到 X 登录页")
    ap.add_argument("--once", action="store_true", help="只抓一轮")
    a = ap.parse_args()
    if a.login:
        ensure_chrome("https://x.com/login")
        print("专用 Chrome 已打开。请在里面登录小号，登好后这个窗口可以一直开着。")
        return
    ensure_chrome()
    with sync_playwright() as pw:
        browser = pw.chromium.connect_over_cdp(f"http://127.0.0.1:{CDP_PORT}")
        while True:
            try:
                ok = one_round(browser)
            except Exception as e:  # 一轮出错不退出，停久一点再试
                print("这一轮出错：", e)
                ok = False
            if a.once:
                break
            wait = rest_minutes(ok)
            print(f"休息 {wait:.0f} 分钟")
            time.sleep(wait * 60)


if __name__ == "__main__":
    main()
