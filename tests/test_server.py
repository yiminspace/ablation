import json
import os
import errno
import socket
import shutil
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from ablation_workbench.engine import Workbench
from ablation_workbench.installation import installation_upgrade
from ablation_workbench.runner import AgentRunner
from ablation_workbench.server import ACTIVE, close_jobs, make_server, save_json
from ablation_workbench import __version__


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.workbench = Workbench(self.temp.name)
        self.server = make_server(self.workbench)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self):
        close_jobs(self.server)
        self.server.shutdown(); self.server.server_close(); self.temp.cleanup()

    def wait_job(self, job_id):
        for _ in range(100):
            jobs = self.server.replay_jobs.list() + self.server.agent_runner.list_jobs()
            job = next(job for job in jobs if job["id"] == job_id)
            if job["status"] not in ACTIVE: return job
            time.sleep(0.05)
        self.fail("Job did not finish")

    def request(self, path, body=None, headers=None):
        headers = {"Content-Type": "application/json", "X-Ablation-Client": "local", **(headers or {})}
        req = Request(self.url + path, data=json.dumps(body).encode() if body is not None else None, headers=headers)
        try:
            with urlopen(req) as res: return res.status, json.load(res)
        except HTTPError as exc: return exc.code, json.load(exc)

    def test_default_port_is_stable_and_falls_back_only_when_occupied(self):
        with socket.socket() as occupied:
            occupied.bind(("127.0.0.1", 0))
            port = occupied.getsockname()[1]
            with patch("ablation_workbench.server.DEFAULT_PORT", port):
                fallback = make_server(self.workbench, port=None)
                try:
                    self.assertGreater(fallback.server_port, port)
                finally:
                    fallback.server_close()
                with self.assertRaises(OSError) as error:
                    make_server(self.workbench, port=port)
                self.assertEqual(error.exception.errno, errno.EADDRINUSE)
        with patch("ablation_workbench.server.DEFAULT_PORT", port):
            for _ in range(2):
                server = make_server(self.workbench, port=None)
                self.assertEqual(server.server_port, port)
                server.server_close()

    def test_default_port_does_not_hide_other_bind_errors(self):
        with patch("ablation_workbench.server.ThreadingHTTPServer", side_effect=OSError(errno.EACCES, "denied")) as bind:
            with self.assertRaises(OSError):
                make_server(self.workbench, port=None)
            self.assertEqual(bind.call_count, 1)

    def test_ablation_entry_assets_and_api(self):
        for entry in ("/", "/ablation", "/ablation/"):
            with urlopen(self.url + entry + "?experiment=saved") as response:
                self.assertEqual(response.url, self.url + "/ablation/?experiment=saved")
                html = response.read().decode()
                self.assertIn('src="/ablation/app.js"', html)
                self.assertIn('href="/ablation/"', html)
        with urlopen(self.url + "/ablation/app.js") as response:
            self.assertIn(b"fetch('/ablation' + path", response.read())
        self.assertEqual(self.request("/ablation/api/version"), (200, {"version": __version__}))
        status, experiment = self.request("/ablation/api/demo", {})
        self.assertEqual(status, 200)
        self.assertEqual(self.request("/ablation/api/experiments/" + experiment["id"])[0], 200)
        self.assertEqual(self.request("/ablation/api/demo", {}, {"Origin": "https://other.example"})[0], 403)
        self.assertEqual(self.request("/ablation-other/api/version")[0], 404)

    def test_gui_serves_bundled_theme_without_external_asset_requests(self):
        for asset, content_type in (("favicon.svg", "image/svg+xml"), ("voyage.css", "text/css"), ("theme.js", "javascript"), ("voyage-toolbar.js", "javascript"), ("messages.js", "javascript"), ("messages.css", "text/css"), ("run-results.js", "javascript"), ("bifrost-LICENSE.txt", "text/plain"), ("bifrost-NOTICE.txt", "text/plain")):
            with self.subTest(asset=asset), urlopen(self.url + "/" + asset) as response:
                self.assertEqual(response.status, 200)
                self.assertIn(content_type, response.headers["Content-Type"])
                self.assertGreater(len(response.read()), 100)
                self.assertIn("script-src 'self'", response.headers["Content-Security-Policy"])

    def test_experiment_poll_uses_persisted_summary_and_detects_external_writes(self):
        status, experiment = self.request("/ablation/api/demo", {})
        self.assertEqual(status, 200)
        eid, revision = experiment["id"], experiment["revision"]
        route = f"/api/experiments/{eid}"
        self.assertEqual(self.request("/api/experiments")[1]["experiments"][0]["revision"], revision)

        reopened = Workbench(self.temp.name)
        with patch.object(reopened.store, "load", side_effect=AssertionError("Experiment JSON should not be read")):
            self.assertEqual(reopened.list_experiments()[0]["revision"], revision)
        with patch.object(self.workbench.store, "load", side_effect=AssertionError("Experiment JSON should not be read")):
            self.assertEqual(self.request(f"{route}?revision={revision}"), (200, {"revision": revision}))

        with reopened.store.lock(eid):
            experiment["title"] = "Updated outside the GUI"
            reopened.store.save(experiment)
        self.assertEqual(self.request(f"{route}?revision={revision}"), (200, experiment))
        self.assertEqual(self.request("/api/experiments")[1]["experiments"][0]["title"], experiment["title"])

    def test_running_service_keeps_browser_assets_paired_with_loaded_api(self):
        from ablation_workbench.server import WEB
        with tempfile.TemporaryDirectory() as directory:
            web = Path(directory) / 'web'
            shutil.copytree(WEB, web)
            servers = []
            try:
                with patch('ablation_workbench.server.WEB', web):
                    first = make_server(self.workbench)
                    servers.append(first)
                    threading.Thread(target=first.serve_forever, daemon=True).start()
                    original = (web / 'app.js').read_bytes()
                    (web / 'app.js').write_bytes(b'// changed browser code')
                    for _ in range(2):
                        with urlopen(f'http://127.0.0.1:{first.server_port}/ablation/app.js') as response:
                            self.assertEqual(response.read(), original)
                    second = make_server(self.workbench)
                    servers.append(second)
                    threading.Thread(target=second.serve_forever, daemon=True).start()
                    with urlopen(f'http://127.0.0.1:{second.server_port}/ablation/app.js') as response:
                        self.assertEqual(response.read(), b'// changed browser code')
            finally:
                for server in servers:
                    close_jobs(server)
                    server.shutdown(); server.server_close()

    def test_demo_diff_review_reply_survives_service_restart(self):
        status, exp = self.request("/api/demo", {})
        self.assertEqual(status, 200)
        self.assertEqual(exp["runs"], [])
        eid = exp["id"]
        candidate = exp["candidates"][-1]["id"]
        status, diff = self.request(f"/api/experiments/{eid}/diff?candidate={candidate}&artifact=prompt")
        self.assertEqual(status, 200)
        row = next(r for r in diff["rows"] if r["kind"] != "equal")
        review = {"id": "review_test", "revision": exp["revision"], "base": "baseline", "candidate": candidate,
                  "scenario": "original", "intent": "comment", "summary": "Explain the authority rule.",
                  "comments": [{"artifact": "prompt", **{k: row[k] for k in ("old_line", "new_line", "before", "after")}, "text": "Why is this change needed?"}]}
        status, submitted = self.request(f"/api/experiments/{eid}/reviews", review)
        self.assertEqual(status, 200, submitted)
        status, same = self.request(f"/api/experiments/{eid}/reviews", review)
        self.assertEqual(status, 200, same)
        self.assertEqual(same["id"], submitted["id"])
        status, response = self.request(f"/api/experiments/{eid}/reviews/{submitted['id']}/replies", {"text": "The user's accepted format is the current requirement.", "comment_index": 0})
        self.assertEqual(status, 200, response)
        saved = Workbench(self.temp.name).get(eid)
        self.assertEqual(len(saved["reviews"]), 1)
        self.assertEqual(len(saved["reviews"][0]["replies"]), 1)
        self.assertEqual(saved["candidates"], exp["candidates"])
        self.assertEqual(saved["runs"], [])
        status, handoff = self.request(f"/api/experiments/{eid}/reviews/{submitted['id']}/text")
        self.assertEqual(status, 200)
        self.assertIn("Why is this change needed?", handoff["text"])

    def test_external_origin_and_missing_mutation_header_rejected(self):
        self.assertEqual(self.request("/api/demo", {}, {"Origin": "https://other.example"})[0], 403)
        self.assertEqual(self.request("/api/demo", {}, {"X-Ablation-Client": ""})[0], 403)
        self.assertEqual(self.request("/api/experiments", headers={"Host": "other.example"})[0], 403)
        self.assertEqual(self.workbench.list_experiments(), [])

    def test_update_endpoints_do_not_fetch_or_block_on_workspace_activity(self):
        with patch("ablation_workbench.updates.urlopen") as fetch:
            self.assertEqual(self.request("/api/version"), (200, {"version": __version__}))
            status, result = self.request("/api/update")
            self.assertEqual(status, 200)
            self.assertEqual(result["current"], __version__)
            fetch.assert_not_called()

    def test_sse_sends_update_hint_and_closes_on_shutdown(self):
        with urlopen(self.url + "/ablation/api/events", timeout=3) as response:
            self.assertIn("text/event-stream", response.headers["Content-Type"])
            self.assertEqual(response.readline(), b"retry: 1000\n")
            self.assertEqual(response.readline(), b"\n")
            self.server.update_events.publish()
            self.assertEqual(json.loads(response.readline().decode().removeprefix("data: ")), {"type": "update_available"})
            self.assertEqual(response.readline(), b"\n")
            self.assertEqual(self.request("/api/version")[0], 200)
            self.server.update_events.close()
            self.assertEqual(response.read(), b"")
        self.assertEqual(self.request("/api/events", headers={"Origin": "https://other.example"})[0], 403)

    def test_gui_cannot_import_arbitrary_files(self):
        status, result = self.request("/api/import", {"source": {"kind": "request", "path": "/etc/passwd"}})
        self.assertEqual(status, 400)
        self.assertIn("paths", result["error"]["message"])

    def test_gui_import_uses_selected_source_mapping_and_preserves_evidence(self):
        Path(self.temp.name, "config.json").write_text(json.dumps({"profiles": {"archive": {
            "source_request_pointer": "/payload/sent", "source_response_pointer": "/payload/received"
        }}}))
        request = {"model": "fixture", "input": "Example", "stream": False, "temperature": 0}
        raw = {"payload": {"sent": request, "received": {"output": []}}, "record": "sample-42"}
        status, exp = self.request("/api/import", {"source": {"kind": "log", "profile": "archive", "data": raw}})
        self.assertEqual(status, 200, exp)
        self.assertEqual(exp["source"]["kind"], "log")
        self.assertEqual(exp["source"]["fidelity"], "reconstructed")
        self.assertEqual(exp["source"]["evidence"], raw)
        self.assertEqual(exp["baseline"]["request"], request)
        self.assertEqual(exp["baseline"]["response"], {"output": []})
        _, config = self.request("/api/config")
        self.assertEqual(config["profiles"]["archive"]["source_request_pointer"], "/payload/sent")

    def test_export_import_keeps_evidence_and_mints_new_id(self):
        _, exp = self.request("/api/demo", {})
        _, bundle = self.request(f"/api/experiments/{exp['id']}/export")
        status, imported = self.request("/api/import-bundle", bundle)
        self.assertEqual(status, 200, imported)
        self.assertNotEqual(imported["id"], exp["id"])
        self.assertEqual(imported["baseline"], exp["baseline"])

    def test_config_exposes_only_environment_references(self):
        Path(self.temp.name, "config.json").write_text(json.dumps({"profiles": {"test": {"base_url": "http://localhost:1234", "api_key_env": "TEST_KEY", "api_key": "do-not-display"}}, "agent": {"backend": "command", "command": ["private"]}}))
        _, config = self.request("/api/config")
        self.assertNotIn("do-not-display", json.dumps(config))
        self.assertNotIn("command", config["agent"])
        self.assertEqual(config["agent"]["configured"], True)

    def test_replay_transport_failure_is_not_job_completion(self):
        _, exp = self.request("/api/demo", {})
        for run_status, expected in (("error", "failed"), ("completed", "completed")):
            result = {**exp, "runs": [{"id": "run_fixture", "status": run_status, "passed": False}]}
            with patch.object(self.workbench, "run", return_value=result):
                status, job = self.request(f"/api/experiments/{exp['id']}/run",
                                           {"candidates": ["baseline"], "scenarios": ["original"], "profile": "fixture"})
                self.assertEqual(status, 200, job)
                finished = self.wait_job(job["id"])
            self.assertEqual(finished["status"], expected)
            self.assertEqual(finished["run_ids"], ["run_fixture"])
            self.assertEqual(finished["summary"]["errors"], int(run_status == "error"))

    def test_closing_gui_preserves_external_jobs_and_cancels_owned_jobs(self):
        Path(self.temp.name, "config.json").write_text(json.dumps({"agent": {
            "backend": "command", "command": [sys.executable, "-c", "import time; time.sleep(20)"]}}))
        _, external_exp = self.request("/api/demo", {})
        external_review = self.workbench.submit_review(external_exp["id"], {"summary": "External request"})
        external_runner = AgentRunner(self.workbench)
        external_job = external_runner.start(external_exp["id"], external_review["id"])
        try:
            # Idempotent redispatch does not transfer ownership to this GUI.
            status, same_job = self.request(f"/api/experiments/{external_exp['id']}/reviews/{external_review['id']}/dispatch", {})
            self.assertEqual(status, 200, same_job)
            self.assertNotIn(external_job["id"], self.server.owned_agent_jobs)
            _, owned_exp = self.request("/api/demo", {})
            owned_review = self.workbench.submit_review(owned_exp["id"], {"summary": "GUI request"})
            status, owned_job = self.request(f"/api/experiments/{owned_exp['id']}/reviews/{owned_review['id']}/dispatch", {})
            self.assertEqual(status, 200, owned_job)
            self.assertIn(owned_job["id"], self.server.owned_agent_jobs)
            close_jobs(self.server)
            self.assertEqual(self.wait_job(owned_job["id"])["status"], "cancelled")
            self.assertIn(external_runner.status(external_job["id"])["status"], ACTIVE)
        finally:
            external_runner.cancel(external_job["id"])
            self.wait_job(external_job["id"])

    def test_poll_recovers_replay_owner_that_died_after_gui_started(self):
        child = subprocess.Popen([sys.executable, "-c", "pass"])
        child.wait()
        save_json(self.server.replay_jobs.directory / "replay_external.json",
                  {"id": "replay_external", "kind": "replay", "status": "running", "pid": child.pid})
        _, response = self.request("/api/jobs")
        self.assertEqual(response["jobs"][0]["status"], "interrupted")

    def test_queued_replay_already_blocks_installation_upgrade(self):
        _, exp = self.request("/api/demo", {})
        queued_threads = []
        with patch("ablation_workbench.server.threading.Thread.start", lambda thread: queued_threads.append(thread)):
            job = self.server.replay_jobs.start(exp["id"], {
                "candidates": ["baseline"], "scenarios": ["original"], "profile": "fixture"})
        try:
            with self.assertRaisesRegex(RuntimeError, "active jobs"):
                installation_upgrade()
        finally:
            with patch.object(self.workbench, "run", return_value=exp):
                queued_threads[0].run()
        self.assertEqual(self.wait_job(job["id"])["status"], "completed")
        with installation_upgrade():
            pass

    def test_contract_health_gateway_mount_host_csp_and_summary(self):
        expected_health = {
            "status": "ok",
            "tool": "ablation",
            "version": __version__,
            "base_path": "/_m/ablation/ablation/",
            "capabilities": ["web", "summary", "labels", "deep_link"],
        }
        for route in ("/health", "/ablation/health", "/_m/ablation/health", "/_m/ablation/ablation/health"):
            self.assertEqual(self.request(route), (200, expected_health))

        # Loopback Host/Origin on arbitrary port (e.g. Docket gateway :17850) allowed; CSP allows loopback frame-ancestors
        for host_hdr in ("127.0.0.1:17850", "localhost:17850"):
            status, payload = self.request(
                "/_m/ablation/api/version",
                headers={"Host": host_hdr, "Origin": f"http://{host_hdr}"},
            )
            self.assertEqual((status, payload), (200, {"version": __version__}))

        for entry in ("/_m/ablation", "/_m/ablation/", "/_m/ablation/ablation", "/_m/ablation/ablation/"):
            with urlopen(self.url + entry + "?experiment=saved&run=run_1") as response:
                self.assertEqual(response.url, self.url + "/_m/ablation/ablation/?experiment=saved&run=run_1")
                self.assertIn(
                    "frame-ancestors 'self' http://127.0.0.1:* http://localhost:*",
                    response.headers["Content-Security-Policy"],
                )
                html = response.read().decode()
                self.assertIn('src="/_m/ablation/ablation/app.js"', html)
                self.assertIn('href="/_m/ablation/ablation/"', html)

        with urlopen(self.url + "/_m/ablation/ablation/app.js") as response:
            js = response.read().decode()
            self.assertIn("params.get('run')", js)

        exp1 = self.workbench.import_source(
            {"kind": "request", "data": {"model": "fixture", "input": "One"}},
            title="Case A experiment",
            labels={"case_id": "case_a", "ticket": "NA-10"},
        )
        with self.workbench.store.lock(exp1["id"]):
            loaded = self.workbench.store.load(exp1["id"])
            loaded["runs"].append({"id": "run_ok", "status": "completed", "passed": True, "created_at": loaded["created_at"]})
            loaded["runs"].append({"id": "run_fail", "status": "completed", "passed": False, "created_at": loaded["created_at"]})
            self.workbench.store.save(loaded)
        exp2 = self.workbench.import_source(
            {"kind": "request", "data": {"model": "fixture", "input": "Two"}},
            title="Case B experiment",
            labels={"case_id": "case_b", "ticket": "NA-20"},
        )

        for summary_route in ("/api/summary", "/ablation/api/summary", "/_m/ablation/api/summary"):
            status, body = self.request(summary_route + "?case_id=case_a&ticket=&experiment=")
            self.assertEqual(status, 200)
            self.assertEqual(len(body["summaries"]), 1)
            card = body["summaries"][0]
            self.assertEqual(card["id"], exp1["id"])
            self.assertEqual(card["tool"], "ablation")
            self.assertEqual(card["kind"], "ablation")
            self.assertEqual(card["title"], "Case A experiment")
            self.assertEqual(card["status"], "warn")
            self.assertEqual(card["metrics"], {"candidates": 1, "runs": 2, "passed_runs": 1})
            self.assertEqual(card["labels"], {"case_id": "case_a", "ticket": "NA-10"})
            self.assertEqual(card["deep_link"], f"/_m/ablation/ablation/?experiment={exp1['id']}")
            self.assertTrue(card["updated_at"])

        status, by_ticket = self.request("/api/summary?ticket=NA-20")
        self.assertEqual(status, 200)
        self.assertEqual([item["id"] for item in by_ticket["summaries"]], [exp2["id"]])
        self.assertEqual(by_ticket["summaries"][0]["status"], "idle")

        status, by_exp = self.request(f"/api/summary?experiment={exp1['id']}")
        self.assertEqual(status, 200)
        self.assertEqual([item["id"] for item in by_exp["summaries"]], [exp1["id"]])


if __name__ == "__main__": unittest.main()
