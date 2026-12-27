# codegeist-audit-qa

**Audit-grade knowledge Q&A for Confluence** — Codegeist 2026 submission (Atlassian Forge). Every answer cites its sources, RBAC intercepts what you shouldn't see, and the audit trail is tamper-evident.

Ask questions against Confluence; get cited answers with a verifiable trust chain.

## What it does

- **Teamwork Graph context** — retrieval across the Confluence Teamwork Graph
- **RAG with RBAC interception** — permission checks before content reaches the model
- **Source citations** — every answer points back to where it came from
- **Tamper-evident audit trail** — every access is logged, hash-chained, and verifiable

## Repository layout

- `audit-qa/` — the Forge app implementation
- `00_定稿v1.md` — final v1 design doc (Chinese)

## Evaluation discipline

Audit-grade claims are measured, not promised — the same evaluation discipline as [meridian-pay-kb](https://github.com/summersalt827/meridian-pay-kb) (337 assertions across ten suites, adversarial red-team).

## License

MIT
