# Audit Knowledge QA — a Codegeist 2026 Forge app

**Enterprise knowledge Q&A with audit-grade safety**: ask a question over Confluence; every sub-question passes Atlassian ACL + semantic RBAC; sensitive identifiers are masked before reaching the model; every answer is cited and every interaction is written to a tamper-proof audit log.

Built for **Codegeist 2026** (Specialized Industries — financial compliance), reusing the evaluation discipline of [meridian-pay-kb](https://github.com/summersalt827/meridian-pay-kb): 337 assertions, three-role RBAC matrix, `no_context` refusals.

## Architecture (three layers)

```
Confluence Custom UI macro (chat)
        │ asUser · Atlassian ACL = first filter
        ▼
Forge Resolver (Node) — Teamwork Graph search + Confluence content fetch
        │ egress (TLS + domain allowlist + shared secret)
        ▼
Python Remote (Render) — FIT JWT verification + RAG (BM25, min_score gate)
                          + semantic RBAC (second filter) + no_context
                          + audit events → Forge Storage KVS
```

- **No direct Atlassian access from Python** — the resolver is the only component with user context
- **Stateless remote** — knowledge base built in-memory per request; audit persists via KVS
- **Fails closed** — label fetch failure treats content as internal; unknown questions get a designed `no_context` card, never a hallucinated answer

## Repo layout

| Path | Contents |
|------|----------|
| `src/` | Forge resolver (`index.js`) + Confluence helpers + Custom UI (`App.js`) |
| `remote/` | Python remote: `app.py` (HTTP server), `fit.py` (FIT JWT), `remote_kb.py` (RAG + RBAC adapter), `kb_qa.py` / `shield.py` / `scorecard.py` (meridian engine, unchanged — 107 assertions intact) |
| `static/` | Custom UI resources |

## Local dev

```bash
forge tunnel                    # Forge side
cd remote && python app.py      # Python side (FORGE_DEV_NOAUTH=1 for local curl tests)
```

## Deployment

`remote/render.yaml` deploys the Python service to Render (free tier). Set `AUDITQA_SHARED_SECRET` on both Render and Forge (`forge variables set`), plus `LLM_API_KEY` on Render.

## Honest boundaries

- Egress from Forge is TLS + allowlist + shared secret — see the submission notes for the full security narrative
- Extract-only QA when no LLM key is configured; LLM synthesis when a key is present
- Cold start ~1 min on Render free tier — warm it before demos

Built solo with Claude Code for Codegeist 2026.
