"""在临时目录验证 Nginx UI 站点检查，不连接线上服务。"""

import tempfile
import unittest
from pathlib import Path
from subprocess import CompletedProcess
from unittest.mock import patch

if __package__:
    from . import nginx_ui
else:
    import nginx_ui


class CheckSiteTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.link = self.root / "sites-enabled" / "wiki"
        self.link.parent.mkdir()
        self.link.symlink_to("/etc/nginx/sites-available/wiki")
        self.responses = {
            "https://wiki.dingshaohua.com/": "200 text/html; charset=UTF-8",
            "https://wiki.dingshaohua.com/api/library": "200 application/json",
            "https://wiki.dingshaohua.com/api/session": "200 application/json; charset=utf-8",
        }
        self.curl = self.enterContext(patch("subprocess.run", side_effect=self.request))
        self.enterContext(patch("time.sleep"))
        self.enterContext(patch("builtins.print"))

    def request(self, cmd, **kwargs):
        self.assertEqual(cmd[:3], ["curl", "--noproxy", "*"])
        self.assertNotIn("--insecure", cmd)
        self.assertNotIn("-k", cmd)
        return CompletedProcess(cmd, 0, self.responses[cmd[-1]])

    def test_checks_wiki_without_changing_configuration(self):
        available = self.root / "sites-available"
        available.mkdir()
        config = available / "wiki"
        config.write_text("custom")
        nginx_ui.check_site(self.root)
        self.assertEqual([call.args[0][-1] for call in self.curl.call_args_list], list(self.responses))
        self.assertEqual(config.read_text(), "custom")
        self.assertEqual(self.link.readlink(), Path("/etc/nginx/sites-available/wiki"))

    def test_missing_site(self):
        self.link.unlink()
        with self.assertRaisesRegex(RuntimeError, "启用 wiki"):
            nginx_ui.check_site(self.root)
        self.curl.assert_not_called()

    def test_failed_health_check(self):
        url = "https://wiki.dingshaohua.com/api/session"
        for response in ("503 application/problem+json", "200 text/html", "200 application/jsonp"):
            with self.subTest(response=response):
                self.responses[url] = response
                self.curl.reset_mock()
                with self.assertRaisesRegex(RuntimeError, "/api/session"):
                    nginx_ui.check_site(self.root)
                self.assertEqual(sum(call.args[0][-1] == url for call in self.curl.call_args_list), 6)


if __name__ == "__main__":
    unittest.main()
