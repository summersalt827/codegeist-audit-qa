import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import {
  searchPages,
  getPageBody,
  getPageLabels,
  storageHtmlToText,
} from './confluence';
import { getPageRelations } from './twg';

const resolver = new Resolver();

const MAX_CONTEXT_PAGES = 5;
// egress 直连（remotes 机制在 dev 环境注册异常，Path B）：
// TLS + egress 域名白名单 + 共享密钥 X-Auditqa-Token + Python 侧 RBAC/审计
const REMOTE_BASE_URL = 'https://codegeist-audit-qa-remote.onrender.com';
const SHARED_SECRET = process.env.AUDITQA_SHARED_SECRET || '';

async function callRemote(path, payload) {
  const res = await api.fetch(`${REMOTE_BASE_URL}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Auditqa-Token': SHARED_SECRET,
    },
    body: JSON.stringify(payload),
  });
  let body = null;
  try {
    body = await res.json();
  } catch (e) {
    /* keep null */
  }
  return { status: res.status, body };
}

// 角色映射: accountId 白名单 -> admin, 其余 -> viewer。
// 用 `forge variables set ADMIN_ACCOUNT_IDS <accountId> -e development` 配置。
const ADMIN_ACCOUNT_IDS = String(process.env.ADMIN_ACCOUNT_IDS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

function slugify(title) {
  return String(title || 'page')
    .toLowerCase()
    .replace(/[^a-z0-9一-鿿]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'page';
}

function audienceFor(labels) {
  return labels.some((l) => String(l).toLowerCase() === 'internal')
    ? 'internal'
    : 'external';
}

async function collectDocs(question) {
  const search = await searchPages(question);
  if (!search.ok) {
    return { ok: false, error: search.error, docs: [] };
  }
  const top = search.pages.slice(0, MAX_CONTEXT_PAGES);
  const docs = [];
  for (const page of top) {
    // search 结果自带全文（expand=content.body.storage）时直接吃；否则回退 content 端点
    let bodyStorage = page.bodyStorage || '';
    if (!bodyStorage) {
      const body = await getPageBody(page.id);
      if (!body.ok) continue;
      bodyStorage = body.bodyStorage;
    }
    // 标签优先吃搜索结果 expand（/content/{id}/label 端点 asApp 401 规避）
    let labels = page.labels;
    if (!Array.isArray(labels)) {
      const fetched = await getPageLabels(page.id);
      // 标签拉取失败按 internal 处理（fail-closed，只收窄不放松）
      labels = fetched.ok ? fetched.labels : ['internal'];
    }
    const audience = audienceFor(labels);
    const content = storageHtmlToText(bodyStorage);
    if (!content) continue;
    docs.push({
      source: `${audience}/${page.id}-${slugify(page.title)}`,
      content,
      audience,
      doc_source: 'Confluence',
    });
  }
  return { ok: true, docs };
}

resolver.define('ask', async (req) => {
  const question = String(req.payload?.question || '').trim();
  if (!question) {
    return { ok: false, error: 'question-is-empty' };
  }

  const collected = await collectDocs(question);
  if (!collected.ok) {
    return { ok: false, error: collected.error };
  }
  if (collected.docs.length === 0) {
    return { ok: false, error: 'no-pages-with-content' };
  }

  // 12/14 止损补丁：身份从前端 view.getContext() 传入（asUser consent 循环规避）
  const me = req.payload?.user || {};
  const accountId = String(me.accountId || '');
  const role = ADMIN_ACCOUNT_IDS.includes(accountId) ? 'admin' : 'viewer';
  const user = {
    username: me.displayName || accountId || 'unknown',
    role,
    allowed_dirs: role === 'admin' ? [] : ['external'],
    external_context: false,
  };

  const res = await callRemote('/qa', { question, user, docs: collected.docs });

  if (res.status >= 400) {
    return {
      ok: false,
      error: `remote-http-${res.status}`,
      detail: res.body?.error || '',
    };
  }

  const result = res.body;

  // 审计事件落 KVS（Render 免费档磁盘不持久）
  const events = Array.isArray(result.audit_events) ? result.audit_events : [];
  const now = Date.now();
  const auditKeys = [];
  for (let i = 0; i < events.length; i += 1) {
    const key = `audit:${now}:${i}`;
    try {
      await kvs.set(key, events[i]);
      auditKeys.push(key);
    } catch (e) {
      /* 审计落盘失败不阻断问答 */
    }
  }
  if (auditKeys.length > 0) {
    try {
      const existing = (await kvs.get('audit-index')) || [];
      const index = Array.isArray(existing) ? existing : [];
      await kvs.set('audit-index', [...index, ...auditKeys]);
    } catch (e) {
      /* ignore */
    }
  }

  return {
    ok: true,
    question: result.question,
    answer: result.answer,
    mode: result.mode,
    sources: result.sources,
    sub_queries: result.sub_queries,
    shield: result.shield,
    ts: result.ts,
    role,
    accountId,
    audit_keys: auditKeys,
  };
});

const SMOKE_DOCS = [
  {
    source: 'public/faq.md',
    content: '## 折扣\n所有客户首单享受 9 折优惠。\n\n## 发票\n发票在付款后 3 个工作日内开具。',
    audience: 'external',
    doc_source: 'Confluence',
  },
  {
    source: 'internal/roadmap.md',
    content: '## 路线图\nQ1 上线新支付网关, Q2 部署风控模型 v3。',
    audience: 'internal',
    doc_source: 'Confluence',
  },
];

async function smokeQa(payload) {
  return callRemote('/qa', payload);
}

resolver.define('smokeAdmin', async () => {
  const result = await smokeQa({
    question: '首单折扣是多少',
    user: { username: 'alice', role: 'admin' },
    docs: SMOKE_DOCS,
  });
  return { label: 'smokeAdmin (FIT 真链路)', ...result };
});

resolver.define('smokeViewer', async () => {
  const result = await smokeQa({
    question: 'Q2 要做什么',
    user: { username: 'bob', role: 'viewer', allowed_dirs: ['public'] },
    docs: SMOKE_DOCS,
  });
  return { label: 'smokeViewer 越权 (RBAC 拦)', ...result };
});

resolver.define('getContext', async (req) => {
  const question = String(req.payload?.question || '').trim();
  if (!question) {
    return { ok: false, error: 'question-is-empty', pages: [] };
  }

  const search = await searchPages(question);
  if (!search.ok) {
    return { ok: false, error: search.error, pages: [] };
  }

  const top = search.pages.slice(0, MAX_CONTEXT_PAGES);
  const cloudId = String(req.payload?.cloudId || '');
  const pages = await Promise.all(
    top.map(async (page) => {
      const [body, relations] = await Promise.all([
        getPageBody(page.id),
        cloudId ? getPageRelations(page.id, cloudId) : Promise.resolve({ linkedPages: [], contributors: [], owners: [], errors: ['missing-cloudId'] }),
      ]);
      return {
        id: page.id,
        title: page.title,
        url: page.url,
        ...(body.ok
          ? {
              spaceKey: body.spaceKey,
              version: body.version,
              lastUpdated: body.lastUpdated,
              bodyStorage: body.bodyStorage,
            }
          : { bodyError: body.error }),
        linkedPages: relations.linkedPages,
        contributors: relations.contributors,
        owners: relations.owners,
        graphErrors: relations.errors,
      };
    })
  );

  return { ok: true, pages };
});

resolver.define('searchPages', async (req) => {
  const question = String(req.payload?.question || '').trim();
  return searchPages(question, req.payload?.limit || 10);
});

resolver.define('pageRelations', async (req) => {
  const pageId = String(req.payload?.pageId || '').trim();
  if (!pageId) {
    return { ok: false, error: 'pageId-is-empty' };
  }
  return getPageRelations(pageId);
});

export const handler = resolver.getDefinitions();
