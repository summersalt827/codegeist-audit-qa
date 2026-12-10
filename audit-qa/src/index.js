import Resolver from '@forge/resolver';
import { searchPages, getPageBody } from './confluence';
import { getPageRelations } from './twg';

const resolver = new Resolver();

const MAX_CONTEXT_PAGES = 5;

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
  const pages = await Promise.all(
    top.map(async (page) => {
      const [body, relations] = await Promise.all([
        getPageBody(page.id),
        getPageRelations(page.id),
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
