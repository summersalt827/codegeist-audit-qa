#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Forge Invocation Token (FIT) 验证中间件。

FIT 是 Atlassian 发给 Forge Remote 的 JWT:
- 签名 RS256, 公钥来自 Atlassian JWKS
- aud = app.id (本 app 的 Atlassian 唯一标识)
- iss = "forge/invocation-token"

JWKS 带 TTL 缓存 (默认 1h); 缓存过期才联网重拉。失败全部折叠成
「拒绝 + 原因」, 绝不把 JWT 细节抛给调用方。
"""
from __future__ import annotations

import os
import threading
import time
from typing import Callable

import jwt
import requests
from cryptography.hazmat.primitives import serialization

JWKS_URL = "https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json"
DEFAULT_APP_ID = "ari:cloud:ecosystem::app/04de7e3a-29ae-41df-8c88-45b2ab1240c7"
ISS = "forge/invocation-token"
JWKS_TTL = 3600  # 秒


def _pem_from_jwk(jwk: dict) -> str:
    from jwt.algorithms import RSAAlgorithm
    key = RSAAlgorithm.from_jwk(jwk)
    return key.public_bytes(
        serialization.Encoding.PEM,
        serialization.PublicFormat.SubjectPublicKeyInfo,
    ).decode("utf-8")


class FITVerifier:
    def __init__(self, aud: str, iss: str = ISS, jwks_url: str = JWKS_URL,
                 ttl: int = JWKS_TTL, fetch_fn: Callable[[], dict] | None = None):
        self.aud = aud
        self.iss = iss
        self.jwks_url = jwks_url
        self.ttl = ttl
        self._fetch = fetch_fn or self._fetch_jwks
        self._lock = threading.Lock()
        self._keys: dict[str, str] = {}   # kid -> PEM 公钥
        self._fetched_at = 0.0

    def _fetch_jwks(self) -> dict:
        resp = requests.get(self.jwks_url, timeout=10)
        resp.raise_for_status()
        return resp.json()

    def _jwks(self) -> dict:
        with self._lock:
            if time.time() - self._fetched_at > self.ttl:
                jwks = self._fetch()
                self._keys = {k["kid"]: _pem_from_jwk(k)
                              for k in jwks.get("keys", [])}
                self._fetched_at = time.time()
            return self._keys

    def verify(self, token: str) -> tuple[dict, str | None]:
        """返回 (claims, None) 或 ({}, 拒绝原因)。"""
        if not token:
            return {}, "missing token"
        try:
            kid = jwt.get_unverified_header(token).get("kid")
        except jwt.InvalidTokenError:
            return {}, "invalid token"
        if not kid:
            return {}, "token missing kid"
        try:
            keys = self._jwks()
        except Exception:
            return {}, "jwks unavailable"
        pem = keys.get(kid)
        if not pem:
            return {}, "unknown kid"
        try:
            claims = jwt.decode(token, pem, algorithms=["RS256"],
                                audience=self.aud, issuer=self.iss)
        except jwt.ExpiredSignatureError:
            return {}, "token expired"
        except jwt.InvalidAudienceError:
            return {}, "invalid audience"
        except jwt.InvalidIssuerError:
            return {}, "invalid issuer"
        except jwt.InvalidTokenError:
            return {}, "invalid token"
        return claims, None


# 每个 aud 一个单例, 保住 JWKS 缓存跨请求复用
_verifiers: dict[str, FITVerifier] = {}
_verifier_lock = threading.Lock()


def verify_request(token: str) -> tuple[dict, str | None]:
    aud = os.getenv("FORGE_APP_ID", DEFAULT_APP_ID)
    with _verifier_lock:
        if aud not in _verifiers:
            _verifiers[aud] = FITVerifier(aud=aud)
    return _verifiers[aud].verify(token)
