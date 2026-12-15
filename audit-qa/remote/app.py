#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Codegeist audit-qa Python remote — 无状态 RAG 端点。

架构: Forge resolver (asUser) 拉 Confluence 正文 -> invokeRemote POST /qa
-> 本服务验证 FIT (Forge Invocation Token) -> 按请求内文档建内存 KB
-> RAG + 语义 RBAC + no_context -> 返回回答 + 来源 + 审计事件。

无状态原则: 不落磁盘 (Render 免费档不持久), 审计事件随响应返回,
由 resolver 落 Forge Storage KVS。
"""
from __future__ import annotations

import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.getenv("PORT", "10000"))


class Handler(BaseHTTPRequestHandler):
    server_version = "audit-qa-remote/0.1"

    def _send(self, code: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        if self.path == "/api/health":
            self._send(200, {"ok": True, "service": "audit-qa-remote"})
            return
        self._send(404, {"error": "not found"})

    def do_POST(self) -> None:
        if self.path != "/qa":
            self._send(404, {"error": "not found"})
            return
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length else b""
        try:
            body = json.loads(raw.decode("utf-8"))
        except Exception:
            self._send(400, {"error": "invalid json"})
            return

        from fit import verify_request  # 延迟导入: ② 号任务装配
        from remote_kb import handle_qa   # 延迟导入: ③ 号任务装配

        if os.getenv("FORGE_DEV_NOAUTH") == "1":  # ⚠️ 仅本地验收用, Render 严禁设置
            claims, err = {"sub": "dev-local",
                           "context": {"principal": {"id": "dev-local"}}}, None
        else:
            claims, err = None, "no valid credential"
            token = self.headers.get("Authorization", "").removeprefix("Bearer ").strip()
            if token:
                claims, err = verify_request(token)  # FIT 主路径
            secret = os.getenv("AUDITQA_SHARED_SECRET", "")
            if err and self.headers.get("X-Auditqa-Token") == secret:
                # egress 直连兜底路径: 共享密钥（未配置密钥时本地联调放行）
                claims, err = {"sub": "egress-shared-secret",
                               "context": {"principal": {"id": "egress"}}}, None
        if err:
            self._send(401, {"error": err})
            print(f"[qa] 401 reason={err}", flush=True)
            return
        print(f"[qa] 200 principal={claims.get('sub')}", flush=True)
        try:
            result = handle_qa(body, claims)
        except ValueError as e:
            self._send(400, {"error": str(e)})
            return
        except Exception as e:  # 内部异常不把堆栈抛给调用方
            self._send(500, {"error": "internal error", "detail": type(e).__name__})
            return
        self._send(200, result)

    def log_message(self, fmt, *args) -> None:
        pass  # Render 日志减噪


def main() -> None:
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print(f"audit-qa-remote listening on :{PORT}", flush=True)
    if os.getenv("FORGE_DEV_NOAUTH") == "1":
        print("⚠️ FORGE_DEV_NOAUTH=1: FIT 校验已禁用 (仅限本地验收)", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
