from __future__ import annotations

import json
import os
import sqlite3
import time
from datetime import datetime, timezone

from .host_models import embedding_signature, HostEmbedding
from .configuration import Config, MemoryError, canonical, digest, identifier
from .providers import ModelClient, VolcEmbedding
from .policy import VERSION, evidence_history, gate, loading_mode, remember_messages


def now():
    return datetime.now(timezone.utc).isoformat()


def internal_user(owner, scope):
    return "scope:" + digest([owner, scope])


def validate_request(request):
    if not isinstance(request, dict) or request.get("schema_version", 2) != 2:
        raise MemoryError("INVALID_INPUT", "请求须为 schema_version=2 的 JSON 对象")
    op = request.get("op")
    if op not in {"recall", "observe", "list", "get", "history", "doctor"}:
        raise MemoryError("INVALID_INPUT", "不支持的 op")
    identity = request.get("identity", {})
    if not isinstance(identity, dict):
        raise MemoryError("INVALID_INPUT", "identity 必须是对象")
    if op != "doctor":
        identity["user_id"] = identifier(identity.get("user_id"), "user_id")
        if identity.get("project_id") is not None:
            identity["project_id"] = identifier(identity["project_id"], "project_id")
    if op == "observe":
        for name in ["session_id", "turn_id"]:
            identity[name] = identifier(identity.get(name), name)
    request["identity"] = identity
    if "delivered_at" in request:
        try:
            delivered = datetime.fromisoformat(request["delivered_at"])
            if op != "observe" or delivered.tzinfo is None:
                raise ValueError
            request["delivered_at"] = delivered.astimezone(timezone.utc).isoformat(timespec="microseconds")
        except (TypeError, ValueError):
            raise MemoryError("INVALID_INPUT", "delivered_at 必须为带时区的交付时间") from None
    if op == "recall":
        query = request.get("query")
        if not isinstance(query, str) or not query.strip() or len(query) > 12000:
            raise MemoryError("INVALID_INPUT", "query 必须为非空字符串，最多 12000 字符")
    for name in ["messages", "recent_messages"]:
        if name in request or (name == "messages" and op == "observe"):
            messages = request.get(name)
            if not isinstance(messages, list) or not 0 <= len(messages) <= 30:
                raise MemoryError("INVALID_INPUT", f"{name} 必须为最多 30 条消息的数组")
            seen = set()
            for i, message in enumerate(messages):
                if not isinstance(message, dict) or message.get("role") not in {"user", "assistant"} or not isinstance(message.get("content"), str):
                    raise MemoryError("INVALID_INPUT", "消息仅支持 user/assistant 和文本 content")
                message.setdefault("id", f"{name}-{i}")
                identifier(message["id"], "message.id")
                if message["id"] in seen:
                    raise MemoryError("INVALID_INPUT", "消息 ID 不能重复")
                seen.add(message["id"])
            if len(canonical(messages)) > 40000:
                raise MemoryError("INVALID_INPUT", "消息总长度超过 40000 字符")
    if op == "observe" and not any(x["role"] == "user" and x["content"].strip() for x in request["messages"]):
        raise MemoryError("INVALID_INPUT", "observe 至少需要一条非空用户消息")
    if op in {"get", "history"}:
        identifier(request.get("memory_id"), "memory_id")
    if "limit" in request and (type(request["limit"]) is not int or not 1 <= request["limit"] <= 200):
        raise MemoryError("INVALID_INPUT", "limit 必须为 1～200 的整数")
    return request


class Engine:
    def __init__(self, config: Config):
        self.config = config
        config.data_dir.mkdir(parents=True, exist_ok=True)
        os.environ["MEM0_TELEMETRY"] = "false"
        os.environ["MEM0_DIR"] = str(config.data_dir / "sdk")
        self.db = sqlite3.connect(config.data_dir / "memory_state.db")
        self.db.row_factory = sqlite3.Row
        schema = self.db.execute('PRAGMA user_version').fetchone()[0]
        if schema > 1:
            self.db.close()
            raise MemoryError('SCHEMA_TOO_NEW', '记忆库版本高于本程序支持范围；保持原数据并使用较新程序')
        self.db.executescript("""
          PRAGMA journal_mode=WAL;
          CREATE TABLE IF NOT EXISTS facts (
            id TEXT PRIMARY KEY, owner TEXT NOT NULL, scope TEXT NOT NULL,
            text TEXT NOT NULL, category TEXT, slot TEXT, applies_to TEXT,
            state TEXT NOT NULL, evidence TEXT, event_key TEXT, created_at TEXT,
            prompt_hashes TEXT);
          CREATE INDEX IF NOT EXISTS facts_scope ON facts(owner,scope,state);
          CREATE TABLE IF NOT EXISTS events (
            event_key TEXT PRIMARY KEY, body_hash TEXT NOT NULL, phase TEXT NOT NULL,
            candidates TEXT, plan TEXT, response TEXT, updated_at TEXT);
          CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY,value TEXT);
        """)
        columns = {r[1] for r in self.db.execute('PRAGMA table_info(facts)')}
        for name, definition in {'memory_type': "TEXT DEFAULT 'legacy'", 'assessment': "TEXT DEFAULT '{}'", 'policy_version': 'INTEGER DEFAULT 0'}.items():
            if name not in columns:
                self.db.execute(f'ALTER TABLE facts ADD COLUMN {name} {definition}')
        self.db.execute('''CREATE TABLE IF NOT EXISTS observation_messages (
            record_id TEXT PRIMARY KEY, owner TEXT NOT NULL, project_id TEXT,
            session_id TEXT NOT NULL, turn_id TEXT NOT NULL, message_id TEXT NOT NULL,
            content TEXT NOT NULL, created_at TEXT NOT NULL)''')
        self.db.commit()
        self.db.execute('PRAGMA user_version=1')
        self.db.commit()
        self.memories = {}
        self.model = None
        self.embedding = None

    def scopes(self, identity):
        return ["personal"] + (["project:" + identity["project_id"]] if identity.get("project_id") else [])

    def facts(self, identity, state="active"):
        scopes = self.scopes(identity)
        args = [identity["user_id"], *scopes]
        sql = "SELECT * FROM facts WHERE owner=? AND scope IN (" + ",".join("?" for _ in scopes) + ")"
        if state != "all":
            sql += " AND state=?"
            args.append(state)
        rows = self.db.execute(sql + " ORDER BY created_at,id", args).fetchall()
        return [self.row(r) for r in rows]

    def effective_facts(self, identity):
        records = self.facts(identity)
        if self.config.history_compatibility == 'v3_only':
            return [record for record in records if record.get('policy_version') == VERSION]
        for record in records:
            if record.get('policy_version') != VERSION:
                record['compatibility'] = 'preserved_history'
                slot = self.config.slots.get(record.get('slot'))
                if record.get('scope') == 'personal' and slot and slot['scope'] == 'personal':
                    record['memory_type'] = 'global_preference' if slot['applies_to'] == 'all' else 'conditional_preference'
                else:
                    record['memory_type'] = 'project_fact' if record['scope'].startswith('project:') else 'historical_fact'
                record['loading_mode'] = loading_mode(record)
        return records

    @staticmethod
    def row(row):
        result = dict(row)
        result["evidence"] = json.loads(result.get("evidence") or "[]")
        result["prompt_hashes"] = json.loads(result.get("prompt_hashes") or "{}")
        result['assessment'] = json.loads(result.get('assessment') or '{}')
        result['loading_mode'] = loading_mode(result)
        return result

    def clients(self):
        if self.model is None:
            self.config.require_keys()
            if self.config.models["chat"]["provider"] != "openai":
                raise MemoryError("CONFIG_ERROR", "本版 LLM 支持 OpenAI 兼容 API；请使用 provider=openai")
            self.model = ModelClient(self.config.models["chat"]["config"], self.config.timeout)
        return self.model

    def memory(self, candidate=False):
        kind = "candidate" if candidate else "formal"
        if kind in self.memories:
            return self.memories[kind]
        self.clients()
        embedding = self.config.models["embedding"]
        signature = embedding_signature(embedding['config'])
        old = self.db.execute("SELECT value FROM settings WHERE key='embedding_signature'").fetchone()
        if old and old[0] != signature:
            raise MemoryError("EMBEDDING_CHANGED", "Embedding 配置已改变；请使用新 data_dir 并重建索引，不能混用旧向量")
        self.db.execute("INSERT OR IGNORE INTO settings VALUES ('embedding_signature',?)", (signature,))
        self.db.commit()
        from mem0 import Memory
        # mem0 2.2.1 validates a fixed embedder provider list. Construct with its
        # openai configuration, then inject the narrow multimodal transport adapter.
        ec = embedding["config"].copy()
        lc = {k: v for k, v in self.config.models["chat"]["config"].items() if k in {"model", "api_key", "openai_base_url", "temperature", "max_tokens"}}
        cfg = {
            "vector_store": {"provider": "qdrant", "config": {
                "path": str(self.config.data_dir / ("candidate_qdrant" if candidate else "qdrant")),
                "collection_name": self.config.raw["storage"].get("collection_name", "memories_v2"),
                "embedding_model_dims": ec["embedding_dims"],
            }},
            "llm": {"provider": "openai", "config": lc},
            "embedder": {"provider": "openai", "config": ec},
            "history_db_path": str(self.config.data_dir / ("candidate_history.db" if candidate else "history.db")),
            "custom_instructions": self.config.prompts["extraction"]["text"],
        }
        memory = Memory.from_config(cfg)
        memory.llm.client.close()
        memory.llm = self.model
        if embedding["provider"] == "volcengine_multimodal":
            memory.embedding_model.client.close()
            if self.embedding is None:
                self.embedding = VolcEmbedding(ec, self.config.timeout)
            memory.embedding_model = self.embedding
        elif embedding["provider"] == "openai":
            memory.embedding_model.client.close()
            if self.embedding is None:
                self.embedding = HostEmbedding(ec, self.config.timeout)
            memory.embedding_model = self.embedding
        else:
            memory.vector_store.client.close()
            raise MemoryError("CONFIG_ERROR", "Embedding provider 支持 volcengine_multimodal 或 openai")
        self.memories[kind] = memory
        return memory

    def execute(self, request):
        op, identity = request["op"], request["identity"]
        if op == "doctor":
            result = self.config.public()
            from . import __version__
            result["component_version"] = __version__
            result['history_compatibility'] = self.config.history_compatibility
            result['database_schema_version'] = 1
            result["storage"] = "Qdrant Local + SQLite"
            if request.get("check_models"):
                start = time.monotonic()
                result["llm"] = self.clients().ask('仅输出 JSON {"ok":true}', {})
                vector = self.memory().embedding_model.embed("中文记忆系统连通性验证", "search")
                result["embedding_dimensions"] = len(vector)
                result["seconds"] = round(time.monotonic() - start, 3)
            return result
        if op == "observe":
            return self.observe(request)
        if op == "recall":
            return self.recall(request)
        if op == "list":
            state = request.get("state", "active")
            if state not in {"active", "superseded", "forgotten", "unresolved", "all"}:
                raise MemoryError("INVALID_INPUT", "无效记忆状态")
            rows = self.facts(identity, state)
            return {"results": rows[-request.get("limit", 100):], "total": len(rows), "pending_events": self.db.execute("SELECT COUNT(*) FROM events WHERE phase!='done'").fetchone()[0]}
        record = next((x for x in self.facts(identity, "all") if x["id"] == request["memory_id"]), None)
        if record is None:
            raise MemoryError("NOT_FOUND", "记忆不存在或不属于当前用户/项目")
        if op == "get":
            return record
        return {"memory": record, "history": self.memory().history(record["id"]),
                "lifecycle": "业务有效状态以 memory.state 为准；历史含原始新增记录。"}

    def save_event(self, key, **fields):
        fields["updated_at"] = now()
        sql = "UPDATE events SET " + ",".join(k + "=?" for k in fields) + " WHERE event_key=?"
        self.db.execute(sql, [*fields.values(), key])
        self.db.commit()

    def observe(self, request):
        identity = request["identity"]
        delivered_at = request.get("delivered_at")
        if delivered_at:
            cutoff = self.db.execute("SELECT value FROM settings WHERE key=?",
                                     ("last-forget:" + identity["user_id"],)).fetchone()
            if cutoff and delivered_at <= cutoff[0]:
                return {"status": "ignored", "added": 0, "forgotten": 0, "reason": "predates_forget"}
        request['_received_at'] = now()
        key = digest([identity["user_id"], identity["session_id"], identity["turn_id"]])
        body_hash = digest({"identity": identity, "messages": request["messages"], **({'recent_messages': request['recent_messages']} if request.get('recent_messages') else {})})
        event = self.db.execute("SELECT * FROM events WHERE event_key=?", (key,)).fetchone()
        if event:
            if event["body_hash"] != body_hash:
                raise MemoryError("EVENT_CONFLICT", "相同 session_id/turn_id 已提交不同内容；请使用新的回合 ID")
            if event["phase"] == "done":
                return {**json.loads(event["response"]), "replayed": True}
        else:
            self.db.execute("INSERT INTO events(event_key,body_hash,phase,updated_at) VALUES(?,?,'received',?)", (key, body_hash, now()))
            self.db.commit()
            event = self.db.execute("SELECT * FROM events WHERE event_key=?", (key,)).fetchone()
        remember_messages(self.db, request)
        history = evidence_history(self.db, identity)
        candidates = json.loads(event["candidates"]) if event["candidates"] else None
        if candidates is None:
            memory = self.memory(candidate=True)
            candidate_user = "event:" + key
            # On recovery, recover already written candidates before calling the LLM again.
            existing = memory.get_all(filters={"user_id": candidate_user}, top_k=100)["results"]
            if existing:
                candidates = existing
            else:
                try:
                    result = memory.add([{"role": x["role"], "content": x["content"]} for x in request.get('recent_messages', []) + request["messages"]], user_id=candidate_user, infer=True)
                except Exception:
                    if isinstance(self.embedding, HostEmbedding):
                        self.embedding.raise_if_failed()
                    if self.clients().error:
                        raise self.clients().error
                    raise
                if isinstance(self.embedding, HostEmbedding):
                    self.embedding.raise_if_failed()
                if self.clients().error:
                    raise self.clients().error
                parsed = self.clients().last_json
                if not isinstance(parsed, dict) or not isinstance(parsed.get("memory"), list) or any(not isinstance(x, dict) or not isinstance(x.get("text"), str) for x in parsed["memory"]):
                    raise MemoryError("MODEL_PROTOCOL_ERROR", "mem0 原生提取响应不符合锁定版本 memory/text 格式")
                candidates = result["results"]
                expected = {x["text"] for x in parsed["memory"] if x["text"].strip()}
                if expected and not candidates:
                    raise MemoryError("STORAGE_ERROR", "提取有事实但候选未落盘，事件等待重试", retryable=True)
            self.save_event(key, candidates=canonical(candidates), phase="extracted")
        current = self.effective_facts(identity)
        event = self.db.execute("SELECT * FROM events WHERE event_key=?", (key,)).fetchone()
        if event["plan"]:
            plan = json.loads(event["plan"])
        else:
            plan = self.clients().ask(self.config.prompts["organization"]["text"] + "\n" + ORGANIZATION_CONTRACT, {
                "messages": request["messages"], "candidates": candidates, "existing_memories": current,
                "recent_context_only": request.get('recent_messages', []),
                "authorized_scopes": self.scopes(identity), "profile_slots": list(self.config.slots.values()),
                "extraction_business_rules": self.config.prompts["extraction"]["text"],
                "user_evidence_history": history,
                "min_preference_turns": self.config.min_preference_turns,
            })
            self.validate_plan(plan, candidates, current, request)
            proposed = [item for item in plan['items'] if item['action'] in {'activate', 'unresolved'}]
            if proposed:
                review = self.clients().ask(self.config.prompts.get('verification', {}).get('text', '') + '\n' + VERIFICATION_CONTRACT, {
                    'messages': request['messages'], 'recent_context_only': request.get('recent_messages', []),
                    'proposals': [{'index': index, **item} for index, item in enumerate(proposed)],
                    'min_preference_turns': self.config.min_preference_turns,
                    'instruction': '逐条独立复核。引文真实不等于支持结论，不能仅因上游已分类就批准。'})
                approved = review.get('approved_indices')
                if not isinstance(approved, list) or any(type(index) is not int or not 0 <= index < len(proposed) for index in approved):
                    raise MemoryError('MODEL_PROTOCOL_ERROR', '记忆复核格式无效')
                for index, item in enumerate(proposed):
                    item['verification'] = {'approved': index in approved, 'review': review.get('reasons', [])}
                    if index not in approved:
                        item['action'] = 'reject'
                        item['policy_reason'] = 'independent_verification_rejected'
            if plan.get('forget_requests'):
                review = self.clients().ask('仅输出 JSON {"approved_ids":["记忆ID"]}。根据用户本轮原话核对忘记请求，只批准被用户明确要求忘记且能唯一定位的已有记忆。含糊、助手建议、无关项目不批准。',
                    {'messages': request['messages'], 'existing_memories': current, 'forget_requests': plan['forget_requests']})
                approved = review.get('approved_ids', [])
                if not isinstance(approved, list) or any(not isinstance(mid, str) for mid in approved):
                    raise MemoryError('MODEL_PROTOCOL_ERROR', '遗忘复核格式无效')
                plan['forget_requests'] = [entry for entry in plan['forget_requests'] if entry['memory_id'] in approved]
            self.save_event(key, plan=canonical(plan), phase="planned")
        # Validate again on recovery; authorization and evidence never come from the model.
        self.validate_plan(plan, candidates, current, request)
        result = self.apply_plan(plan, candidates, current, request, key)
        return result

    def validate_plan(self, plan, candidates, current, request):
        if not isinstance(plan, dict) or not isinstance(plan.get("items"), list) or not isinstance(plan.get("forget_requests", []), list):
            raise MemoryError("MODEL_PROTOCOL_ERROR", "组织计划格式无效")
        candidate_map = {x["id"]: x for x in candidates}
        current_map = {x["id"]: x for x in current}
        evidence = {x["id"]: x for x in request["messages"] if x["role"] == "user"}
        seen = set()
        slots = set()
        for item in plan["items"]:
            if not isinstance(item, dict) or item.get("action") not in {"activate", "duplicate", "unresolved", "reject"}:
                raise MemoryError("MODEL_PROTOCOL_ERROR", "组织计划含未知动作")
            mid = item.get("memory_id")
            item_key = (mid, item.get("slot"), item.get("scope_ref"), item.get("text"))
            if mid not in candidate_map or item_key in seen:
                raise MemoryError("MODEL_PROTOCOL_ERROR", "组织计划引用未知或重复候选")
            seen.add(item_key)
            if item["action"] in {"reject", "duplicate"}:
                continue
            if not isinstance(item.get("text"), str) or not item["text"].strip() or len(item["text"]) > 4000:
                raise MemoryError("MODEL_PROTOCOL_ERROR", "原子事实文本无效")
            if item.get("scope_ref") not in self.scopes(request["identity"]):
                raise MemoryError("MODEL_PROTOCOL_ERROR", "计划越过授权范围")
            ids = item.get("evidence_ids", [])
            if not ids or any(x not in evidence for x in ids):
                raise MemoryError("MODEL_PROTOCOL_ERROR", "有效事实必须引用本轮用户消息证据")
            slot = item.get("slot")
            if slot:
                definition = self.config.slots.get(slot)
                kind = "personal" if item["scope_ref"] == "personal" else "project"
                if not definition or definition["scope"] != kind:
                    raise MemoryError("MODEL_PROTOCOL_ERROR", "档案 slot 与范围不匹配")
                if item.get('memory_type') == 'global_preference' and definition['applies_to'] != 'all':
                    item['action'] = 'reject'
                    item['policy_reason'] = 'global_preference_requires_global_slot'
                    continue
                if item.get('memory_type') == 'conditional_preference' and definition['applies_to'] == 'all':
                    item['action'] = 'reject'
                    item['policy_reason'] = 'conditional_preference_requires_conditional_slot'
                    continue
                slot_key = (item["scope_ref"], slot)
                if item["action"] == "activate" and definition["cardinality"] == "single" and slot_key in slots:
                    raise MemoryError("MODEL_PROTOCOL_ERROR", "同一计划重复激活单值档案")
                slots.add(slot_key)
            for old_id in item.get("supersedes_ids", []):
                old = current_map.get(old_id)
                if not old or old["scope"] != item["scope_ref"] or (slot and old["slot"] != slot):
                    raise MemoryError("MODEL_PROTOCOL_ERROR", "替代目标不存在、越界或 slot 不匹配")
                if not item.get("explicit_correction"):
                    raise MemoryError("MODEL_PROTOCOL_ERROR", "替代旧事实需要明确纠正依据")
            if item["action"] == "activate" and slot and self.config.slots[slot]["cardinality"] == "single":
                conflicts = {x["id"] for x in current if x["scope"] == item["scope_ref"] and x["slot"] == slot}
                if conflicts - set(item.get("supersedes_ids", [])):
                    # Model has not established an explicit correction; retain unresolved.
                    item["action"] = "unresolved"
            gate(item, request, evidence_history(self.db, request['identity']), self.config.min_preference_turns)
        for forget in plan.get("forget_requests", []):
            if not isinstance(forget, dict) or forget.get("memory_id") not in current_map or not forget.get("evidence_ids") or any(x not in evidence for x in forget["evidence_ids"]):
                raise MemoryError("MODEL_PROTOCOL_ERROR", "忘记计划必须引用已授权记忆和用户证据")
        forgotten_slots = {(current_map[entry['memory_id']]['scope'], current_map[entry['memory_id']]['slot'])
                           for entry in plan.get('forget_requests', []) if current_map[entry['memory_id']]['slot']}
        for item in plan['items']:
            if item.get('slot') and (item.get('scope_ref'), item['slot']) in forgotten_slots:
                item['action'] = 'reject'
                item['policy_reason'] = 'forget_does_not_create_replacement_profile'

    def apply_plan(self, plan, candidates, current, request, key):
        identity = request["identity"]
        candidate_map = {x["id"]: x for x in candidates}
        counts = {"added": 0, "superseded": 0, "ignored": max(0, len(candidates) - len(plan["items"])), "unresolved": 0, "forgotten": 0}
        prepared = []
        hashes = {k: v["hash"] for k, v in self.config.prompts.items()}
        for index, item in enumerate(plan["items"]):
            action = item["action"]
            if action in {"reject", "duplicate"}:
                counts["ignored"] += 1
                continue
            text = item.get("text") or candidate_map[item["memory_id"]]["memory"]
            scope = item["scope_ref"]
            # Programmatic exact dedup supplements semantic decisions.
            if any(x["text"] == text and x["scope"] == scope for x in current):
                counts["ignored"] += 1
                continue
            formal = self.memory()
            filters = {"user_id": internal_user(identity["user_id"], scope), "event_key": key, "action_index": index}
            recovered = formal.get_all(filters=filters, top_k=10)["results"]
            if recovered:
                memory_id = recovered[0]["id"]
            else:
                result = formal.add([{"role": "user", "content": text}], user_id=filters["user_id"], infer=False,
                                    metadata={"event_key": key, "action_index": index, "owner": identity["user_id"], "scope": scope})
                if not result.get("results"):
                    raise MemoryError("STORAGE_ERROR", "正式记忆未落盘", retryable=True)
                memory_id = result["results"][0]["id"]
            formal.vector_store.client.set_payload(collection_name=formal.collection_name,
                                                  payload={"published_id": memory_id}, points=[memory_id])
            prepared.append((memory_id, text, item))
        # The publication gate is a single SQLite transaction. Orphan vectors can
        # exist after crashes but are not visible without an active fact row.
        with self.db:
            for mid, text, item in prepared:
                state = "active" if item["action"] == "activate" else "unresolved"
                self.db.execute("INSERT OR REPLACE INTO facts(id,owner,scope,text,category,slot,applies_to,state,evidence,event_key,created_at,prompt_hashes,memory_type,assessment,policy_version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (
                    mid, identity["user_id"], item["scope_ref"], text,
                    str(item.get("category", "fact"))[:100], item.get("slot") or None,
                    self.config.slots[item["slot"]]["applies_to"] if item.get("slot") else str(item.get("applies_to", "task"))[:100],
                    state, canonical(item["evidence_ids"]), key, now(), canonical(hashes),
                    item.get('memory_type', 'legacy'), canonical({k: item[k] for k in ['retention_basis', 'support', 'durable', 'user_confirmed', 'verification'] if k in item}), item.get('policy_version', 0),
                ))
                if state == "active":
                    counts["added"] += 1
                    for old_id in item.get("supersedes_ids", []):
                        self.db.execute("UPDATE facts SET state='superseded' WHERE id=? AND owner=?", (old_id, identity["user_id"]))
                        counts["superseded"] += 1
                else:
                    counts["unresolved"] += 1
            for forget in plan.get("forget_requests", []):
                self.db.execute("UPDATE facts SET state='forgotten' WHERE id=? AND owner=?", (forget["memory_id"], identity["user_id"]))
                counts["forgotten"] += 1
            if counts["forgotten"]:
                cutoff = datetime.now(timezone.utc).isoformat(timespec="microseconds")
                self.db.execute("INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)",
                                ("last-forget:" + identity["user_id"], cutoff))
            result = {"status": "applied" if prepared or counts["forgotten"] else "ignored", **counts,
                      "profile_updated": any(item.get("slot") and item["action"] == "activate" for _, _, item in prepared),
                      "event_key": key, "replayed": False, "prompt_hashes": hashes,
                      "forget_semantics": "从有效上下文中移除，历史和备份不物理清除"}
            self.db.execute("UPDATE events SET phase='done',response=?,updated_at=? WHERE event_key=?", (canonical(result), now(), key))
        return result

    def recall(self, request):
        identity = request["identity"]
        active = self.effective_facts(identity)
        by_id = {x["id"]: x for x in active}
        profiles = [x for x in active if x['loading_mode'] in {'always', 'conditional'}]
        profiles.sort(key=lambda x: (x["applies_to"] != "all", x["scope"] != "personal", x["created_at"]))
        warnings = []
        plan = {"queries": [], "task_types": [], "applicable_profile_keys": [], "suppress_profile_keys": []}
        try:
            plan = self.clients().ask(self.config.prompts["retrieval_planning"]["text"] + "\n" + RETRIEVAL_CONTRACT, {
                "query": request["query"], "recent_messages": request.get("recent_messages", []),
                "profiles": profiles, "profile_slots": list(self.config.slots.values()),
                "max_generated_queries": self.config.retrieval["max_generated_queries"],
            })
            for k in ["queries", "task_types", "applicable_profile_keys", "suppress_profile_keys", "relevant_memory_ids"]:
                if not isinstance(plan.get(k, []), list) or any(not isinstance(x, str) for x in plan.get(k, [])):
                    raise MemoryError("MODEL_PROTOCOL_ERROR", "检索计划字段类型无效")
        except Exception:
            warnings.append("检索规划失败，使用固定档案和原始 query 降级检索")
            plan = {"queries": [], "task_types": [], "applicable_profile_keys": [], "suppress_profile_keys": []}
        suppress = set(plan.get("suppress_profile_keys", [])) & self.config.slots.keys()
        queries = [request["query"]] + [q[:1000] for q in plan.get("queries", [])[:self.config.retrieval["max_generated_queries"]] if q.strip()]
        scores = {}
        try:
            formal = self.memory()
            for scope in self.scopes(identity):
                active_ids = [x["id"] for x in active if x["scope"] == scope]
                if not active_ids:
                    continue
                # Filter by committed active IDs in the vector store as well as
                # the final gate, avoiding top-k starvation by stale vectors.
                for query in queries:
                    results = formal.search(query, filters={"user_id": internal_user(identity["user_id"], scope), "published_id": {"in": active_ids}},
                                            top_k=self.config.retrieval["top_k_per_query"], threshold=0.1)["results"]
                    for rank, item in enumerate(results):
                        if item["id"] in by_id:
                            scores[item["id"]] = scores.get(item["id"], 0) + 1 / (60 + rank + 1)
        except Exception:
            warnings.append("语义检索不可用，返回可用档案；请运行 doctor 检查模型和存储")
        relevant = set()
        candidates = [by_id[mid] for mid in sorted(scores, key=scores.get, reverse=True)[:24]
                      if by_id[mid]['loading_mode'] == 'retrieval']
        if candidates:
            try:
                selection = self.clients().ask(self.config.prompts['retrieval_planning']['text'] + '\n' + RETRIEVAL_CONTRACT,
                    {'phase': 'relevance_selection', 'query': request['query'],
                     'recent_messages': request.get('recent_messages', []), 'memory_catalog': candidates,
                     'max_generated_queries': 0,
                     'instruction': '只选择当前回答确实需要的候选 relevant_memory_ids。无关或仅有宽泛词语重合时返回空数组。'})
                chosen = selection.get('relevant_memory_ids', [])
                if not isinstance(chosen, list) or any(not isinstance(mid, str) for mid in chosen):
                    raise ValueError('invalid relevance selection')
                relevant = set(chosen) & {x['id'] for x in candidates}
            except Exception:
                warnings.append('相关性复核失败，不返回项目或历史候选')
        plan['relevant_memory_ids'] = sorted(relevant)
        def applicable(item):
            if item["slot"] in suppress:
                return False
            if item['loading_mode'] == 'always':
                return True
            if item['loading_mode'] == 'conditional':
                return item['slot'] in plan.get('applicable_profile_keys', [])
            return item['id'] in relevant
        selected = [x for x in profiles if applicable(x)]
        ids = {x["id"] for x in selected}
        for mid in sorted(scores, key=scores.get, reverse=True):
            if mid not in ids and applicable(by_id[mid]):
                selected.append(by_id[mid])
                ids.add(mid)
        items, used = [], 0
        # Conservative UTF-8 byte budget (bytes >= tokenizer tokens for these
        # inputs), plus small framing reserve. No claim of exact model tokenization.
        budget = self.config.retrieval["context_token_budget"]
        for item in selected:
            text = f"[{item['scope']}] {item['text']}"
            cost = len(text.encode("utf-8")) + 16
            if used + cost > budget:
                continue
            items.append({**item, "kind": "profile" if item["slot"] else "retrieved", "rank_score": scores.get(item["id"]), "text": item["text"]})
            used += cost
            if len(items) >= self.config.retrieval["max_context_items"]:
                break
        for item in items:
            item['load_reason'] = {'always': 'confirmed_global_preference', 'conditional': 'task_matches_preference'}.get(item['loading_mode'], 'task_relevant_retrieval')
        return {"context_text": "\n".join(f"[{x['memory_type']} / {x['scope']}] {x['text']}" for x in items), "items": items,
                "sections": {mode: [x for x in items if x['loading_mode'] == mode] for mode in ['always', 'conditional', 'retrieval']},
                "queries": queries, "plan": plan, "degraded": bool(warnings), "warnings": warnings,
                "budget_used_upper_bound": used}

    def close(self):
        for memory in self.memories.values():
            memory.vector_store.client.close()
            if memory.embedding_model is not self.embedding and hasattr(memory.embedding_model, "client"):
                memory.embedding_model.client.close()
            if hasattr(memory.db, "connection"):
                memory.db.connection.close()
        if self.embedding:
            self.embedding.close()
        if self.model:
            self.model.close()
        self.db.close()


ORGANIZATION_CONTRACT = """
必须返回 JSON {"items": [...], "forget_requests": [...]}。
每个 item: memory_id(只能来自候选), action(activate/duplicate/unresolved/reject),
scope_ref(必须是 authorized_scopes 中的完整值，如 personal 或 project:log-tool),
category, slot(只能来自 profile_slots，无匹配时 null), applies_to,
evidence_ids(只能引用本轮 role=user 的消息ID), supersedes_ids, explicit_correction(boolean)。
text 是一条可独立使用的原子事实。一个候选含多个不同偏好/约束时，必须拆成多条 items，
可以引用相同候选 memory_id，但每条 text/slot/范围分别对应一种事实，禁止混合语言偏好和编程偏好。
text 只能依据候选和用户原话重新表达，不得新增事实。项目框架/运行环境保持为项目档案。
text 必须使用用户原始消息的语言。中文用户消息请输出中文事实，不沿用候选里的英文翻译。
text 只描述当前成立的事实，不附旧值、纠正过程和观察日期；历史关系用 supersedes_ids 表达。
不能只填 project，必须使用完整 project:项目ID。无需为每个候选强制激活，可以 reject。
以 extraction_business_rules 判断长期价值，助手发言仅作上下文，不能单独成为事实依据。
每条激活记忆还必须提供 memory_type(global_preference/conditional_preference/project_fact/historical_fact),
durable(boolean), user_confirmed(boolean), retention_basis(explicit_long_term/repeated_tendency/confirmed_fact/explicit_remember),
support:[{"record_id":"来自user_evidence_history的完整ID","quote":"该记录中的逐字用户原文"}]。
support 必须包含本轮用户证据；历史仅用于支持同一偏好的重复倾向，不能从旧消息重新激活已忘记的事实。
全局偏好仅描述跨任务长期回答方式，条件偏好仅描述有清晰条件的长期行为；两者均必须 personal 且使用匹配 slot。
偏好需要本轮明确长期措辞，或至少 min_preference_turns 个不同回合、不同用户表述的一致偏好证据。
同一任务的多次澄清、复制粘贴、简单使用某语言、一次任务要求均不是多次偏好证据。
项目事实只能进入授权项目范围，不把项目约定推广为个人偏好。
历史事实不得设置 slot。临时任务、不确定事实、助手建议、未确认结果直接 reject，宁可遗漏。
不能把检索问题“之前文章主题是什么”改写为“用户要求长期记住文章主题”。
重复且没有明确修改的旧事实用 duplicate；纠正必须明确具有长期效力。
当单值偏好明确改为新值，列出被替代的同 slot 旧记忆ID并设 explicit_correction=true。
旧事实必须全部按输入中的完整ID引用，不能使用编号或编造ID。
忘记请求格式 {"memory_id":"已有记忆ID","evidence_ids":["用户消息ID"]}。
忘记请求即使没有新候选也必须处理。没有行为则两个数组均为空。
"""

VERIFICATION_CONTRACT = """
你是谨慎的记忆证据复核器。只输出 JSON {"approved_indices":[整数],"reasons":[{"index":整数,"reason":"理由"}]}。
宁可遗漏，不保存错误事实。逐条确认 proposals 的 text 是否被用户的逐字 support 完整支持、是否有后续长期价值。
不能将助手建议、已生成答案、无结果说明、临时篇幅/主题、检索请求、一次任务选择、含糊指代升级成已确认长期事实。
近期对话只能消解指代，不能作为新的用户确认。不得从“查找历史美食文章”推出“用户要求长期记住美食内容”。
global_preference/conditional_preference 必须明确长期效力，或引用至少 min_preference_turns 轮且至少两个独立会话的相同倾向，不能将单次项目需求、澄清表单或使用中文当作偏好。
project_fact 必须项目范围、明确已确认；historical_fact 必须已确认且值得后续查询，不是当前待执行请求。
如果 support 引文只支持事实的一部分、把本轮要求泛化为永久约定、或用户正在提问而非陈述，拒绝。
明确“以后默认中文回答”可批准；“请长期记住以后编程示例优先Python”可批准；用户已确认项目使用FastAPI可批准；明确记住已定稿文章的标题/主题可批准。
批准必须只列输入中的 index，不改写原文。
"""

RETRIEVAL_CONTRACT = """
输出 JSON: task_types(如 coding/project/general), queries(最多 max_generated_queries 条),
applicable_profile_keys, suppress_profile_keys。所有字段为字符串数组。
另返回 relevant_memory_ids 字符串数组，仅从 memory_catalog 选择本轮任务确实需要的历史/项目事实ID。
一般写作任务不需要项目运行环境，问候不需要文章历史；不因事实属于当前项目就选择它。
全局偏好可常用；条件偏好仅在条件确实匹配时列入 applicable_profile_keys。
suppress_profile_keys 仅在本轮 query 有明确临时要求且与档案冲突时列出相应 slot；
例如“这次用英文回答”可以暂时屏蔽 response.language，不永久改档案。
不要推测记忆内容或改变身份范围，非编码任务不要激活 coding 类偏好。
"""
