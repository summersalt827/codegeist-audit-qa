#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""FIT 验证单测: 自签 RS256 token + 本地 JWKS (fetch_fn 注入, 不联网)。"""
from __future__ import annotations

import time
import unittest

import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from jwt.algorithms import RSAAlgorithm

import fit

APP_ID = "ari:cloud:ecosystem::app/00000000-0000-4000-8000-000000000000"
KID = "test-kid-rsa"


def make_keypair():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    priv_pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    return key, priv_pem


def make_jwks(pub_key) -> dict:
    jwk = RSAAlgorithm.to_jwk(pub_key, as_dict=True)
    jwk["kid"] = KID
    jwk["use"] = "sig"
    return {"keys": [jwk]}


def make_token(priv_pem, *, aud=APP_ID, iss=fit.ISS, exp=None, kid=KID):
    now = int(time.time())
    payload = {
        "aud": aud,
        "iss": iss,
        "iat": now,
        "exp": exp if exp is not None else now + 600,
        "sub": "test-account-id",
        "context": {"principal": {"id": "test-user"}},
    }
    return jwt.encode(payload, priv_pem, algorithm="RS256", headers={"kid": kid})


class TestFIT(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.key, cls.priv_pem = make_keypair()
        cls.verifier = fit.FITVerifier(
            aud=APP_ID, iss=fit.ISS, jwks_url="unused",
            fetch_fn=lambda: make_jwks(cls.key.public_key()),
        )

    def _verify(self, token):
        claims, err = self.verifier.verify(token)
        return claims, err

    def test_valid_token_passes(self):
        token = make_token(self.priv_pem)
        claims, err = self._verify(token)
        self.assertIsNone(err)
        self.assertEqual(claims["sub"], "test-account-id")
        self.assertEqual(claims["context"]["principal"]["id"], "test-user")

    def test_wrong_audience_rejected(self):
        token = make_token(self.priv_pem, aud="ari:cloud:ecosystem::app/other")
        _, err = self._verify(token)
        self.assertEqual(err, "invalid audience")

    def test_wrong_issuer_rejected(self):
        token = make_token(self.priv_pem, iss="forge/other-token")
        _, err = self._verify(token)
        self.assertEqual(err, "invalid issuer")

    def test_expired_rejected(self):
        token = make_token(self.priv_pem, exp=int(time.time()) - 60)
        _, err = self._verify(token)
        self.assertEqual(err, "token expired")

    def test_garbage_rejected(self):
        _, err = self._verify("not.a.jwt")
        self.assertEqual(err, "invalid token")

    def test_unknown_kid_rejected(self):
        token = make_token(self.priv_pem, kid="other-kid")
        _, err = self._verify(token)
        self.assertEqual(err, "unknown kid")

    def test_missing_token_rejected(self):
        _, err = self._verify("")
        self.assertEqual(err, "missing token")


if __name__ == "__main__":
    unittest.main()
