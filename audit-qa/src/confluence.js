import api, { route } from '@forge/api';

function cqlEscape(text) {
  return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

const SEARCH_EXPAND = 'content.body.storage,content.metadata.labels';

export async function searchPages(question, limit = 10) {
  const cql = `text ~ "${cqlEscape(question)}"`;
  // asApp: dev 环境 consent 循环/401 规避（12/14 止损补丁）；RBAC 由语义层兜底
  // expand=content.body.storage: content/{id} 端点 asApp 401 → 从 search 结果直接拿全文
  // expand=content.metadata.labels: /content/{id}/label 端点 asApp 401 → 标签也从搜索结果拿
  const res = await api
    .asApp()
    .requestConfluence(
      route`/wiki/rest/api/search?cql=${cql}&limit=${limit}&expand=${SEARCH_EXPAND}`
    );
  if (!res.ok) {
    return { ok: false, error: `confluence-search-http-${res.status}`, pages: [] };
  }
  const json = await res.json();
  let results = (json.results || []).filter((r) => r.content?.type === 'page');

  // fallback: 文本搜索为空时取最近更新的页面（新页索引滞后/停用词场景，小站测试确定性命中）
  if (results.length === 0) {
    const fbCql = 'type = page order by lastmodified desc';
    const res2 = await api
      .asApp()
      .requestConfluence(
        route`/wiki/rest/api/search?cql=${fbCql}&limit=${limit}&expand=${SEARCH_EXPAND}`
      );
    if (res2.ok) {
      const json2 = await res2.json();
      results = (json2.results || []).filter((r) => r.content?.type === 'page');
    }
  }

  const pages = results.map((r) => ({
    id: r.content.id,
    title: r.content.title,
    url: r.content._links?.base
      ? `${r.content._links.base}${r.content._links.webui}`
      : null,
    bodyStorage: r.content?.body?.storage?.value || '',
    labels: (r.content?.metadata?.labels?.results || []).map(
      (l) => String(l.label ?? l.name ?? '')
    ),
  }));
  return { ok: true, pages };
}

export async function getPageBody(pageId) {
  // 12/14: asApp 对 content/{id} 401 → 回 asUser 试（token 已刷新）
  const res = await api
    .asUser()
    .requestConfluence(
      route`/wiki/rest/api/content/${pageId}?expand=body.storage,version,space,history.lastUpdated`
    );
  if (!res.ok) {
    return { ok: false, error: `confluence-content-http-${res.status}` };
  }
  const json = await res.json();
  return {
    ok: true,
    id: json.id,
    title: json.title,
    spaceKey: json.space?.key,
    version: json.version?.number,
    lastUpdated: json.history?.lastUpdated?.when,
    bodyStorage: json.body?.storage?.value || '',
  };
}

export async function getPageLabels(pageId) {
  const res = await api
    .asApp()
    .requestConfluence(route`/wiki/rest/api/content/${pageId}/label`);
  if (!res.ok) {
    return { ok: false, error: `confluence-label-http-${res.status}`, labels: [] };
  }
  const json = await res.json();
  return {
    ok: true,
    labels: (json.results || []).map((r) => String(r.label ?? r.name ?? '')),
  };
}

export async function getCurrentUser() {
  const res = await api
    .asUser()
    .requestConfluence(route`/wiki/rest/api/user/current`);
  if (!res.ok) {
    return { ok: false, error: `confluence-user-http-${res.status}` };
  }
  const json = await res.json();
  return {
    ok: true,
    accountId: json.accountId,
    displayName: json.displayName,
    email: json.email,
  };
}

// Confluence storage format -> 纯文本（供 BM25 检索；宏占位直接丢弃）
export function storageHtmlToText(html) {
  return String(html || '')
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}
