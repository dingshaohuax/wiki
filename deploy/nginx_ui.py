"""在现有 Nginx UI 中一次性拆分站点。之后只检查 Wiki，不覆盖面板中的修改。"""

import hashlib
import signal
import subprocess
import sys
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path


WIKI = "wiki.dingshaohua.com"
COMMENTS = "comments.dingshaohua.com"
# 仅处理核对过的维护页配置。即使有人在发布前编辑了旧站，也不能丢掉他的改动。
LEGACY_SHA256 = "2996eba8b8faa2b47b5ae59837fa2167cbbc83e62b0241fcf98e49c7a155e318"
CONTAINER_SITES = Path("/etc/nginx/sites-available")


def reload_nginx():
    nginx = ["docker", "exec", "nginx-ui", "nginx"]
    subprocess.run([*nginx, "-t"], check=True)
    subprocess.run([*nginx, "-s", "reload"], check=True)


def check_sites(preview: bool, wiki_only=False):
    # 预览端口只在 nginx-ui 自己的回环地址上开放，用宿主机的 curl 验证域名和证书。
    prefix = []
    if preview:
        pid = subprocess.check_output(["docker", "inspect", "-f", "{{.State.Pid}}", "nginx-ui"], text=True)
        prefix = ["nsenter", "--target", pid.strip(), "--net", "--"]
    checks = [(WIKI, "/", "text/html"), (WIKI, "/api/library", "application/json"),
              (WIKI, "/api/session", "application/json")]
    if not wiki_only:
        checks.extend([(COMMENTS, "/sidebar/", "text/html"), (COMMENTS, "/api/v2/version", "application/json")])
    for host, path, mime in checks:
        url = f"https://{host}{path}"
        cmd = [*prefix, "curl", "--noproxy", "*", "--silent", "--show-error", "--max-time", "5",
               "-o", "/dev/null", "-w", "%{http_code} %{content_type}"]
        if preview:
            cmd += ["--connect-to", f"{host}:443:127.0.0.1:18443"]
        for attempt in range(6):
            if attempt:
                time.sleep(1)  # 重载后等待新的 worker 接管请求。
            result = subprocess.run([*cmd, url], stdout=subprocess.PIPE, text=True)
            if result.returncode == 0 and result.stdout.startswith(f"200 {mime}"):
                print(f"{'预览' if preview else '正式'} {url} 200", flush=True)
                break
        else:
            raise RuntimeError(f"{url} 检查失败，期望 HTTP 200 和 {mime}。")


def split_sites(legacy: bytes, upstream: str):
    if hashlib.sha256(legacy).hexdigest() != LEGACY_SHA256:
        raise RuntimeError("Zhiyu 配置已变化，停止自动拆分，请核对 Nginx UI。")
    # 三个 server 之前是两个站点均未引用的全局 map。保留原来的证书、ACME 和评论代理。
    _, http, wiki, artalk = legacy.decode().split("\nserver {")
    proxy = f"""proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_cache off;
        proxy_pass http://{upstream};"""
    wiki = wiki.replace("return 503;", proxy)
    return {
        "wiki": "server {" + http.replace(f"{WIKI} {COMMENTS}", WIKI) + "\nserver {" + wiki,
        "artalk": "server {" + http.replace(f"{WIKI} {COMMENTS}", COMMENTS) + "\nserver {" + artalk,
    }


def publish(root: Path, upstream: str):
    available = root / "sites-available"
    enabled = root / "sites-enabled"
    legacy = enabled / "Zhiyu"
    if not legacy.is_symlink() and not legacy.exists() and (enabled / "wiki").is_symlink():
        check_sites(preview=False, wiki_only=True)
        return
    # 链接指向容器内的绝对路径，在宿主机上 exists() 可能为假。
    if not legacy.is_symlink() or legacy.readlink() != CONTAINER_SITES / "Zhiyu":
        raise RuntimeError("未找到预期的 Zhiyu 启用链接，保留现有站点。")
    original = (available / "Zhiyu").read_bytes()
    sites = split_sites(original, upstream)
    for name in sites:
        for path in (enabled / name, available / name):
            if path.is_symlink() or path.exists():
                raise RuntimeError(f"{path} 已存在，停止拆分以免覆盖。")

    with ExitStack() as undo:
        undo.callback(reload_nginx)
        with tempfile.NamedTemporaryFile(dir=enabled, prefix="wiki-check-", mode="w",
                                         encoding="utf-8", delete=False) as temp:
            preview = Path(temp.name)
            undo.callback(preview.unlink, missing_ok=True)
            for config in sites.values():
                temp.write(config.replace("listen 80;", "listen 127.0.0.1:18080;")
                           .replace("listen 443 ssl;", "listen 127.0.0.1:18443 ssl;")
                           .replace("listen [::]:80;", "").replace("listen [::]:443 ssl;", "") + "\n")
        reload_nginx()
        check_sites(preview=True)
        preview.unlink()
        if (available / "Zhiyu").read_bytes() != original or legacy.readlink() != CONTAINER_SITES / "Zhiyu":
            raise RuntimeError("验证期间 Zhiyu 已变化，停止切换。")
        for name, config in sites.items():
            path = available / name
            with path.open("x", encoding="utf-8") as file:
                undo.callback(path.unlink)
                file.write(config)
            path.chmod(0o644)
            link = enabled / name
            link.symlink_to(CONTAINER_SITES / name)
            undo.callback(link.unlink)
        legacy.unlink()
        undo.callback(legacy.symlink_to, CONTAINER_SITES / "Zhiyu")
        reload_nginx()
        check_sites(preview=False)
        undo.pop_all()
        print("wiki、artalk 访问正常。Zhiyu 已停用，原配置已保留。")


if __name__ == "__main__":
    # SSH 断开或发布任务终止时，仍让 ExitStack 有机会恢复站点。
    for sig in (signal.SIGHUP, signal.SIGTERM):
        signal.signal(sig, signal.default_int_handler)
    # 使用 systemd 实际传入的端口，避免以 root 身份执行 .env 中的内容。
    pid = subprocess.check_output(["systemctl", "show", "-p", "MainPID", "--value", "wiki"], text=True).strip()
    env = Path(f"/proc/{int(pid)}/environ").read_bytes().split(b"\0")
    port = next(item.removeprefix(b"HTTP_PORT=") for item in env if item.startswith(b"HTTP_PORT="))
    publish(Path("/opt/nginx/nginx"), f"{sys.argv[1]}:{int(port)}")
