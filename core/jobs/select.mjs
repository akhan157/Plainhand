// Tailoring, stage 1: which records earn a place on the page for this job. No model. The
// order comes from the requirements they answer, and the amount from the room there is.
import { hasTerm, extractKeywords } from './keywords.mjs';

import { allNodes, masterResume } from '../documents/model.mjs';
import { pageSize } from '../documents/template.mjs';
import { cleanFormat } from '../documents/format.mjs';

export function rankFacts(state, job) {
  const terms = extractKeywords(job.description, { limit: 40 }), order = new Map(state.roles.filter(r => r.kind === 'work').map((r, i) => [r.id, i])), out = new Map();
  for (const fact of state.facts) {
    let score = 0; const reasons = [];
    for (const r of job.evaluation?.requirements || []) if (r.factIds.includes(fact.id)) { score += (r.importance === 'must' ? 6 : 3) * (r.status === 'met' ? 1 : 0.6); reasons.push(r.text); }
    const hits = terms.filter(t => hasTerm(fact.text, t));
    score += Math.min(4, hits.length * 1.25);
    if (hits.length) reasons.push(`Mentions ${hits.slice(0, 3).join(', ')}`);
    if (fact.metrics?.length) score += 0.75;
    if (order.has(fact.roleId)) score += Math.max(0, 1.2 - order.get(fact.roleId) * 0.4);
    out.set(fact.id, { score: +score.toFixed(2), reasons });
  }
  return out;
}

// Printed lines a document needs, by its own page style: close enough to decide what to
// draft. The final count always comes from the rendered PDF.
export function estimateLines(doc) {
  const f = cleanFormat(doc.format), [w, h] = pageSize(f), chars = Math.floor((w - f.margins.left - f.margins.right) * 72 / (f.font.size * 0.49));
  const line = f.font.size * f.font.lineHeight, room = Math.floor((h - f.margins.top - f.margins.bottom) * 72 / line);
  const wrap = (t, pad = 0) => Math.max(1, Math.ceil(t.length / (chars - pad)));
  let used = 3.4;
  for (const s of doc.sections) {
    const shown = [...s.lines, ...s.entries].filter(x => !x.hidden);
    if (s.hidden || !shown.length) continue;
    used += 1.7;
    for (const n of s.lines) if (!n.hidden) used += wrap((n.group || '') + n.text);
    for (const e of s.entries) if (!e.hidden) used += (e.org && (e.title || e.location) ? 2 : 1) + 0.4 + e.bullets.filter(b => !b.hidden).reduce((a, b) => a + wrap(b.text, 3) + 0.08, 0);
  }
  return { used, room };
}

export function selectForJob(state, job, { pages = 1, format } = {}) {
  const doc = masterResume(state, format), rank = rankFacts(state, job), scoreOf = n => Math.max(0, ...n.factIds.map(f => rank.get(f)?.score || 0));
  for (const section of doc.sections) {
    for (const entry of section.entries) {
      entry.bullets = entry.bullets.map((n, i) => ({ n, i })).sort((a, b) => scoreOf(b.n) - scoreOf(a.n) || a.i - b.i).map(x => x.n);
    }
    if (section.type === 'skill') section.lines.sort((a, b) => scoreOf(b) - scoreOf(a));
    // Only one summary is ever printed: the most relevant one.
    if (section.type === 'summary') section.lines.map((n, i) => ({ n, s: scoreOf(n), i })).sort((a, b) => b.s - a.s || a.i - b.i).slice(1).forEach(x => { x.n.hidden = true; });
  }
  trimToRoom(doc, scoreOf, pages);
  const picked = Object.fromEntries(allNodes(doc).filter(n => n.factIds.length).map(n => [n.factIds[0], { kept: !n.hidden, score: scoreOf(n), reasons: rank.get(n.factIds[0])?.reasons || [] }]));
  return { doc, picked, estimate: estimateLines(doc) };
}
// Hides the least relevant lines first. Every job keeps its heading and its best line, so
// no gap appears in a work history just to save room.
export function nextToDrop(doc, scoreOf) {
  const options = [];
  for (const s of doc.sections) if (!s.hidden) {
    s.entries.forEach((e, i) => {
      if (e.hidden) return;
      const shown = e.bullets.filter(b => !b.hidden), free = shown.filter(b => !b.pinned), floor = s.type === 'work' ? (i === 0 ? 2 : 1) : 0;
      if (shown.length > floor && free.length) { const n = free.reduce((a, b) => scoreOf(b) <= scoreOf(a) ? b : a); options.push({ hide: [n], cost: scoreOf(n) + (s.type === 'work' ? Math.max(0, 3 - shown.length) * 0.8 : 0) }); }
      else if (['project', 'volunteer'].includes(s.type) && !e.pinned && free.length === shown.length) options.push({ hide: [e], cost: 0.5 });
    });
    const lines = s.lines.filter(n => !n.hidden);
    if (s.type === 'credential' && lines.length > 1) { const n = lines.reduce((a, b) => scoreOf(b) <= scoreOf(a) ? b : a); options.push({ hide: [n], cost: scoreOf(n) + 1 }); }
  }
  return options.sort((a, b) => a.cost - b.cost)[0] || null;
}
export function trimToRoom(doc, scoreOf, pages = 1, allowance = 1.06) {
  for (let guard = 0; guard < 200; guard++) {
    const { used, room } = estimateLines(doc);
    if (used <= room * pages * allowance) return;
    const drop = nextToDrop(doc, scoreOf);
    if (!drop) return;
    for (const item of drop.hide) item.hidden = true;
  }
}
