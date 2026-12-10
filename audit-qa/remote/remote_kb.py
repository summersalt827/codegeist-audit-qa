#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Codegeist remote 问答适配器: 请求内文档 -> 内存 KB -> RAG 问答。

引擎四文件 (kb_qa/shield/scorecard/outreach) 原样复用, 本文件只做三件事:
1. RequestDocsIngestor: 把 resolver 传来的文档灌进引擎的摄入契约 (.ingest())
2. EventSink: 审计从 SQLite 换成「事件随响应返回」(落 KVS 由 resolver 负责,
   Render 免费档磁盘不持久)
3. handle_qa: 校验请求 -> 建 KB -> ask -> 组装响应

语义 RBAC 是第二层防御: resolver 已按 Atlassian ACL 过滤 (第一层),
这里的 User.can_access/can_disclose 对 doc.path/doc.audience 再收窄一次,
只收窄从不放宽。
"""
from __future__ import annotations

from kb_qa import (DEFAULT_AUDIENCE, DEFAULT_DOC_SOURCE, BM25Index,
                   Chunk, Config, KnowledgeBase, MarkdownIngestor, User,
                   _now_iso)

VALID_ROLES = ("admin", "viewer", "sales")


class RequestDocsIngestor:
    """把请求内文档列表适配成引擎的摄入契约。"""

    def __init__(self, docs: list[dict], chunk_size: int = 800, overlap: int = 120):
        self.docs = docs
        self._engine = MarkdownIngestor(kb_root=".", chunk_size=chunk_size,
                                        overlap=overlap)

    def ingest(self) -> list[Chunk]:
        chunks: list[Chunk] = []
        for doc in self.docs:
            rel = str(doc.get("source") or "").strip()
            content = str(doc.get("content") or "")
            if not rel or not content:
                continue
            try:
                cs = self._engine._chunk(content, rel)
            except Exception:
                continue
            audience = str(doc.get("audience") or DEFAULT_AUDIENCE)
            doc_source = str(doc.get("doc_source") or DEFAULT_DOC_SOURCE)
            for c in cs:
                c.audience = audience
                c.doc_source = doc_source
            chunks.extend(cs)
        return chunks


class EventSink:
    """审计事件接收器: 只收集, 不落盘。KVS 持久化由 resolver 侧负责。"""

    def __init__(self) -> None:
        self.events: list[dict] = []

    def log(self, user: User, question: str,
            sources: list[tuple[Chunk, float]], answer: str, mode: str,
            ts: str | None = None, shield_stats=None) -> None:
        self.events.append({
            "ts": ts or _now_iso(),
            "user": user.username,
            "role": user.role,
            "question": question,
            "source_docs": [
                {"path": c.path, "title": c.title, "score": round(s, 4),
                 "doc_id": c.doc_id} for c, s in sources
            ],
            "answer": answer,
            "answer_mode": mode,
            "shield_stats": shield_stats.as_dict() if shield_stats is not None else None,
        })


def handle_qa(body: dict, claims: dict) -> dict:
    """处理一次 /qa 请求。请求不合法抛 ValueError, 由 app 层转 400。"""
    question = str(body.get("question") or "").strip()
    if not question:
        raise ValueError("missing question")

    u = body.get("user") or {}
    username = str(u.get("username") or claims.get("sub") or "unknown")
    role = str(u.get("role") or "viewer")
    if role not in VALID_ROLES:
        raise ValueError("invalid role")
    user = User(username=username, role=role,
                allowed_dirs=tuple(u.get("allowed_dirs") or ()),
                external_context=bool(u.get("external_context")))

    docs = body.get("docs")
    if not isinstance(docs, list) or not docs:
        raise ValueError("missing docs")

    cfg = Config.from_env()
    kb = KnowledgeBase(cfg)
    kb.build(ingestor=RequestDocsIngestor(docs, cfg.chunk_size,
                                          cfg.chunk_overlap))
    sink = EventSink()
    kb.audit = sink
    ans = kb.ask(question, user)
    return {
        "question": ans.question,
        "answer": ans.answer,
        "mode": ans.mode,
        "sources": ans.sources,
        "user": ans.user,
        "ts": ans.ts,
        "sub_queries": ans.sub_queries,
        "shield": ans.shield,
        "audit_events": sink.events,
    }
