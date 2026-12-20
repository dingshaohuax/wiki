"""在临时目录验证 Nginx UI 站点切换，不连接线上服务。"""
import hashlib
import os
import tempfile
import unittest
from pathlib import Path
from subprocess import CompletedProcess
from unittest.mock import patch

if __package__:
    from . import nginx_ui
else:
    import nginx_ui


UPSTREAM = "172.18.0.1:18081"
WIKI = "wiki.dingshaohua.com"
COMMENTS = "comments.dingshaohua.com"
LEGACY = f"""map $http_upgrade $connection_upgrade {{
    default upgrade;
    '' close;
}}

server {{
    listen 80;
    listen [::]:80;
    server_name {WIKI} {COMMENTS};
    location ^~ /.well-known/acme-challenge/ {{ root /var/www/acme; }}
    location / {{ return 301 https://$host$request_uri; }}
}}

server {{
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name {WIKI};
    ssl_certificate /etc/nginx/ssl/wiki/fullchain.pem;
    ssl_certificate_key /etc/nginx/ssl/wiki/key.pem;
    location ^~ /.well-known/acme-challenge/ {{ root /var/www/acme; }}
    location / {{
        return 503;
    }}
}}

server {{
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name {COMMENTS};
    ssl_certificate /etc/nginx/ssl/comments/fullchain.pem;
    ssl_certificate_key /etc/nginx/ssl/comments/key.pem;
    location ^~ /.well-known/acme-challenge/ {{ root /var/www/acme; }}
    location / {{
        proxy_pass http://artalk:23366;
    }}
}}
""".encode()


class CheckSitesTest(unittest.TestCase):
    def test_session_unavailable(self):
        def curl(cmd, **kwargs):
            response = {
                f"https://{WIKI}/": "200 text/html",
                f"https://{WIKI}/api/library": "200 application/json",
                f"https://{WIKI}/api/session": "503 application/problem+json",
            }
            return CompletedProcess(cmd, 0, response[cmd[-1]])

        with patch("subprocess.run", side_effect=curl), patch("time.sleep"), patch("builtins.print"):
            with self.assertRaisesRegex(RuntimeError, "/api/session"):
                nginx_ui.check_sites(preview=False, wiki_only=True)


class PublishTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.available = self.root / "sites-available"
        self.enabled = self.root / "sites-enabled"
        self.available.mkdir()
        self.enabled.mkdir()
        (self.available / "Zhiyu").write_bytes(LEGACY)
        (self.enabled / "Zhiyu").symlink_to("/etc/nginx/sites-available/Zhiyu")
        self.enterContext(patch.object(nginx_ui, "LEGACY_SHA256", hashlib.sha256(LEGACY).hexdigest()))
        self.reload = self.enterContext(patch.object(nginx_ui, "reload_nginx"))
        self.check = self.enterContext(patch.object(nginx_ui, "check_sites"))
        # 离线测试在发布前执行，避免在 Actions 日志中提前打印正式切换成功的提示。
        self.enterContext(patch("builtins.print"))

    def publish(self):
        nginx_ui.publish(self.root, UPSTREAM)

    def assert_link(self, name):
        self.assertEqual((self.enabled / name).readlink(), Path("/etc/nginx/sites-available") / name)

    def assert_original(self, content=LEGACY):
        self.assertEqual(list(self.enabled.iterdir()), [self.enabled / "Zhiyu"])
        self.assert_link("Zhiyu")
        self.assertEqual(list(self.available.iterdir()), [self.available / "Zhiyu"])
        self.assertEqual((self.available / "Zhiyu").read_bytes(), content)

    def test_preview_then_switch(self):
        events = []
        self.reload.side_effect = lambda: events.append("reload")

        def check(preview):
            events.append("preview" if preview else "check")
            if preview:
                self.assert_link("Zhiyu")
                preview_file, = [f for f in self.enabled.iterdir() if f.name != "Zhiyu"]
                config = preview_file.read_text()
                self.assertEqual(config.count("listen 127.0.0.1:18443 ssl;"), 2)
                self.assertEqual(config.count("listen 127.0.0.1:18080;"), 2)
                self.assertEqual(config.count("listen "), 4)
            else:
                self.assertEqual({p.name for p in self.enabled.iterdir()}, {"wiki", "artalk"})
                for name in ("wiki", "artalk"):
                    self.assert_link(name)

        self.check.side_effect = check
        self.publish()
        self.assertEqual(events, ["reload", "preview", "reload", "check"])
        self.assertEqual((self.available / "Zhiyu").read_bytes(), LEGACY)
        wiki = (self.available / "wiki").read_text()
        comments = (self.available / "artalk").read_text()
        for config, domain, other, cert in (
            (wiki, WIKI, COMMENTS, "wiki"),
            (comments, COMMENTS, WIKI, "comments"),
        ):
            self.assertNotIn("map ", config)
            self.assertNotIn(other, config)
            self.assertEqual(config.count(f"server_name {domain};"), 2)
            self.assertIn("listen 80;", config)
            self.assertIn("listen 443 ssl;", config)
            self.assertIn("listen [::]:443 ssl;", config)
            self.assertIn(f"/ssl/{cert}/fullchain.pem", config)
            self.assertIn("/.well-known/acme-challenge/", config)
        self.assertIn(f"proxy_pass http://{UPSTREAM};", wiki)
        self.assertNotIn("return 503;", wiki)
        self.assertIn("proxy_pass http://artalk:23366;", comments)

    def test_reload_or_check_failure_restores_original(self):
        for operation in ("reload", "check"):
            for stage in (1, 2):
                with self.subTest(operation=operation, stage=stage):
                    self.reload.reset_mock(side_effect=True)
                    self.check.reset_mock(side_effect=True)
                    failed = self.reload if operation == "reload" else self.check
                    failed.side_effect = [None] * (stage - 1) + [RuntimeError(operation), None]
                    with self.assertRaisesRegex(RuntimeError, operation):
                        self.publish()
                    self.assert_original()
                    self.assertEqual(self.reload.call_count, stage + 1)

    def test_existing_config_is_preserved(self):
        existing = self.available / "artalk"
        existing.write_bytes(b"custom")
        with self.assertRaises(RuntimeError):
            self.publish()
        self.assertEqual(existing.read_bytes(), b"custom")
        self.assert_link("Zhiyu")
        self.reload.assert_not_called()

    def test_changed_legacy_config_is_preserved(self):
        changed = LEGACY + b"# manual change"
        (self.available / "Zhiyu").write_bytes(changed)
        with self.assertRaises(RuntimeError):
            self.publish()
        self.assert_original(changed)
        self.reload.assert_not_called()

    def test_edits_during_preview_cancel_switch(self):
        changed = LEGACY + b"# concurrent edit"
        self.check.side_effect = lambda preview: (self.available / "Zhiyu").write_bytes(changed)
        with self.assertRaises(RuntimeError):
            self.publish()
        self.assert_original(changed)

    def test_no_existing_site(self):
        (self.enabled / "Zhiyu").unlink()
        (self.available / "Zhiyu").unlink()
        with self.assertRaises(RuntimeError):
            self.publish()
        self.reload.assert_not_called()

    def test_republish_even_after_removing_legacy_file(self):
        self.publish()
        self.reload.reset_mock()
        self.check.reset_mock()
        files = [self.available / name for name in ("wiki", "artalk")]
        for path in files:
            os.utime(path, (1_700_000_000, 1_700_000_000))
        self.publish()
        (self.available / "Zhiyu").unlink()
        self.publish()
        self.reload.assert_not_called()
        self.check.assert_called_with(preview=False, wiki_only=True)
        for path in files:
            self.assertEqual(path.stat().st_mtime, 1_700_000_000)
            self.assert_link(path.name)
        self.assertFalse((self.available / "Zhiyu").exists())


if __name__ == "__main__":
    unittest.main()
