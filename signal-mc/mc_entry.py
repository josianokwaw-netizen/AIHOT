"""在 MediaCrawler 自己的 Python 环境里跑：先把节奏调慢，再照常启动 MediaCrawler 的 main.py。
由 mc_runner.py 调用，不用手动跑。"""
import os
import runpy
import sys

MC = os.environ["MC_ROOT"]
sys.path.insert(0, MC)
os.chdir(MC)
import config  # noqa: E402  MediaCrawler 的配置

config.CRAWLER_MAX_SLEEP_SEC = float(os.environ.get("MC_SLEEP", "8"))  # 每翻一页 / 每条之间停几秒
# 小红书默认用国内版 xiaohongshu.com（用户在专用 Chrome 里登的是国内版）；要用海外版 rednote.com 就设 MC_XHS_INTL=1
config.XHS_INTERNATIONAL = os.environ.get("MC_XHS_INTL", "0") == "1"
config.CRAWLER_MAX_COMMENTS_COUNT_SINGLENOTES = int(os.environ.get("MC_COMMENTS", "10"))
sys.argv = ["main.py", *sys.argv[1:]]
runpy.run_path(os.path.join(MC, "main.py"), run_name="__main__")
