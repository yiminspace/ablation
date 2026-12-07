from __future__ import annotations

import copy
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
import re
import subprocess
import tempfile
import threading
import tomllib
import unittest
from unittest.mock import patch
from urllib.request import urlopen

from ablation_workbench import cli, server
from ablation_workbench.demo import create_demo
from ablation_workbench.engine import ARTIFACTS, SCENARIO_ORIGINS, Workbench
from ablation_workbench.models import MAX_CALLS, MAX_REPEATS, digest, validate_checks


ROOT = Path(__file__).resolve().parents[1]


def _tracked_files() -> list[Path]:
    if (ROOT / ".git").exists():
        out = subprocess.check_output(["git", "ls-files"], cwd=ROOT, text=True)
        return [ROOT / rel for rel in out.splitlines() if rel]
    files: list[Path] = []
    for sub in ("src", "tests", "skills", "docs", "ui", "scripts"):
        base = ROOT / sub
        if base.is_dir():
            files.extend(p for p in base.rglob("*") if p.is_file())
    for name in ("README.md", "README.zh-CN.md", "CHANGELOG.md", "pyproject.toml", "hatch_build.py", "package.json"):
        p = ROOT / name
        if p.is_file():
            files.append(p)
    return files


class RepoInvariantTests(unittest.TestCase):
    def test_no_personal_paths_private_domains_or_raw_secrets_in_tracked_files(self):
        # Construct forbidden patterns dynamically so this file does not match itself.
        abs_home = re.compile(r"/(?:Us" + r"ers|ho" + r"me)/[A-Za-z0-9_.-]+")
        win_home = re.compile(r"[A-Za-z]:\\\\Us" + r"ers\\\\[A-Za-z0-9_.-]+")
        private_domain = re.compile(
            r"https?://[^\s)\"']*?\.(?:internal|corp|lan|localdomain)(?::\d+)?(?:/|\b)",
            re.I,
        )
        raw_secret = re.compile(r"\b(?:sk-[A-Za-z0-9]{20,}|ghp" + r"_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AK" + r"IA[0-9A-Z]{16})\b")

        violations: list[str] = []
        for path in _tracked_files():
            if not path.is_file() or path.suffix.lower() in {".png", ".jpg", ".ico", ".woff2"}:
                continue
            text = path.read_text(encoding="utf-8", errors="ignore")
            rel = path.relative_to(ROOT)
            for label, pat in (
                ("personal_home_path", abs_home),
                ("windows_home_path", win_home),
                ("private_domain", private_domain),
                ("raw_secret_prefix", raw_secret),
            ):
                match = pat.search(text)
                if match:
                    violations.append(f"{rel}: {label}: {match.group(0)}")
        self.assertEqual(violations, [])

    def test_pyproject_zero_runtime_dependencies_and_packaging_assets(self):
        data = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
        project = data["project"]
        self.assertEqual(project.get("dependencies"), [])
        self.assertEqual(project.get("requires-python"), ">=3.11")
        self.assertEqual(project.get("scripts", {}).get("ablation"), "ablation_workbench.cli:main")

        hook_src = (ROOT / "hatch_build.py").read_text(encoding="utf-8")
        self.assertIn("CHANGELOG.md", hook_src)
        self.assertIn("skills/ablation", hook_src)

        skill_root = ROOT / "skills" / "ablation"
        skill_md = skill_root / "SKILL.md"
        zh_md = skill_root / "references" / "zh.md"
        self.assertTrue(skill_md.is_file())
        self.assertTrue(zh_md.is_file())

        for doc in (skill_md, zh_md):
            text = doc.read_text(encoding="utf-8")
            fm = re.match(r"^---\n(.*?)\n---\n", text, re.S)
            self.assertIsNotNone(fm, f"Missing frontmatter in {doc}")
            self.assertIn("name: ablation", fm.group(1))
            self.assertRegex(fm.group(1), r"(?m)^description:\s*\S+")
            for target in re.findall(r"\[[^\]]+\]\(([^)]+)\)", text):
                if target.startswith(("http://", "https://", "#")):
                    continue
                resolved = (doc.parent / target.split("#", 1)[0]).resolve()
                self.assertTrue(resolved.exists(), f"Broken local link {target!r} in {doc}")

    def test_all_bundled_web_assets_are_served(self):
        web_dir = Path(server.WEB)
        disk_files = {p.name for p in web_dir.iterdir() if p.is_file()}
        self.assertEqual(set(server.WEB_ASSETS), disk_files)

        with tempfile.TemporaryDirectory() as td:
            httpd = server.make_server(Workbench(td))
            thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            try:
                base = f"http://127.0.0.1:{httpd.server_port}/ablation"
                for name in server.WEB_ASSETS:
                    with urlopen(f"{base}/{name}") as resp:
                        self.assertEqual(resp.status, 200)
                        self.assertEqual(resp.read(), (web_dir / name).read_bytes())
            finally:
                server.close_jobs(httpd)
                httpd.shutdown()
                httpd.server_close()

    def test_cli_engine_and_server_constants_stay_in_sync(self):
        subparsers = next(a for a in cli.parser()._actions if getattr(a, "dest", None) == "command").choices
        diff_artifact = next(a for a in subparsers["diff"]._actions if getattr(a, "dest", None) == "artifact")
        self.assertEqual(set(diff_artifact.choices), ARTIFACTS)

        scenario_origin = next(a for a in subparsers["scenario"]._actions if getattr(a, "dest", None) == "origin")
        self.assertEqual(tuple(scenario_origin.choices), SCENARIO_ORIGINS)

        self.assertTrue(set(cli.PROFILE_STR_FIELDS) <= set(server.PUBLIC_PROFILE_FIELDS))

        with tempfile.TemporaryDirectory() as td:
            wb = Workbench(td)
            exp = wb.import_source({"kind": "request", "data": {"model": "fixture", "input": "hi"}})
            jobs = server.ReplayJobs(wb)
            with self.assertRaisesRegex(ValueError, str(MAX_REPEATS)):
                jobs.start(exp["id"], {
                    "candidates": ["baseline"],
                    "scenarios": ["original"],
                    "repeats": MAX_REPEATS + 1,
                    "profile": "fixture",
                })
            extra_cands = [f"c{i}" for i in range(MAX_CALLS + 1)]
            with self.assertRaisesRegex(ValueError, str(MAX_CALLS)):
                jobs.start(exp["id"], {
                    "candidates": extra_cands,
                    "scenarios": ["original"],
                    "repeats": 1,
                    "profile": "fixture",
                })

    def test_unsupported_schema_versions_are_explicitly_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            wb = Workbench(td)
            exp = wb.import_source({"kind": "request", "data": {"model": "fixture", "input": "hi"}})
            exp_path = wb.store.experiment_path(exp["id"])
            bundle_path = wb.export_bundle(exp["id"], Path(td) / "bundle.json")
            valid_bundle = json.loads(bundle_path.read_text(encoding="utf-8"))

            for bad_version in (0, 2, "1", None):
                with self.subTest(bad_version=bad_version):
                    bad_exp = copy.deepcopy(exp)
                    bad_exp["schema_version"] = bad_version
                    exp_path.write_text(json.dumps(bad_exp), encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, "schema"):
                        wb.get(exp["id"])

                    bad_bundle = copy.deepcopy(valid_bundle)
                    bad_bundle["schema_version"] = bad_version
                    bad_bundle_path = Path(td) / f"bad-top-{bad_version}.json"
                    bad_bundle_path.write_text(json.dumps(bad_bundle), encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, "bundle"):
                        wb.import_bundle(bad_bundle_path)

                    bad_inner = copy.deepcopy(valid_bundle)
                    bad_inner["experiment"]["schema_version"] = bad_version
                    bad_inner_path = Path(td) / f"bad-inner-{bad_version}.json"
                    bad_inner_path.write_text(json.dumps(bad_inner), encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, "schema"):
                        wb.import_bundle(bad_inner_path)

                    (Path(td) / "config.json").write_text(
                        json.dumps({"schema_version": bad_version, "profiles": {}}),
                        encoding="utf-8",
                    )
                    with self.assertRaisesRegex(ValueError, "schema"):
                        wb.store.config()

    def test_legacy_v1_experiment_fixture_remains_compatible(self):
        request = {"model": "fixture-model", "instructions": "Keep exact format.", "input": "Ping"}
        legacy = {
            "schema_version": 1,
            "id": "exp_legacy_v1",
            "title": "Legacy v1 fixture",
            "created_at": "2026-01-01T00:00:00.000+00:00",
            "revision": 2,
            "source": {
                "kind": "request",
                "ref": "legacy.json",
                "fidelity": "provided",
                "notes": [],
                "evidence": copy.deepcopy(request),
            },
            "baseline": {
                "request": copy.deepcopy(request),
                "response": None,
                "hash": digest(request),
                "api_kind": "responses",
            },
            "candidates": [
                {
                    "id": "baseline",
                    "label": "Baseline",
                    "parent": None,
                    "patch": [],
                    "rationale": "Original baseline.",
                    "created_at": "2026-01-01T00:00:00.000+00:00",
                },
                {
                    "id": "candidate_old",
                    "label": "Legacy candidate",
                    "parent": "baseline",
                    "patch": [{"op": "replace", "path": "/instructions", "value": "Updated."}],
                    "rationale": "Legacy patch.",
                    "created_at": "2026-01-01T00:01:00.000+00:00",
                },
            ],
            "scenarios": [
                {
                    "id": "original",
                    "label": "Original input",
                    "origin": "source",
                    "description": "Original.",
                    "patch": [],
                    "checks": [],
                    "created_at": "2026-01-01T00:00:00.000+00:00",
                },
            ],
            "runs": [
                {
                    "id": "run_legacy",
                    "candidate": "candidate_old",
                    "scenario": "original",
                    "repeat": 1,
                    "status": "completed",
                    "request": {**request, "instructions": "Updated."},
                    "response": {"output": [{"type": "message", "content": [{"type": "output_text", "text": "ok"}]}]},
                    "request_hash": digest({**request, "instructions": "Updated."}),
                    "checks": [],
                    "passed": None,
                    "created_at": "2026-01-01T00:02:00.000+00:00",
                    "elapsed_ms": 12,
                },
            ],
            "reviews": [],
        }

        with tempfile.TemporaryDirectory() as td:
            wb = Workbench(td)
            exp_path = wb.store.experiment_path("exp_legacy_v1")
            exp_path.parent.mkdir(parents=True, exist_ok=True)
            exp_path.write_text(json.dumps(legacy), encoding="utf-8")

            listed = wb.list_experiments()
            self.assertEqual([item["id"] for item in listed], ["exp_legacy_v1"])
            loaded = wb.get("exp_legacy_v1")
            self.assertEqual(loaded["labels"], {})
            slim = wb.get_slim("exp_legacy_v1")
            self.assertTrue(slim["slim"])
            summary = wb.show_view("exp_legacy_v1", view="summary")
            self.assertEqual(summary["run_count"], 1)
            diff = wb.compare("exp_legacy_v1", candidate="candidate_old", artifact="prompt")
            self.assertTrue(any(row["kind"] != "equal" for row in diff["rows"]))

            bundle_path = wb.export_bundle("exp_legacy_v1", Path(td) / "legacy-bundle.json")
            imported = wb.import_bundle(bundle_path)
            self.assertNotEqual(imported["id"], "exp_legacy_v1")
            self.assertEqual(imported["runs"][0]["id"], "run_legacy")

    def test_demo_is_offline_and_visibly_labelled_synthetic(self):
        with tempfile.TemporaryDirectory() as td, \
                patch("urllib.request.urlopen", side_effect=AssertionError("demo must stay offline")), \
                patch("subprocess.Popen", side_effect=AssertionError("demo must not spawn subprocesses")):
            exp = create_demo(Workbench(td))
        self.assertTrue(exp["source"].get("synthetic"))
        self.assertEqual(exp["source"].get("fidelity"), "synthetic")
        self.assertEqual(exp["runs"], [])
        self.assertTrue(all(sc["origin"] == "synthetic" for sc in exp["scenarios"]))

    def test_cli_exit_codes_for_success_invalid_failed_and_error(self):
        with tempfile.TemporaryDirectory() as td:
            ws = Path(td)
            req = ws / "req.json"
            req.write_text(json.dumps({"model": "fixture", "input": "hello"}), encoding="utf-8")
            (ws / "config.json").write_text(
                json.dumps({"schema_version": 1, "profiles": {"p": {"base_url": "http://127.0.0.1:1"}}}),
                encoding="utf-8",
            )
            with redirect_stdout(StringIO()) as out, redirect_stderr(StringIO()):
                rc = cli.main(["--workspace", td, "import", str(req)])
            self.assertEqual(rc, 0)
            eid = json.loads(out.getvalue())["id"]

            # Invalid CLI usage -> exit code 2
            with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
                rc_bad = cli.main(["--workspace", td, "run", eid, "--candidate", "missing", "--profile", "p"])
            self.assertEqual(rc_bad, 2)

            # Completed unscored run -> exit code 0
            with patch("ablation_workbench.engine.replay_request", return_value={"status": "completed", "response": {"output": []}, "elapsed_ms": 1}):
                with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
                    rc_ok = cli.main(["--workspace", td, "run", eid, "--candidate", "baseline", "--profile", "p"])
            self.assertEqual(rc_ok, 0)

            # Scenario with failing assertion -> exit code 3
            checks_file = ws / "checks.json"
            checks_file.write_text(json.dumps([{"kind": "text_contains", "value": "must-match"}]), encoding="utf-8")
            patch_file = ws / "empty.json"
            patch_file.write_text("[]", encoding="utf-8")
            with redirect_stdout(StringIO()) as out, redirect_stderr(StringIO()):
                cli.main(["--workspace", td, "scenario", eid, "--label", "s1", "--patch", str(patch_file), "--description", "Check", "--checks", str(checks_file)])
            sid = json.loads(out.getvalue())["scenarios"][-1]["id"]
            with patch("ablation_workbench.engine.replay_request", return_value={"status": "completed", "response": {"output_text": "nope", "output": []}, "elapsed_ms": 1}):
                with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
                    rc_fail = cli.main(["--workspace", td, "run", eid, "--candidate", "baseline", "--scenario", sid, "--profile", "p"])
            self.assertEqual(rc_fail, 3)

            # Transport/provider error -> exit code 4
            with patch("ablation_workbench.engine.replay_request", return_value={"status": "error", "error": "network failed", "response": None, "checks": [], "passed": None, "elapsed_ms": 1}):
                with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
                    rc_err = cli.main(["--workspace", td, "run", eid, "--candidate", "baseline", "--profile", "p"])
            self.assertEqual(rc_err, 4)

    def test_markdown_local_links_resolve(self):
        docs = [
            ROOT / "README.md",
            ROOT / "README.zh-CN.md",
            ROOT / "CONTRIBUTING.md",
            ROOT / "skills" / "ablation" / "SKILL.md",
            ROOT / "skills" / "ablation" / "references" / "zh.md",
        ]
        for doc in docs:
            self.assertTrue(doc.is_file(), f"Missing doc {doc}")
            text = doc.read_text(encoding="utf-8")
            for target in re.findall(r"\[[^\]]+\]\(([^)]+)\)", text):
                if target.startswith(("http://", "https://", "#")):
                    continue
                resolved = (doc.parent / target.split("#", 1)[0]).resolve()
                self.assertTrue(resolved.exists(), f"Dangling link {target!r} in {doc.relative_to(ROOT)}")

    def test_tool_checks_reject_whitespace_names_and_unfinished_bundle_checks(self):
        for bad_check in (
            {"kind": "tool_called", "name": ""},
            {"kind": "tool_called", "name": "   "},
            {"kind": "tool_argument_equals", "name": "   ", "pointer": "/a", "value": 1},
        ):
            with self.subTest(bad_check=bad_check), self.assertRaises(ValueError):
                validate_checks([bad_check])

        with tempfile.TemporaryDirectory() as td:
            ws = Path(td)
            (ws / "config.json").write_text(
                json.dumps({"schema_version": 1, "profiles": {"p": {"base_url": "http://127.0.0.1:1"}}}),
                encoding="utf-8",
            )
            wb = Workbench(ws)
            exp = wb.import_source({"kind": "request", "data": {"model": "fixture", "input": "ping"}})
            exp = wb.add_scenario(
                exp["id"],
                label="Check",
                patch=[],
                description="Check",
                checks=[{"kind": "tool_called", "name": "inspect"}],
            )
            sid = exp["scenarios"][-1]["id"]
            with patch(
                "ablation_workbench.engine.replay_request",
                return_value={"status": "error", "error": "network failed", "response": None, "elapsed_ms": 1},
            ):
                wb.run(exp["id"], candidates=["baseline"], scenarios=[sid], profile="p")
            bundle_path = wb.export_bundle(exp["id"], ws / "bundle.json")
            tampered = json.loads(bundle_path.read_text(encoding="utf-8"))
            tampered["experiment"]["runs"][0]["checks"] = [
                {"kind": "tool_called", "name": "inspect", "actual": ["inspect"], "passed": True}
            ]
            bad_bundle = ws / "tampered-unfinished.json"
            bad_bundle.write_text(json.dumps(tampered), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "unfinished or failed run"):
                wb.import_bundle(bad_bundle)


if __name__ == "__main__":
    unittest.main()
