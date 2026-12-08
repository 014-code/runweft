from __future__ import annotations

import json
import math
import time
from concurrent.futures import ThreadPoolExecutor

import httpx

from .configuration import MemoryError


def parse_object(text):
    if not isinstance(text, str):
        raise MemoryError("MODEL_PROTOCOL_ERROR", "LLM 未返回文本 JSON")
    text = text.strip()
    if text.startswith("```"):
        text = text.split("\n", 1)[1].rsplit("```", 1)[0].strip()
    try:
        value = json.loads(text)
        if not isinstance(value, dict):
            raise ValueError()
        return value
    except (ValueError, TypeError) as exc:
        raise MemoryError("MODEL_PROTOCOL_ERROR", "LLM 返回内容不符合 JSON 对象协议") from exc


class ModelClient:
    def __init__(self, config, timeout=45):
        self.config = config
        self.timeout = timeout
        self.client = httpx.Client(timeout=timeout, follow_redirects=False)
        self.trace = []
        self.last_json = None
        self.error = None

    def post(self, suffix, payload):
        start = time.monotonic()
        try:
            response = self.client.post(self.config["openai_base_url"].rstrip("/") + suffix,
                                        headers={"Authorization": "Bearer " + self.config["api_key"],
                                                 "X-Runweft-Timeout-Ms": str(max(1, int(self.timeout * 1000)))}, json=payload)
            if response.status_code >= 400:
                try:
                    code = str(response.json().get("error", {}).get("code", "unknown"))[:120]
                except Exception:
                    code = "unknown"
                raise MemoryError("MODEL_API_ERROR", f"模型 HTTP {response.status_code}（{code}）", retryable=response.status_code == 429 or response.status_code >= 500,
                                  outcome_unknown=response.status_code >= 500 or response.status_code == 499)
            return response.json()
        except httpx.TimeoutException as exc:
            raise MemoryError("MODEL_TIMEOUT", "模型请求超时", retryable=True, outcome_unknown=True) from exc
        except (httpx.HTTPError, ValueError) as exc:
            raise MemoryError("MODEL_CONNECTION_ERROR", "模型连接失败或响应不是 JSON", retryable=True) from exc
        finally:
            self.trace.append({"endpoint": suffix, "model": self.config["model"], "seconds": round(time.monotonic() - start, 3)})

    def generate_response(self, messages, response_format=None, **kwargs):
        """mem0-compatible LLM adapter; never silently accepts malformed JSON."""
        self.error = None
        try:
            payload = {"model": self.config["model"], "messages": messages,
                       "response_format": response_format or {"type": "json_object"}}
            for key in ["temperature", "max_tokens"]:
                if key in self.config:
                    payload[key] = self.config[key]
            payload.update(self.config.get("extra_body", {}))
            body = self.post("/chat/completions", payload)
            choice = body["choices"][0]
            if choice.get("finish_reason") == "length":
                raise MemoryError("MODEL_PROTOCOL_ERROR", "模型输出被截断，请增加 max_tokens")
            text = choice["message"]["content"]
            self.last_json = parse_object(text)
            return json.dumps(self.last_json, ensure_ascii=False)
        except Exception as exc:
            self.error = exc
            raise

    def ask(self, prompt, data):
        self.generate_response([{"role": "system", "content": prompt}, {"role": "user", "content": json.dumps(data, ensure_ascii=False)}])
        return self.last_json

    def close(self):
        self.client.close()


class VolcEmbedding:
    """One text per multimodal request: multiple inputs otherwise yield a fused vector."""
    def __init__(self, config, timeout=45):
        self.config = config
        self.api = ModelClient(config, timeout)
        self.cache = {}

    def embed(self, text, memory_action=None):
        if text in self.cache:
            return self.cache[text]
        body = self.api.post("/embeddings/multimodal", {
            "model": self.config["model"], "encoding_format": "float",
            "dimensions": self.config["embedding_dims"], "input": [{"type": "text", "text": text}],
        })
        data = body.get("data")
        item = data[0] if isinstance(data, list) and len(data) == 1 else data
        vector = item.get("embedding") if isinstance(item, dict) else None
        if not isinstance(vector, list) or len(vector) != self.config["embedding_dims"] or not all(type(x) in (float, int) and math.isfinite(x) for x in vector):
            raise MemoryError("EMBEDDING_PROTOCOL_ERROR", "向量数量、维度或数值不合法")
        if len(self.cache) < 512:
            self.cache[text] = vector
        return vector

    def embed_batch(self, texts, memory_action="add"):
        with ThreadPoolExecutor(max_workers=3) as pool:
            return list(pool.map(lambda t: self.embed(t, memory_action), texts))

    def close(self):
        self.api.close()
