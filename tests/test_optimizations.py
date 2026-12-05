import io
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.request import Request, urlopen

from ablation_workbench import cli
from ablation_workbench.engine import Workbench
from ablation_workbench.server import (
    BASE_PATH,
    close_jobs,
    discover_running_server,
    make_server,
    save_json,
    serve,
    _server_state_path,
)


class OptimizationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.ws = Path(self.temp.name)
        self.workbench = Workbench(self.ws)

    def _run_cli(self, *argv):
        out = io.StringIO()
        err = io.StringIO()
        with patch("sys.stdout", out), patch("sys.stderr", err):
            code = cli.main(["--workspace", str(self.ws), *argv])
        return code, out.getvalue(), err.getvalue()

    def test_blob_deduplication_and_transparent_rehydration(self):
        (self.ws / "config.json").write_text(json.dumps({
            "schema_version": 1,
            "profiles": {"fixture": {"base_url": "http://127.0.0.1:1"}},
        }))
        large_prompt = "Rule: keep tool arguments verbatim.\n" * 400
        req = {"model": "gpt-test", "instructions": large_prompt, "input": "hello"}
        exp = self.workbench.import_source({"kind": "request", "data": req}, title="Dedup test")
        responses = [
            {
                "status": "completed",
                "response": {
                    "model": "gpt-test",
                    "usage": {"total_tokens": 123},
                    "output": [{"type": "function_call", "call_id": f"c{i}", "name": "do_thing", "arguments": "{}"}],
                },
                "elapsed_ms": 42,
            }
            for i in range(4)
        ]
        with patch("ablation_workbench.engine.replay_request", side_effect=responses):
            self.workbench.run(exp["id"], candidates=["baseline"], scenarios=["original"], repeats=4, profile="fixture")

        exp_dir = self.workbench.store.experiment_path(exp["id"]).parent
        blobs = list((exp_dir / "blobs").glob("*.json"))
        self.assertEqual(len(blobs), 1)

        raw = self.workbench.store.load_raw(exp["id"])
        self.assertTrue(all("$blob" in run["request"] for run in raw["runs"]))

        full = self.workbench.get(exp["id"])
        self.assertEqual(len(full["runs"]), 4)
        self.assertTrue(all(run["request"]["instructions"] == large_prompt for run in full["runs"]))

        slim = self.workbench.get_slim(exp["id"])
        self.assertTrue(slim["slim"])
        self.assertNotIn("request", slim["runs"][0])
        self.assertNotIn("response", slim["runs"][0])
        self.assertEqual(slim["runs"][0]["model"], "gpt-test")
        self.assertEqual(slim["runs"][0]["tokens"], 123)
        self.assertEqual(slim["runs"][0]["tool_calls"], [{"id": "c0", "name": "do_thing"}])

        single = self.workbench.get_run(exp["id"], full["runs"][0]["id"])
        self.assertEqual(single["request"]["instructions"], large_prompt)
        self.assertEqual(single["response"]["usage"]["total_tokens"], 123)

    def test_server_slim_endpoint_and_run_detail_endpoint(self):
        server = make_server(self.workbench)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.addCleanup(close_jobs, server)
        base = f"http://127.0.0.1:{server.server_port}"

        (self.ws / "config.json").write_text(json.dumps({
            "schema_version": 1,
            "profiles": {"fixture": {"base_url": "http://127.0.0.1:1"}},
        }))
        exp = self.workbench.import_source({"kind": "request", "data": {"model": "m", "input": "x" * 6000}, "response": {"output_text": "imported historical response"}})
        with patch("ablation_workbench.engine.replay_request", return_value={"status": "completed", "response": {"output": []}, "elapsed_ms": 10}):
            res = self.workbench.run(exp["id"], candidates=["baseline"], scenarios=["original"], repeats=1, profile="fixture")
        run_id = res["runs"][0]["id"]

        with urlopen(f"{base}{BASE_PATH}/api/experiments/{exp['id']}?slim=1") as resp:
            slim = json.load(resp)
        self.assertTrue(slim["slim"])
        self.assertNotIn("request", slim["runs"][0])
        self.assertEqual(slim["baseline"]["response"], {"output_text": "imported historical response"})

        with urlopen(f"{base}{BASE_PATH}/api/experiments/{exp['id']}/runs/{run_id}") as resp:
            run = json.load(resp)
        self.assertEqual(run["id"], run_id)
        self.assertEqual(run["request"]["input"], "x" * 6000)

    def test_gui_single_instance_reuse(self):
        server = make_server(self.workbench)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.addCleanup(close_jobs, server)

        save_json(_server_state_path(self.ws), {
            "pid": __import__("os").getpid(),
            "port": server.server_port,
            "workspace": str(self.ws.resolve()),
        })
        found = discover_running_server(self.ws)
        self.assertIsNotNone(found)
        self.assertEqual(found["port"], server.server_port)

        out = io.StringIO()
        with patch("sys.stdout", out):
            serve(self.workbench, experiment_id=None, port=None, open_browser=False, reuse=True)
        payload = json.loads(out.getvalue())
        self.assertTrue(payload["reused"])
        self.assertIn(f":{server.server_port}{BASE_PATH}/", payload["url"])

    def test_cli_show_views_and_profile_governance(self):
        exp = self.workbench.import_source({"kind": "request", "data": {"model": "m", "input": "hi"}}, title="Show view test", labels={"ticket": "TASK-999"})
        code, out, _ = self._run_cli("show", exp["id"], "--summary")
        self.assertEqual(code, 0)
        summary = json.loads(out)
        self.assertEqual(summary["id"], exp["id"])
        self.assertEqual(summary["labels"], {"ticket": "TASK-999"})
        self.assertIn("matrix", summary)

        code, out, _ = self._run_cli("show", exp["id"], "--candidates")
        self.assertEqual(code, 0)
        self.assertEqual(len(json.loads(out)["candidates"]), 1)

        # 'config profile list' must not create a profile named 'list'
        code, out, _ = self._run_cli("config", "profile", "list")
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out)["profiles"], [])
        self.assertNotIn("list", cli.read_config(self.ws).get("profiles", {}))

        # Creating empty profile without flags is rejected
        code, _, err = self._run_cli("config", "profile", "empty_one")
        self.assertEqual(code, 2)
        self.assertIn("Provide at least one setting", err)

        # Create, list, delete, and prune empty profiles
        code, _, _ = self._run_cli("config", "profile", "dev", "--base-url", "https://example.invalid")
        self.assertEqual(code, 0)
        code, out, _ = self._run_cli("config", "profiles")
        self.assertEqual(code, 0)
        self.assertIn("dev", json.loads(out)["profiles"])

        cfg = cli.read_config(self.ws)
        cfg["profiles"]["stale_empty"] = {}
        cli.save_config(self.ws, cfg)
        code, out, _ = self._run_cli("config", "profiles", "--prune-empty")
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out)["pruned"], ["stale_empty"])

        code, out, _ = self._run_cli("config", "profile", "dev", "--delete")
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out)["deleted"], "dev")

    def test_llm_inherit_default_cli_and_api(self):
        default_dir = tempfile.TemporaryDirectory()
        self.addCleanup(default_dir.cleanup)
        default_ws = Path(default_dir.name)
        cli.save_config(default_ws, {
            "schema_version": 1,
            "profiles": {},
            "llm": {
                "base_url": "https://llm.invalid/v1",
                "model": "translator-1",
                "api": "chat",
                "auth": "none",
                "timeout_seconds": 60,
                "thinking": "disabled",
                "bifrost": False,
            },
        })

        with patch("ablation_workbench.cli.default_workspace", return_value=default_ws), \
             patch("ablation_workbench.server.default_workspace", return_value=default_ws):
            server = make_server(self.workbench)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            self.addCleanup(server.server_close)
            self.addCleanup(server.shutdown)
            self.addCleanup(close_jobs, server)
            base = f"http://127.0.0.1:{server.server_port}"

            with urlopen(f"{base}{BASE_PATH}/api/config") as resp:
                cfg = json.load(resp)
            self.assertFalse(cfg["llm"]["configured"])
            self.assertTrue(cfg["llm"]["default_available"])

            req = Request(
                f"{base}{BASE_PATH}/api/config/inherit-llm",
                data=b"{}",
                headers={"Content-Type": "application/json", "X-Ablation-Client": "local"},
            )
            with urlopen(req) as resp:
                updated = json.load(resp)
            self.assertTrue(updated["llm"]["configured"])
            self.assertEqual(updated["llm"]["model"], "translator-1")


if __name__ == "__main__":
    unittest.main()
