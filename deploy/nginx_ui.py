"""只读检查 Nginx UI 中的 Wiki 站点，失败时由安装脚本恢复服务。"""

import subprocess
import time
from pathlib import Path


def check_site(root: Path):
    # 启用链接指向容器内的路径，在宿主机上不能通过 exists() 判断。
    if not (root / "sites-enabled" / "wiki").is_symlink():
        raise RuntimeError("请先在 Nginx UI 中启用 wiki 站点。")

    for path, mime in (("/", "text/html"), ("/api/library", "application/json"),
                       ("/api/session", "application/json")):
        url = f"https://wiki.dingshaohua.com{path}"
        cmd = ["curl", "--noproxy", "*", "--silent", "--show-error", "--max-time", "5",
               "-o", "/dev/null", "-w", "%{http_code} %{content_type}", url]
        for attempt in range(6):
            if attempt:
                time.sleep(1)
            result = subprocess.run(cmd, stdout=subprocess.PIPE, text=True)
            if result.returncode == 0 and result.stdout.partition(";")[0].strip().lower() == f"200 {mime}":
                print(f"{url} 200", flush=True)
                break
        else:
            raise RuntimeError(f"{url} 检查失败，期望 HTTP 200 和 {mime}。")


if __name__ == "__main__":
    check_site(Path("/opt/nginx/nginx"))
