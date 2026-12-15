# audit-qa remote — 无状态 RAG 问答服务

Codegeist 2026「审计级知识问答 Forge App」的 Python Remote（架构层 3，Render 自托管）。

Forge resolver（asUser）拉 Confluence 正文后 `invokeRemote` 调本服务；本服务按
请求内文档建内存 KB，跑 RAG + 语义 RBAC（第二层防御）+ no_context，返回回答、
来源与审计事件。**无状态**：不落磁盘（Render 免费档不持久），审计落 KVS 由
resolver 负责。

## 端点

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查（Render 探活） |
| POST | `/qa` | 问答；需 `Authorization: Bearer <FIT>` |

## 请求 / 响应

```jsonc
// POST /qa
{
  "question": "首单折扣是多少",
  "user": {                      // resolver 从 Atlassian ACL 映射（第一层过滤已做）
    "username": "alice",
    "role": "admin",             // admin | viewer | sales
    "allowed_dirs": ["public"],  // 受限角色可见的文档路径前缀
    "external_context": false    // 客户在场披露门
  },
  "docs": [                      // resolver 拉取的正文（按页面）
    {"source": "public/faq.md", "content": "## 折扣\n...",
     "audience": "external",     // external | internal，缺省 internal（默认安全）
     "doc_source": "Confluence"}
  ]
}
```

响应：`{question, answer, mode(llm|extractive|no_context), sources, user, ts,
sub_queries, shield, audit_events}`。`audit_events` 为本次问答的审计事件数组
（全掩码版本，字段 ts/user/role/question/source_docs/answer/answer_mode/
shield_stats），resolver 负责写入 Forge Storage KVS。

## FIT 验证

- JWKS：`https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json`（TTL 1h 缓存）
- `aud` = app.id、`iss` = `forge/invocation-token`；失败一律 401 + 原因串
- ⚠️ `FORGE_DEV_NOAUTH=1` 仅限本地验收，**Render 严禁设置**

## 本地运行

```bash
pip install -r requirements.txt
FORGE_DEV_NOAUTH=1 python3 app.py   # 端口 PORT 环境变量，默认 10000
bash acceptance.sh                  # 三镜头验收（另开终端）
python3 -m unittest test_fit -v     # FIT 单测
```

## 环境变量

| 变量 | 说明 |
|---|---|
| `FORGE_APP_ID` | aud 校验目标（缺省=本 app id） |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | OpenAI 兼容 LLM（DeepSeek 直连）；不配则抽取式回退 |
| `KB_MIN_SCORE` | 相关性门（默认 0.17，27 组标注标定，改前重跑 test_relevance） |

## 引擎来源

`kb_qa.py` / `shield.py` / `scorecard.py` / `outreach.py` 从 meridian-pay-kb
原样拷贝（107 断言背书），本服务只加 `app.py`（HTTP 层）、`fit.py`（FIT 验证）、
`remote_kb.py`（请求→摄入契约适配 + 审计事件抽象）。

## Render 部署

- **部署单元 = 本 `remote/` 目录作为仓库根**（`render.yaml` 在此根上自动识别）
- `LLM_API_KEY` 在 Render dashboard 填（`sync: false`），其余 env 已写入 render.yaml
- ⚠️ **严禁在 Render 设置 `FORGE_DEV_NOAUTH=1`**（FIT 校验必须开启）
- free plan 空闲自动休眠，Forge 首次 invokeRemote 冷启动约 ~1 分钟（demo 前先 curl 预热）
- 本地 SQLite 残留（kb_audit.db*）不入库；服务本身无状态不落盘
