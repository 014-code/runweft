from __future__ import annotations

import copy
import hashlib
import json
import os
import re
from pathlib import Path


class MemoryError(Exception):
    def __init__(self, code, message, *, retryable=False, outcome_unknown=False):
        super().__init__(message)
        self.code, self.retryable, self.outcome_unknown = code, retryable, outcome_unknown


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def digest(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def identifier(value, name):
    if not isinstance(value, str) or not value.strip() or len(value) > 250:
        raise MemoryError("INVALID_INPUT", f"{name} 必须是 1～250 字符的非空字符串")
    return value.strip()


def load_env(path):
    values = {}
    if path:
        if not path.is_file():
            raise MemoryError("CONFIG_ERROR", "配置的凭据 env_file 不存在")
        for line in path.read_text(encoding="utf-8-sig").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            name, value = line.removeprefix("export ").split("=", 1)
            values[name.strip()] = value.strip().strip('"').strip("'")
    return {**values, **os.environ}


class Config:
    def __init__(self, path):
        self.path = Path(path).expanduser().resolve()
        try:
            self.raw = json.loads(self.path.read_text(encoding="utf-8"))
            if self.raw.get("schema_version") != 2:
                raise ValueError("schema_version 必须为 2")
            source = self.raw.get("credentials", {}).get("env_file", "")
            source = os.path.expandvars(source)
            if "${" in source:
                raise ValueError("请设置 MEMORY_ENV_FILE 或配置 credentials.env_file")
            self.env = load_env(self.resolve(source) if source else None)
            self.key_name = self.raw.get("credentials", {}).get("api_key_env", "RUNWEFT_UNUSED_KEY")
            self.secret = self.env.get(self.key_name, "")
            self.data_dir = self.resolve(self.raw["storage"]["data_dir"])
            self.prompts = {}
            for task, field in [("extraction", "instructions_file"), ("retrieval_planning", "prompt_file"), ("organization", "prompt_file")]:
                p = self.resolve(self.raw["tasks"][task][field])
                content = p.read_text(encoding="utf-8")
                if not content.strip() or len(content) > 60000:
                    raise ValueError("prompt 必须非空且小于 60000 字符")
                self.prompts[task] = {"path": p, "text": content, "hash": digest(content)}
            if 'verification' in self.raw['tasks']:
                p = self.resolve(self.raw['tasks']['verification']['prompt_file'])
                content = p.read_text(encoding='utf-8')
                if not content.strip() or len(content) > 60000:
                    raise ValueError('verification prompt 无效')
                self.prompts['verification'] = {'path': p, 'text': content, 'hash': digest(content)}
            from .host_models import host_models
            self.protected_models = True
            self.models = host_models()
            self.host_models = True
            # Hosted distribution never loads or decrypts supplier credentials.
            for model in self.models.values():
                model["config"] = self.expand(model["config"])
                model["config"].setdefault("api_key", self.secret)
                url = model["config"]["openai_base_url"]
                if not url.startswith(("http://", "https://")):
                    raise ValueError("模型地址必须为 HTTP(S)")
            self.timeout = float(self.raw.get("runtime", {}).get("request_timeout_seconds", 45))
            self.total_timeout = float(self.raw.get("runtime", {}).get("total_timeout_seconds", 150))
            self.lock_wait = float(self.raw.get("runtime", {}).get("lock_wait_seconds", 10))
            if not (1 <= self.timeout <= 300 and 1 <= self.total_timeout <= 900 and 0 <= self.lock_wait <= 120):
                raise ValueError("超时配置超出允许范围")
            self.slots = {x["key"]: x for x in self.raw["policy"]["profile_slots"]}
            self.policy = self.raw["policy"].get("conservative", {})
            self.history_compatibility = self.raw['policy'].get('history_compatibility', 'preserve')
            if self.history_compatibility not in {'preserve', 'v3_only'}:
                raise ValueError('history_compatibility 必须为 preserve 或 v3_only')
            self.min_preference_turns = self.policy.get("min_preference_turns", 3)
            if type(self.min_preference_turns) is not int or not 2 <= self.min_preference_turns <= 10:
                raise ValueError("min_preference_turns 必须为 2～10")
            self.retrieval = self.raw.get("retrieval", {})
            for k, default, upper in [("max_generated_queries", 2, 3), ("top_k_per_query", 8, 30), ("max_context_items", 8, 30), ("context_token_budget", 1600, 8000)]:
                v = self.retrieval.get(k, default)
                if type(v) is not int or not (0 if k == "max_generated_queries" else 1) <= v <= upper:
                    raise ValueError(f"{k} 数值不合法")
                self.retrieval[k] = v
        except MemoryError:
            raise
        except Exception as exc:
            raise MemoryError("CONFIG_ERROR", f"配置加载失败：{type(exc).__name__}；请检查配置字段与 prompt 路径") from exc

    def resolve(self, value):
        p = Path(value).expanduser()
        return (p if p.is_absolute() else self.path.parent / p).resolve()

    def expand(self, value):
        if isinstance(value, dict):
            return {k: self.expand(v) for k, v in value.items()}
        if isinstance(value, str):
            def get(match):
                name = match[1]
                if name not in self.env:
                    raise MemoryError("CONFIG_ERROR", f"缺少配置引用的环境变量 {name}")
                return self.env[name]
            return re.sub(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}", get, value)
        return value

    def require_keys(self):
        if any(not x["config"].get("api_key") for x in self.models.values()):
            raise MemoryError("CONFIG_ERROR", f"缺少模型凭据，请配置 {self.key_name}")

    def public(self):
        return {
            "config_file": str(self.path), "data_dir": str(self.data_dir),
            "models": {k: {"provider": v["provider"], "model": v["config"]["model"], "base_url": '[protected]' if self.protected_models else v["config"]["openai_base_url"], "dimensions": v["config"].get("embedding_dims")} for k, v in self.models.items()},
            "credentials_ready": all(bool(v['config'].get('api_key')) for v in self.models.values()), "key_env_name": self.key_name,
            "prompts": {k: {"hash": v["hash"], "path": str(v["path"])} for k, v in self.prompts.items()},
        }
