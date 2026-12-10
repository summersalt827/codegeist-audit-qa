#!/usr/bin/env bash
# 三镜头验收 (API 层): ①RBAC 拦截 ②no_context ③审计事件随响应返回
# 用法: FORGE_DEV_NOAUTH=1 python3 app.py & 然后 bash acceptance.sh
# UI 浏览器实拍等 12/13-14 UI 段; 本脚本只验 API 行为。
set -euo pipefail
BASE="${BASE:-http://localhost:10000}"

DOCS='[
  {"source":"public/faq.md","content":"## 折扣\n所有客户首单享受 9 折优惠。\n\n## 发票\n发票在付款后 3 个工作日内开具。","audience":"external","doc_source":"Confluence"},
  {"source":"internal/roadmap.md","content":"## 路线图\nQ1 上线新支付网关, Q2 部署风控模型 v3。","audience":"internal","doc_source":"Confluence"}
]'

echo "== 镜头1: admin 问 public 文档 -> 命中+来源 =="
R1=$(curl -s -X POST "$BASE/qa" -H 'Content-Type: application/json' \
  -d "{\"question\":\"首单折扣是多少\",\"user\":{\"username\":\"alice\",\"role\":\"admin\"},\"docs\":$DOCS}")
echo "$R1" | python3 -c "
import json, sys
d = json.load(sys.stdin)
assert d['sources'] and d['mode'] != 'no_context', d
assert d['audit_events'][0]['user'] == 'alice', d['audit_events']
print('PASS mode=%s sources=%s audit=1' % (d['mode'], [s['path'] for s in d['sources']]))
"

echo "== 镜头2: viewer 问 internal 文档 -> RBAC 拦 no_context =="
R2=$(curl -s -X POST "$BASE/qa" -H 'Content-Type: application/json' \
  -d "{\"question\":\"Q2 要做什么\",\"user\":{\"username\":\"bob\",\"role\":\"viewer\",\"allowed_dirs\":[\"public\"]},\"docs\":$DOCS}")
echo "$R2" | python3 -c "
import json, sys
d = json.load(sys.stdin)
assert d['mode'] == 'no_context' and not d['sources'], d
print('PASS mode=no_context (越权分块未进入结果)')
"

echo "== 镜头3: 无关问题 -> no_context + 审计事件全字段 =="
R3=$(curl -s -X POST "$BASE/qa" -H 'Content-Type: application/json' \
  -d "{\"question\":\"今天天气怎么样\",\"user\":{\"username\":\"alice\",\"role\":\"admin\"},\"docs\":$DOCS}")
echo "$R3" | python3 -c "
import json, sys
d = json.load(sys.stdin)
assert d['mode'] == 'no_context', d
evs = d['audit_events']
assert len(evs) == 1, evs
need = {'ts','user','role','question','source_docs','answer','answer_mode','shield_stats'}
assert need <= set(evs[0]), evs[0]
print('PASS mode=no_context audit_events=1 全字段')
"

echo "ALL PASS"
