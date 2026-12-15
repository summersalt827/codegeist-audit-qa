import api from '@forge/api';

const OP_PREFIX = 'auditqa_';
const PAGE_SIZE = 25;
const DEFAULT_MAX_PAGES = 2;
const MAX_RETRIES = 3;
const TRANSIENT = /RATE_LIMIT|THROTTL|429|502|503|504/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isTransient(error) {
  if (!error) return false;
  return TRANSIENT.test(error);
}

function classifyError(json, status) {
  const errors = Array.isArray(json?.errors) ? json.errors : [];
  if (errors.length > 0) {
    const e = errors[0];
    return (
      e.message ||
      e.extensions?.classification ||
      e.extensions?.errorType ||
      'graphql-error'
    );
  }
  if (status >= 400) return `http-${status}`;
  return null;
}

function buildQueryText(opName, body) {
  if (!body.includes('query OP')) {
    throw new Error('TWG query body must contain the "query OP" placeholder');
  }
  return body.replace('query OP', `query ${opName}`);
}

async function twgCall(opName, body, variables) {
  const text = buildQueryText(OP_PREFIX + opName, body);

  let attempt = 0;
  while (true) {
    const res = await api
      .asUser()
      .requestTeamworkGraph(text, variables, OP_PREFIX + opName);
    const json = await res.json().catch(() => null);
    const error = classifyError(json, res.status);

    if (error && isTransient(error) && attempt < MAX_RETRIES) {
      const backoff = Math.min(1200, 200 * 2 ** attempt) + Math.floor(Math.random() * 250);
      await sleep(backoff);
      attempt += 1;
      continue;
    }

    return { ok: !error, data: json?.data || null, error };
  }
}

async function paginate(opName, body, variables, maxPages = DEFAULT_MAX_PAGES) {
  const nodes = [];
  let after = null;

  for (let page = 0; page < maxPages; page += 1) {
    const r = await twgCall(opName, body, {
      ...variables,
      first: PAGE_SIZE,
      after,
    });
    if (!r.ok) {
      return { ok: nodes.length > 0, nodes, complete: false, error: r.error };
    }

    const root = Object.values(r.data)[0];
    const edges = root?.edges || [];
    edges.forEach((edge) => {
      if (edge?.node) nodes.push(edge.node);
    });

    const pageInfo = root?.pageInfo;
    if (!pageInfo?.hasNextPage || !pageInfo?.endCursor) {
      return { ok: true, nodes, complete: true };
    }
    after = pageInfo.endCursor;
  }
  return { ok: true, nodes, complete: false, error: 'stopped-after-max-pages' };
}

const PAGE_RELATIONS_QUERY = `
query OP($id: ID!) {
  confluencePageLinkedConfluencePages(id: $id) {
    edges {
      node {
        __typename
        ... on ConfluencePage { id title }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

const PAGE_CONTRIBUTORS_QUERY = `
query OP($id: ID!) {
  confluencePageContributors(id: $id) {
    edges {
      node {
        __typename
        ... on AtlassianUser { id }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

const PAGE_OWNERS_QUERY = `
query OP($id: ID!) {
  confluencePageOwners(id: $id) {
    edges {
      node {
        __typename
        ... on AtlassianUser { id }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

// TWG 需要完整 ARI（12/14 诊断：Invalid ARI string）；cloudId 由前端 view.getContext 传入
function pageAri(cloudId, pageId) {
  return `ari:cloud:confluence::${cloudId}/page/${pageId}`;
}

export async function getPageRelations(pageId, cloudId) {
  const ari = pageAri(cloudId, pageId);
  const [linked, contributors, owners] = await Promise.all([
    paginate('pageRelations', PAGE_RELATIONS_QUERY, { id: ari }),
    paginate('pageContributors', PAGE_CONTRIBUTORS_QUERY, { id: ari }),
    paginate('pageOwners', PAGE_OWNERS_QUERY, { id: ari }),
  ]);
  return {
    linkedPages: linked.ok ? linked.nodes : [],
    contributors: contributors.ok ? contributors.nodes : [],
    owners: owners.ok ? owners.nodes : [],
    errors: [linked.error, contributors.error, owners.error].filter(Boolean),
  };
}
