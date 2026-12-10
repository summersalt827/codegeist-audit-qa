import api from '@forge/api';

function cqlEscape(text) {
  return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export async function searchPages(question, limit = 10) {
  const cql = `text ~ "${cqlEscape(question)}"`;
  const res = await api
    .asUser()
    .requestConfluence(route`/wiki/rest/api/search?cql=${cql}&limit=${limit}`);
  if (!res.ok) {
    return { ok: false, error: `confluence-search-http-${res.status}`, pages: [] };
  }
  const json = await res.json();
  const pages = (json.results || [])
    .filter((r) => r.content?.type === 'page')
    .map((r) => ({
      id: r.content.id,
      title: r.content.title,
      url: r.content._links?.base
        ? `${r.content._links.base}${r.content._links.webui}`
        : null,
    }));
  return { ok: true, pages };
}

export async function getPageBody(pageId) {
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
