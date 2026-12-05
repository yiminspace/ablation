from __future__ import annotations

import contextlib
import json
import os
import tempfile
import threading
from pathlib import Path
from typing import Any, Iterator

from .models import SCHEMA_VERSION, canonical, digest, validate_id

BLOB_THRESHOLD_BYTES = 4096
BLOB_REF_KEY = "$blob"

_locks: dict[str, threading.RLock] = {}
_locks_guard = threading.Lock()


def load_json(path: str | Path) -> Any:
    path = Path(path)
    return json.loads(path.read_text(encoding="utf-8"))


def atomic_json(path: Path, value: Any) -> None:
    encoded = json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False).encode()
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=".ablation-", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


class Store:
    def __init__(self, workspace: str | Path):
        self.workspace = Path(workspace).expanduser().resolve()
        self.workspace.mkdir(parents=True, exist_ok=True)
        self.root = self.workspace / "experiments"
        self.root.mkdir(exist_ok=True)
        if self.root.is_symlink():
            raise ValueError("Experiment storage cannot be a symbolic link")

    def experiment_path(self, experiment_id: str) -> Path:
        path = self.root / validate_id(experiment_id) / "experiment.json"
        if not path.resolve().is_relative_to(self.root.resolve()) or path.parent.is_symlink() or path.is_symlink():
            raise ValueError("Experiment path escapes workspace")
        return path

    @contextlib.contextmanager
    def lock(self, experiment_id: str, *, purpose: str = "write", blocking: bool = True) -> Iterator[None]:
        path = self.experiment_path(experiment_id)
        path.parent.mkdir(exist_ok=True)
        lock_path = path.parent / f".{purpose}.lock"
        if lock_path.is_symlink():
            raise ValueError("Lock path cannot be a symbolic link")
        with _locks_guard:
            thread_lock = _locks.setdefault(str(lock_path), threading.RLock())
        acquired = thread_lock.acquire(blocking=blocking)
        if not acquired:
            raise RuntimeError("An operation is already active for this experiment")
        try:
            with lock_path.open("a+b") as stream:
                if os.name == "nt":
                    import msvcrt
                    if stream.tell() == 0:
                        stream.write(b"0")
                        stream.flush()
                    stream.seek(0)
                    mode = msvcrt.LK_LOCK if blocking else msvcrt.LK_NBLCK
                    try:
                        msvcrt.locking(stream.fileno(), mode, 1)
                    except OSError as error:
                        raise RuntimeError("An operation is already active for this experiment") from error
                    try:
                        yield
                    finally:
                        stream.seek(0)
                        msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    import fcntl
                    try:
                        fcntl.flock(stream.fileno(), fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
                    except BlockingIOError as error:
                        raise RuntimeError("An operation is already active for this experiment") from error
                    try:
                        yield
                    finally:
                        fcntl.flock(stream.fileno(), fcntl.LOCK_UN)
        finally:
            thread_lock.release()

    def blob_path(self, experiment_id: str, blob_hash: str) -> Path:
        if not isinstance(blob_hash, str) or not blob_hash or any(c not in "0123456789abcdef" for c in blob_hash) or len(blob_hash) > 128:
            raise ValueError("Invalid blob hash")
        exp_dir = self.experiment_path(experiment_id).parent
        blobs_dir = exp_dir / "blobs"
        path = blobs_dir / f"{blob_hash}.json"
        if (blobs_dir.is_symlink() or path.is_symlink()
                or not path.resolve().is_relative_to(exp_dir.resolve())):
            raise ValueError("Blob path escapes experiment directory")
        return path

    def write_blob(self, experiment_id: str, value: Any, blob_hash: str | None = None) -> str:
        key = blob_hash or digest(value)
        path = self.blob_path(experiment_id, key)
        if not path.exists():
            atomic_json(path, value)
        return key

    def read_blob(self, experiment_id: str, blob_hash: str) -> Any:
        return load_json(self.blob_path(experiment_id, blob_hash))

    def load_raw(self, experiment_id: str) -> dict:
        data = load_json(self.experiment_path(experiment_id))
        if not isinstance(data, dict) or data.get("schema_version") != SCHEMA_VERSION:
            raise ValueError("Unsupported experiment schema version")
        return data

    def hydrate_run(self, experiment_id: str, run: dict) -> dict:
        req = run.get("request")
        if isinstance(req, dict) and set(req.keys()) == {BLOB_REF_KEY} and isinstance(req[BLOB_REF_KEY], str):
            run = dict(run)
            run["request"] = self.read_blob(experiment_id, req[BLOB_REF_KEY])
        return run

    def load(self, experiment_id: str) -> dict:
        data = self.load_raw(experiment_id)
        runs = data.get("runs")
        if isinstance(runs, list):
            cache: dict[str, Any] = {}
            hydrated = []
            changed = False
            for run in runs:
                req = run.get("request") if isinstance(run, dict) else None
                if isinstance(req, dict) and set(req.keys()) == {BLOB_REF_KEY} and isinstance(req[BLOB_REF_KEY], str):
                    blob_hash = req[BLOB_REF_KEY]
                    if blob_hash not in cache:
                        cache[blob_hash] = self.read_blob(experiment_id, blob_hash)
                    copy_run = dict(run)
                    copy_run["request"] = cache[blob_hash]
                    hydrated.append(copy_run)
                    changed = True
                else:
                    hydrated.append(run)
            if changed:
                data["runs"] = hydrated
        return data

    @staticmethod
    def file_version(path: Path) -> list[int]:
        stat = path.stat()
        return [stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns]

    @staticmethod
    def read_summary(path: Path, version: list[int]) -> dict | None:
        summary_path = path.with_name(".summary.json")
        if summary_path.is_symlink():
            return None
        try:
            cached = load_json(summary_path)
            if (cached["version"] == version and cached["summary"]["id"] == path.parent.name
                    and isinstance(cached["summary"]["revision"], int)
                    and isinstance(cached["summary"]["created_at"], str)
                    and isinstance(cached["summary"].get("labels"), dict)
                    and isinstance(cached["summary"].get("passed_run_count"), int)
                    and isinstance(cached["summary"].get("updated_at"), str)
                    and isinstance(cached["running_owners"], list)
                    and all(isinstance(pid, int) for pid in cached["running_owners"])):
                return cached
        except (OSError, ValueError, KeyError, TypeError):
            pass
        return None

    def cache_summary(self, path: Path, version: list[int], summary: dict, running_owners: list[int]) -> None:
        # A concurrent replacement can invalidate a snapshot, never validate it.
        # Summaries are disposable and may be unavailable on a read-only workspace.
        try:
            if self.file_version(path) == version:
                atomic_json(path.with_name(".summary.json"), {
                    "version": version, "summary": summary, "running_owners": running_owners,
                })
        except OSError:
            pass

    def save(self, experiment: dict, *, bump: bool = True) -> None:
        if bump:
            experiment["revision"] += 1
        eid = experiment["id"]
        to_write = experiment
        runs = experiment.get("runs")
        if isinstance(runs, list) and runs:
            compact_runs = []
            deduped = False
            for run in runs:
                req = run.get("request") if isinstance(run, dict) else None
                if isinstance(req, dict) and set(req.keys()) != {BLOB_REF_KEY}:
                    encoded = json.dumps(req, ensure_ascii=False, allow_nan=False).encode()
                    if len(encoded) > BLOB_THRESHOLD_BYTES:
                        req_hash = run.get("request_hash")
                        if not isinstance(req_hash, str) or not req_hash or any(c not in "0123456789abcdef" for c in req_hash):
                            req_hash = digest(req)
                        blob_hash = self.write_blob(eid, req, req_hash)
                        copy_run = dict(run)
                        copy_run["request"] = {BLOB_REF_KEY: blob_hash}
                        compact_runs.append(copy_run)
                        deduped = True
                        continue
                compact_runs.append(run)
            if deduped:
                to_write = dict(experiment)
                to_write["runs"] = compact_runs
        atomic_json(self.experiment_path(eid), to_write)

    def config(self) -> dict:
        path = self.workspace / "config.json"
        if not path.exists():
            return {"schema_version": SCHEMA_VERSION, "profiles": {}}
        data = load_json(path)
        if not isinstance(data, dict) or data.get("schema_version", 1) != SCHEMA_VERSION:
            raise ValueError("Unsupported configuration schema version")
        profiles = data.get("profiles", {})
        if not isinstance(profiles, dict):
            raise ValueError("Configuration profiles must be an object")
        for profile in profiles.values():
            if not isinstance(profile, dict):
                raise ValueError("Each profile must be an object")
            if any(key in profile for key in ("api_key", "password", "token", "authorization", "headers", "source_user", "source_password", "access_token", "refresh_token")):
                raise ValueError("Profiles must reference credential environment variables, not secret values")
            from .sources import validate_source_profile
            validate_source_profile(profile)
        canonical(data)
        return data
