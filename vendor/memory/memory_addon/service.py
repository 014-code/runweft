from __future__ import annotations

import contextlib
import json
import sys
import time
from pathlib import Path

import portalocker

from .configuration import Config, MemoryError
from .engine import Engine, validate_request


def handle(request, config_path):
    start = time.monotonic()
    request_id = request.get("request_id") if isinstance(request, dict) else None
    response = {"schema_version": 2, "request_id": request_id, "ok": False, "data": None, "error": None}
    try:
        request = validate_request(request)
        config = Config(config_path)
        config.data_dir.mkdir(parents=True, exist_ok=True)
        if (config.data_dir / 'maintenance.json').exists():
            raise MemoryError('MEMORY_BUSY', '记忆库正在维护，请稍后重试', retryable=True)
        with portalocker.Lock(str(config.data_dir / "component.lock"), timeout=config.lock_wait):
            engine = None
            with contextlib.redirect_stdout(sys.stderr):
                try:
                    engine = Engine(config)
                    response["data"] = engine.execute(request)
                    response["ok"] = True
                finally:
                    if engine:
                        engine.close()
    except portalocker.exceptions.LockException:
        response["error"] = {"code": "MEMORY_BUSY", "message": "记忆存储正忙，请稍后重试", "retryable": True, "outcome_unknown": False}
    except MemoryError as exc:
        response["error"] = {"code": exc.code, "message": str(exc), "retryable": exc.retryable, "outcome_unknown": exc.outcome_unknown}
    except Exception as exc:
        print(f"memory component failure: {type(exc).__name__}", file=sys.stderr)
        response["error"] = {"code": "INTERNAL_ERROR", "message": f"组件执行失败（{type(exc).__name__}），请检查存储及配置", "retryable": False, "outcome_unknown": request.get("op") == "observe" if isinstance(request, dict) else False}
    response["elapsed_seconds"] = round(time.monotonic() - start, 3)
    return response


def default_config():
    import os
    if os.environ.get('MEMORY_CONFIG'):
        return Path(os.environ['MEMORY_CONFIG']).expanduser().resolve()
    local = Path(__file__).resolve().parents[1] / ".local/memory/config.json"
    return local if local.is_file() else Path(__file__).parent / "config/memory.example.json"


def exit_code(response):
    if response["ok"]:
        return 0
    code = response["error"]["code"]
    if code in {"INVALID_INPUT", "CONFIG_ERROR", "EVENT_CONFLICT", "EMBEDDING_CHANGED"}:
        return 2
    if code.startswith(("MODEL_", "EMBEDDING_")):
        return 3
    if code == "NOT_FOUND":
        return 5
    return 4


def cli():
    import argparse
    import subprocess
    parser = argparse.ArgumentParser(description="mem0 智能记忆 CLI：JSON stdin/stdout")
    parser.add_argument("--config", default=str(default_config()))
    parser.add_argument("--stdin", action="store_true")
    parser.add_argument("--input", type=Path)
    parser.add_argument("--worker", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    try:
        text = args.input.read_text(encoding="utf-8") if args.input else sys.stdin.read(200001)
        if len(text) > 200000:
            raise ValueError()
        request = json.loads(text)
    except (ValueError, OSError):
        response = {"schema_version": 2, "request_id": None, "ok": False, "data": None,
                    "error": {"code": "INVALID_INPUT", "message": "请输入不超过 200000 字符的合法 JSON", "retryable": False, "outcome_unknown": False}}
        print(json.dumps(response, ensure_ascii=False))
        return 2
    if args.worker:
        response = handle(request, args.config)
    else:
        try:
            config = Config(args.config)
            worker = subprocess.run([sys.executable, '-m', 'memory_addon.service',
                                     "--config", str(config.path), "--worker"],
                                    input=json.dumps(request, ensure_ascii=False), capture_output=True, text=True,
                                    encoding="utf-8", timeout=config.total_timeout)
            if worker.stderr:
                sys.stderr.write(worker.stderr)
            response = json.loads(worker.stdout)
        except subprocess.TimeoutExpired:
            response = {"schema_version": 2, "request_id": request.get("request_id") if isinstance(request, dict) else None, "ok": False, "data": None,
                        "error": {"code": "MODEL_TIMEOUT", "message": "超过组件总调用时限；observe 可使用原回合 ID 重试恢复", "retryable": True, "outcome_unknown": True}}
        except MemoryError:
            response = handle(request, args.config)
        except Exception:
            response = {"schema_version": 2, "request_id": None, "ok": False, "data": None,
                        "error": {"code": "INTERNAL_ERROR", "message": "执行进程异常退出", "retryable": False, "outcome_unknown": True}}
    print(json.dumps(response, ensure_ascii=False))
    return exit_code(response)


if __name__ == '__main__':
    raise SystemExit(cli())
