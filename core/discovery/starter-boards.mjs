// Curated public ATS starter packs and instant zero-AI relevance pre-ranking
// for discovered roles. No network calls, no private facts ever leave the workspace.
import { isPrivate, roleById } from '../evidence/facts.mjs';
import { extractKeywords, hasTerm } from '../jobs/keywords.mjs';
import { comparable } from '../text.mjs';

export const STARTER_PACKS = [
  {
    id: 'ai-cloud',
    name: 'AI & Cloud',
    summary: 'Public boards from AI labs and cloud infrastructure companies.',
    companies: [
      { name: 'Anthropic', url: 'https://boards.greenhouse.io/anthropic' },
      { name: 'OpenAI', url: 'https://jobs.ashbyhq.com/openai' },
      { name: 'Databricks', url: 'https://boards.greenhouse.io/databricks' },
      { name: 'Cloudflare', url: 'https://boards.greenhouse.io/cloudflare' },
      { name: 'Vercel', url: 'https://boards.greenhouse.io/vercel' },
    ],
  },
  {
    id: 'devtools',
    name: 'Developer Tools',
    summary: 'Engineering-focused product and platform teams.',
    companies: [
      { name: 'Linear', url: 'https://jobs.ashbyhq.com/linear' },
      { name: 'GitLab', url: 'https://boards.greenhouse.io/gitlab' },
      { name: 'Figma', url: 'https://boards.greenhouse.io/figma' },
      { name: 'PostHog', url: 'https://jobs.ashbyhq.com/posthog' },
      { name: 'Datadog', url: 'https://boards.greenhouse.io/datadog' },
    ],
  },
  {
    id: 'fintech',
    name: 'Fintech & Payments',
    summary: 'Financial infrastructure, billing, and consumer finance.',
    companies: [
      { name: 'Stripe', url: 'https://boards.greenhouse.io/stripe' },
      { name: 'Ramp', url: 'https://jobs.ashbyhq.com/ramp' },
      { name: 'Plaid', url: 'https://jobs.lever.co/plaid' },
      { name: 'Brex', url: 'https://boards.greenhouse.io/brex' },
      { name: 'Mercury', url: 'https://boards.greenhouse.io/mercury' },
    ],
  },
  {
    id: 'robotics-hardware',
    name: 'Robotics & Hardware',
    summary: 'Autonomy, robotics, aerospace, and physical engineering.',
    companies: [
      { name: 'Anduril', url: 'https://jobs.lever.co/anduril' },
      { name: 'Figure', url: 'https://boards.greenhouse.io/figureai' },
      { name: 'Skydio', url: 'https://boards.greenhouse.io/skydio' },
      { name: 'Zipline', url: 'https://boards.greenhouse.io/flyzipline' },
      { name: 'Samsara', url: 'https://boards.greenhouse.io/samsara' },
    ],
  },
  {
    id: 'data-saas',
    name: 'Data & SaaS',
    summary: 'Analytics, collaboration, and enterprise software.',
    companies: [
      { name: 'Notion', url: 'https://jobs.ashbyhq.com/notion' },
      { name: 'Airbnb', url: 'https://boards.greenhouse.io/airbnb' },
      { name: 'Discord', url: 'https://boards.greenhouse.io/discord' },
      { name: 'Airtable', url: 'https://boards.greenhouse.io/airtable' },
      { name: 'dbt Labs', url: 'https://boards.greenhouse.io/dbtlabsinc' },
    ],
  },
];

const ROLE_STOP = new Set('the and for with from senior staff principal lead junior associate intern engineer developer manager analyst specialist coordinator director head vp chief of in at to a an'.split(' '));

function candidateSignals(state) {
  const visibleFacts = (state.facts || []).filter(f => !isPrivate(state, f));
  const corpus = visibleFacts.map(f => {
    const role = f.roleId ? roleById(state, f.roleId) : null;
    return [f.text, role?.title, role?.org].filter(Boolean).join(' ');
  }).join('\n');
  const keywords = extractKeywords(corpus, { limit: 60 });
  const titleWords = new Set(
    [state.profile?.targetTitles || '', ...(state.roles || []).map(r => r.title || '')]
      .join(' ')
      .toLowerCase()
      .match(/[a-z0-9+#.-]{2,}/g)
      ?.filter(w => !ROLE_STOP.has(w)) || [],
  );
  return { keywords, titleWords, hasRecord: visibleFacts.length > 0 };
}

// Instant local relevance score (0–100) + top matched terms for each discovered opening.
export function rankDiscovered(jobs, state) {
  const { keywords, titleWords, hasRecord } = candidateSignals(state);
  if (!hasRecord) return jobs.map(j => ({ ...j, relevance: { score: null, terms: [] } }));
  return jobs.map(job => {
    const hay = `${job.title || ''}\n${job.description || ''}`;
    const titleLower = comparable(job.title || '');
    const matchedKeywords = keywords.filter(k => hasTerm(hay, k));
    const titleHits = [...titleWords].filter(w => titleLower.includes(w));
    const score = Math.min(100, matchedKeywords.length * 14 + titleHits.length * 18);
    const terms = [...new Set([...matchedKeywords, ...titleHits])].slice(0, 4);
    return { ...job, relevance: { score, terms } };
  });
}
