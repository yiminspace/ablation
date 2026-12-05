from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import sys
import time
from urllib.parse import urlparse

from . import __version__
from .engine import Workbench
from .models import parse_label_pairs


def default_workspace():
    return Path(os.environ.get("ABLATION_WORKSPACE", Path.home() / ".local/share/ablation"))


def read_json(path):
    return json.loads(sys.stdin.read() if path == "-" else Path(path).expanduser().read_text(encoding="utf-8"))


def emit(value):
    print(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False))


def config_path(workspace):
    return Path(workspace) / "config.json"


def read_config(workspace):
    path = config_path(workspace)
    return json.loads(path.read_text()) if path.exists() else {"schema_version": 1, "profiles": {}}


def save_config(workspace, data):
    from .runner import workspace_lock
    path = config_path(workspace)
    path.parent.mkdir(parents=True, exist_ok=True)
    with workspace_lock(Path(workspace)):
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
        tmp.chmod(0o600)
        tmp.replace(path)


def configure_profile(args, workspace):
    config = read_config(workspace)
    profiles = config.setdefault("profiles", {})
    if getattr(args, "delete", False):
        if args.name not in profiles:
            raise FileNotFoundError(f"Unknown profile: {args.name}")
        del profiles[args.name]
        save_config(workspace, config)
        return {"deleted": args.name, "config": str(config_path(workspace)), "remaining": len(profiles)}
    profile = {}
    for key in ("base_url", "source_base_url", "source_path", "source_request_pointer", "source_response_pointer", "api_key_env", "token_env", "source_user_env", "source_password_env"):
        value = getattr(args, key, None)
        if value is None:
            continue
        if key.endswith("_env") and not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", value):
            raise ValueError(f"{key} must be an environment variable name, not a secret value")
        if key.endswith("url"):
            url = urlparse(value)
            if url.scheme not in ("http", "https") or not url.hostname or url.username or url.password or url.query or url.fragment:
                raise ValueError(f"{key} must be an HTTP(S) URL without credentials, query or fragment")
        profile[key] = value
    if args.source_fields_json is not None:
        profile["source_fields"] = json.loads(args.source_fields_json)
    if args.observers_json is not None:
        profile["observers"] = read_json(args.observers_json)
    if not profile:
        if args.name == "list":
            return {"profiles": sorted(profiles.keys()), "count": len(profiles), "config": str(config_path(workspace))}
        if args.name in profiles:
            return {"profile": args.name, "config": str(config_path(workspace)), "settings": profiles[args.name]}
        raise ValueError("Provide at least one setting to create a profile, or use 'ablation config profiles' to list profiles")
    from .observation import validate_observers
    validate_observers(profile.get("observers", []))
    profiles.setdefault(args.name, {}).update(profile)
    from .sources import validate_source_profile
    validate_source_profile(profiles[args.name])
    validate_observers(profiles[args.name].get("observers", []))
    save_config(workspace, config)
    return {"profile": args.name, "config": str(config_path(workspace)), "settings": profiles[args.name]}


def manage_profiles(args, workspace):
    config = read_config(workspace)
    profiles = config.setdefault("profiles", {})
    if getattr(args, "prune_empty", False):
        removed = [name for name, value in list(profiles.items()) if not isinstance(value, dict) or not value]
        for name in removed:
            del profiles[name]
        if removed:
            save_config(workspace, config)
        return {"pruned": sorted(removed), "remaining": len(profiles), "config": str(config_path(workspace))}
    if getattr(args, "delete", None):
        removed = []
        for name in args.delete:
            if name not in profiles:
                raise FileNotFoundError(f"Unknown profile: {name}")
            del profiles[name]
            removed.append(name)
        save_config(workspace, config)
        return {"deleted": removed, "remaining": len(profiles), "config": str(config_path(workspace))}
    return {
        "count": len(profiles),
        "config": str(config_path(workspace)),
        "profiles": {
            name: {k: v for k, v in value.items() if k in ("base_url", "source_base_url", "api_key_env", "token_env")}
            for name, value in sorted(profiles.items())
            if isinstance(value, dict)
        },
    }


def configure_llm(args, workspace):
    from .translation import llm_config
    if getattr(args, "inherit_default", False):
        default_ws = default_workspace().expanduser().resolve()
        current_ws = Path(workspace).expanduser().resolve()
        if default_ws == current_ws:
            raise ValueError("Current workspace is already the default workspace")
        default_cfg = read_config(default_ws)
        raw = default_cfg.get("llm")
        if not isinstance(raw, dict):
            raise ValueError(f"No LLM config found in default workspace: {default_ws}")
        settings = llm_config({"llm": raw})
        config = read_config(workspace)
        config["llm"] = settings
        save_config(workspace, config)
        return {"config": str(config_path(workspace)), "inherited_from": str(default_ws), "llm": settings}
    if not args.base_url or not args.model:
        raise ValueError("--base-url and --model are required unless --inherit-default is set")
    settings = {"base_url": args.base_url, "model": args.model, "api": args.api,
                "timeout_seconds": args.timeout, "thinking": args.thinking, "bifrost": args.bifrost}
    if args.credential_command_json:
        settings.update(auth="command", credential_command=json.loads(args.credential_command_json))
    elif args.no_auth:
        settings["auth"] = "none"
    else:
        settings.update(auth="env", api_key_env=args.api_key_env or "ABLATION_LLM_API_KEY")
    llm_config({"llm": settings})
    config = read_config(workspace)
    config["llm"] = settings
    save_config(workspace, config)
    return {"config": str(config_path(workspace)), "llm": settings}


def parser():
    p = argparse.ArgumentParser(prog="ablation", description="Local prompt experiments, replay, diffs and review.")
    p.add_argument("--version", action="version", version=__version__)
    p.add_argument("--workspace", type=Path, default=default_workspace())
    sub = p.add_subparsers(dest="command", required=True)
    sub.add_parser("init", help="Create a local workspace with credential references only")
    imp = sub.add_parser("import", help="Import request, log or capture JSON from a file or configured source")
    imp.add_argument("source", help="JSON path, '-' for stdin, same-origin JSON URL, or configured source reference")
    imp.add_argument("--format", choices=["request", "log", "capture"], default="request")
    imp.add_argument("--ref", action="store_true", help="Treat source as an identifier expanded through the profile's source_path")
    imp.add_argument("--profile", default="")
    imp.add_argument("--title", default="")
    imp.add_argument("--response", help="Optional original response JSON")
    imp.add_argument("--label", action="append", dest="labels", default=[], metavar="KEY=VALUE", help="Context label KEY=VALUE (repeatable)")
    lst = sub.add_parser("list")
    lst.add_argument("--label", action="append", dest="labels", default=[], metavar="KEY=VALUE", help="Filter experiments matching all KEY=VALUE labels")
    lbl = sub.add_parser("label", help="Set or update KEY=VALUE labels on an experiment")
    lbl.add_argument("experiment")
    lbl.add_argument("pairs", nargs="*", metavar="KEY=VALUE", help="KEY=VALUE labels")
    lbl.add_argument("--label", action="append", dest="flag_pairs", default=[], metavar="KEY=VALUE", help="KEY=VALUE label")
    show = sub.add_parser("show", help="Show an experiment (full JSON by default, or a lightweight view)")
    show.add_argument("experiment")
    show_view = show.add_mutually_exclusive_group()
    show_view.add_argument("--summary", action="store_true", help="Compact summary with candidate/scenario matrix, pass rates, tool calls, and evidence URLs")
    show_view.add_argument("--runs", action="store_true", help="Lightweight run records without heavy request/response payloads")
    show_view.add_argument("--candidates", action="store_true", help="Candidate IDs, labels, rationale, and prompt files")
    show_view.add_argument("--compact", action="store_true", help="Full metadata with slim runs (omits large request/response bodies)")
    demo = sub.add_parser("demo", help="Create a synthetic walkthrough, with no model requests")
    demo.add_argument("--open", action="store_true")
    gui = sub.add_parser("gui", help="Serve the local review workspace (reuses an already running server for the same workspace)")
    gui.add_argument("experiment", nargs="?")
    gui.add_argument("--port", type=int, help="Bind this port (default: 8766, then the next free port; 0: random)")
    gui.add_argument("--no-open", action="store_true")
    gui.add_argument("--no-reuse", action="store_true", help="Start a new GUI server instead of reusing an active one for this workspace")
    candidate = sub.add_parser("candidate", help="Create an immutable candidate")
    candidate.add_argument("experiment"); candidate.add_argument("--label", required=True)
    candidate.add_argument("--patch", required=True, help="JSON Patch file or '-' for stdin")
    rationale = candidate.add_mutually_exclusive_group(required=True)
    rationale.add_argument("--rationale", help="Why the change helps, then verified source location and impact; supports GitHub Markdown links")
    rationale.add_argument("--rationale-file", type=Path, help="UTF-8 file containing the same explanation, including newlines and source links")
    candidate.add_argument("--parent", default="baseline")
    candidate.add_argument("--prompt-files", help="JSON list of repository-relative path and before/after text")
    groups = sub.add_parser("change-groups", help="Set review annotations without changing requests or replay evidence")
    groups.add_argument("experiment"); groups.add_argument("--candidate", required=True)
    groups.add_argument("--file", required=True, help="JSON requirement groups with Chinese reasons and GitHub source links")
    scenario = sub.add_parser("scenario", help="Create an immutable test input and explicit checks")
    scenario.add_argument("experiment"); scenario.add_argument("--label", required=True)
    scenario.add_argument("--patch", required=True); scenario.add_argument("--description", required=True)
    scenario.add_argument("--origin", choices=["synthetic", "source", "real", "derived"], default="synthetic")
    scenario.add_argument("--checks", help="JSON assertions file")
    run = sub.add_parser("run", help="Replay explicit candidate/scenario pairs; returned tools are not executed")
    run.add_argument("experiment"); run.add_argument("--candidate", action="append", dest="candidates", required=True)
    run.add_argument("--scenario", action="append", dest="scenarios", default=None)
    run.add_argument("--repeats", type=int, default=1); run.add_argument("--profile", required=True)
    follow = sub.add_parser("continue", help="Continue a recorded tool call using explicitly supplied runtime context; tools are not executed")
    follow.add_argument("experiment"); follow.add_argument("parent_run")
    follow.add_argument("--tool-results", required=True, help="JSON list of call_id/output pairs")
    follow.add_argument("--context-patch", required=True, help="JSON Patch for loaded instructions/tools, separate from candidate changes")
    follow.add_argument("--rationale", required=True, help="Failure diagnosis and provenance of runtime context")
    follow.add_argument("--checks", help="Explicit next-round assertions; omitted inherits the parent's checks")
    follow.add_argument("--profile", default="", help="Defaults to the parent's inference profile")
    diff = sub.add_parser("diff")
    diff.add_argument("experiment"); diff.add_argument("--base", default="baseline")
    diff.add_argument("--candidate", default="baseline"); diff.add_argument("--scenario", default="original")
    diff.add_argument("--artifact", choices=["changes", "prompt", "input", "request", "response", "checks", "source", "prompt-files"], default="request")
    review = sub.add_parser("review"); rs = review.add_subparsers(dest="review_action", required=True)
    submit = rs.add_parser("submit"); submit.add_argument("experiment"); submit.add_argument("--file", required=True)
    text = rs.add_parser("text"); text.add_argument("experiment"); text.add_argument("review")
    reply = rs.add_parser("reply"); reply.add_argument("experiment"); reply.add_argument("review")
    reply.add_argument("--text"); reply.add_argument("--file"); reply.add_argument("--comment-index", type=int)
    reply.add_argument("--author", default="agent")
    dispatch = rs.add_parser("dispatch", help="Run configured Agent and wait for completion")
    dispatch.add_argument("experiment"); dispatch.add_argument("review")
    export = sub.add_parser("export"); export.add_argument("experiment"); export.add_argument("--out", required=True)
    bundle = sub.add_parser("import-bundle"); bundle.add_argument("path")
    config = sub.add_parser("config"); cs = config.add_subparsers(dest="config_action", required=True)
    cs.add_parser("show")
    llm = cs.add_parser("llm", help="Configure the translation LLM source independently of replay")
    llm.add_argument("--base-url", help="OpenAI-compatible API base, including its version path")
    llm.add_argument("--model")
    llm.add_argument("--inherit-default", action="store_true", help="Copy translation LLM config from the default public workspace")
    llm.add_argument("--api", choices=["chat", "responses"], default="chat")
    credentials = llm.add_mutually_exclusive_group()
    credentials.add_argument("--api-key-env", help="Credential environment variable (default: ABLATION_LLM_API_KEY)")
    credentials.add_argument("--credential-command-json", help="Trusted local argv array printing a fresh credential")
    credentials.add_argument("--no-auth", action="store_true")
    llm.add_argument("--timeout", type=int, default=120)
    llm.add_argument("--thinking", choices=["default", "disabled"], default="default")
    llm.add_argument("--bifrost", action="store_true")
    profile = cs.add_parser("profile", help="Create, update, inspect, or delete a named profile")
    profile.add_argument("name")
    profile.add_argument("--delete", action="store_true", help="Delete this profile")
    for flag in ("base-url", "source-base-url", "source-path", "source-request-pointer", "source-response-pointer", "api-key-env", "token-env", "source-user-env", "source-password-env"):
        profile.add_argument("--" + flag)
    profile.add_argument("--observers-json", help="JSON file containing optional tracking headers and external evidence observers")
    profile.add_argument("--source-fields-json", help="JSON object mapping top-level request field names to source JSON Pointers")
    profiles_cmd = cs.add_parser("profiles", help="List, delete, or prune configured profiles")
    profiles_cmd.add_argument("--delete", action="append", metavar="NAME", help="Delete one or more profiles by name")
    profiles_cmd.add_argument("--prune-empty", action="store_true", help="Remove empty/invalid profiles")
    agent = sub.add_parser("agent"); ats = agent.add_subparsers(dest="agent_action", required=True)
    ac = ats.add_parser("configure"); ac.add_argument("--backend", choices=["codex", "command"], default="codex")
    ac.add_argument("--cwd", type=Path); ac.add_argument("--command-json", help="JSON argv array for custom command; reads task from stdin")
    ac.add_argument("--timeout", type=int, default=600)
    status = ats.add_parser("status"); status.add_argument("job", nargs="?")
    cancel = ats.add_parser("cancel"); cancel.add_argument("job")
    check = sub.add_parser("update-check"); check.add_argument("--force", action="store_true")
    upgrade = sub.add_parser("upgrade"); upgrade.add_argument("--yes", action="store_true", help="Execute the displayed upgrade plan")
    sub.add_parser("changelog")
    return p


def main(argv=None):
    args = parser().parse_args(argv)
    try:
        workbench = Workbench(args.workspace)
        exit_code = 0
        cmd = args.command
        if cmd == "init":
            if not config_path(args.workspace).exists():
                save_config(args.workspace, {"schema_version": 1, "profiles": {}})
            result = {"workspace": str(args.workspace.resolve()), "config": str(config_path(args.workspace).resolve())}
        elif cmd == "import":
            source = {"kind": args.format, "profile": args.profile}
            if args.ref:
                source["ref"] = args.source
            elif args.source.startswith(("http://", "https://")):
                source["url"] = args.source
            elif args.source == "-" or Path(args.source).expanduser().is_file():
                source["data"] = read_json(args.source)
            else:
                from .sources import profile_for
                if not args.profile:
                    raise ValueError("Source file was not found; choose --profile with source_path and --ref for an identifier")
                _, configured = profile_for(workbench.store.config(), args.profile)
                if "{ref}" not in configured.get("source_path", ""):
                    raise ValueError("Source references require profile.source_path containing {ref}")
                if any(character in args.source for character in ("/", "\\", ":")) or args.source.startswith((".", "~")) or args.source.lower().endswith(".json"):
                    raise ValueError("Source may be a missing file path; use --ref to explicitly treat it as an identifier")
                source["ref"] = args.source
            if args.response:
                source["response"] = read_json(args.response)
            result = workbench.import_source(source, title=args.title, labels=parse_label_pairs(args.labels))
        elif cmd == "list":
            result = workbench.list_experiments(labels=parse_label_pairs(args.labels) if args.labels else None)
        elif cmd == "label":
            combined = [*(args.flag_pairs or []), *(args.pairs or [])]
            if not combined:
                raise ValueError("Provide at least one KEY=VALUE label")
            result = workbench.set_labels(args.experiment, parse_label_pairs(combined))
        elif cmd == "show":
            view = "summary" if args.summary else "runs" if args.runs else "candidates" if args.candidates else "compact" if args.compact else "full"
            result = workbench.show_view(args.experiment, view=view)
        elif cmd in ("demo", "gui"):
            from .server import serve
            if cmd == "demo":
                from .demo import create_demo
                result = create_demo(workbench)
                if args.open:
                    serve(workbench, experiment_id=result["id"])
                    return 0
            else:
                serve(workbench, experiment_id=args.experiment, port=args.port, open_browser=not args.no_open, reuse=not args.no_reuse)
                return 0
        elif cmd == "candidate":
            result = workbench.add_candidate(args.experiment, label=args.label, patch=read_json(args.patch), rationale=args.rationale_file.read_text(encoding="utf-8") if args.rationale_file else args.rationale, parent=args.parent,
                prompt_files=read_json(args.prompt_files) if args.prompt_files else None)
        elif cmd == "change-groups":
            result = workbench.set_change_groups(args.experiment, candidate=args.candidate, groups=read_json(args.file))
        elif cmd == "scenario":
            result = workbench.add_scenario(args.experiment, label=args.label, patch=read_json(args.patch), description=args.description, origin=args.origin, checks=read_json(args.checks) if args.checks else None)
        elif cmd == "run":
            previous_runs = len(workbench.get(args.experiment)["runs"])
            result = workbench.run(args.experiment, candidates=args.candidates, scenarios=args.scenarios or ["original"], repeats=args.repeats, profile=args.profile)
            produced = result["runs"][previous_runs:]
            if any(run["status"] in ("error", "failed") for run in produced): exit_code = 4
            elif any(run.get("passed") is False for run in produced): exit_code = 3
        elif cmd == "continue":
            result = workbench.continue_run(args.experiment, parent_run=args.parent_run,
                tool_results=read_json(args.tool_results), context_patch=read_json(args.context_patch),
                rationale=args.rationale, checks=read_json(args.checks) if args.checks else None, profile=args.profile)
            produced = result["runs"][-1:]
            if any(run["status"] in ("error", "failed") for run in produced): exit_code = 4
            elif any(run.get("passed") is False for run in produced): exit_code = 3
        elif cmd == "diff":
            result = workbench.compare(args.experiment, base=args.base, candidate=args.candidate, scenario=args.scenario, artifact=args.artifact)
        elif cmd == "review":
            if args.review_action == "submit": result = workbench.submit_review(args.experiment, read_json(args.file))
            elif args.review_action == "text":
                print(workbench.review_text(args.experiment, args.review)); return 0
            elif args.review_action == "reply":
                if bool(args.text) == bool(args.file): raise ValueError("Choose exactly one of --text or --file")
                text = args.text if args.text else (sys.stdin.read() if args.file == "-" else Path(args.file).read_text())
                result = workbench.reply(args.experiment, args.review, text=text, comment_index=args.comment_index, author=args.author)
            else:
                from .runner import AgentRunner
                runner = AgentRunner(workbench); result = runner.start(args.experiment, args.review)
                try:
                    while result["status"] in ("queued", "running", "cancelling"):
                        time.sleep(0.2); result = runner.status(result["id"])
                except KeyboardInterrupt:
                    runner.cancel(result["id"])
                    deadline = time.monotonic() + 5
                    while time.monotonic() < deadline and runner.status(result["id"])["status"] in ("queued", "running", "cancelling"):
                        time.sleep(0.1)
                    raise
                emit(result); return 0 if result["status"] == "completed" else 4
        elif cmd == "export": result = {"path": str(workbench.export_bundle(args.experiment, args.out))}
        elif cmd == "import-bundle": result = workbench.import_bundle(args.path)
        elif cmd == "config":
            if args.config_action == "show": result = read_config(args.workspace)
            elif args.config_action == "llm": result = configure_llm(args, args.workspace)
            elif args.config_action == "profiles": result = manage_profiles(args, args.workspace)
            else: result = configure_profile(args, args.workspace)
        elif cmd == "agent":
            from .runner import AgentRunner
            if args.agent_action == "configure":
                if not 1 <= args.timeout <= 7200: raise ValueError("timeout must be 1–7200 seconds")
                agent = {"backend": args.backend, "timeout_seconds": args.timeout}
                if args.cwd:
                    if not args.cwd.is_dir(): raise ValueError("Agent cwd must exist")
                    agent["cwd"] = str(args.cwd.resolve())
                if args.backend == "command":
                    command = json.loads(args.command_json or "null")
                    if not isinstance(command, list) or not command or not all(isinstance(x, str) and x for x in command):
                        raise ValueError("Custom backend requires --command-json '[\"executable\", ...]'")
                    agent["command"] = command
                config = read_config(args.workspace); config["agent"] = agent; save_config(args.workspace, config)
                result = {"agent": agent}
            else:
                runner = AgentRunner(workbench)
                result = runner.cancel(args.job) if args.agent_action == "cancel" else (runner.status(args.job) if args.job else runner.list_jobs())
        elif cmd == "update-check":
            from .updates import update_info
            result = update_info(args.workspace, force=args.force)
        elif cmd == "upgrade":
            from .updates import perform_upgrade, upgrade_plan
            result = perform_upgrade(args.workspace) if args.yes else upgrade_plan()
            if result.get("status") == "failed": exit_code = 4
        else:
            from .updates import changelog
            print(changelog()); return 0
        emit(result)
        return exit_code
    except KeyboardInterrupt:
        print("Cancelled. Completed experiment records are retained.", file=sys.stderr)
        return 130
    except (ValueError, FileNotFoundError, RuntimeError, OSError, KeyError) as exc:
        print(json.dumps({"error": {"code": "operation_failed", "message": str(exc)}}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
