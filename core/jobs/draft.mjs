// Tailoring, stage 2: wording. The lines are already chosen (select.mjs); here a model
// words them for this job, and each line has to earn its place against the record or the
// candidate's own words stay. Nothing is saved until the end, so an error at any step
// leaves the previous draft exactly as it was.
import { comparable, quoteIn, sameText } from '../text.mjs';
import { UserError } from '../workspace.mjs';
import { checkClaim } from '../evidence/claims.mjs';
import { assessNode, recordTexts } from '../evidence/provenance.mjs';
import { capture } from '../evidence/deps.mjs';
import { factById, isPrivate, roleById } from '../evidence/facts.mjs';
import { allNodes, findNode, makeLetter, makeNode, nodeLists } from '../documents/model.mjs';
import { shownNodes, shownSections } from '../documents/template.mjs';
import { answersData, candidateData, jobData } from './evaluate.mjs';
import { nextToDrop, rankFacts, selectForJob } from './select.mjs';
import { acceptRewrite, HUMANIZE, mergeRewrite, repeatsResume, tells } from './wording.mjs';

export const DRAFT = `Word this candidate's application for the job. Return {"lines": [{"id": string, "text": string}], "summary": {"text": string, "factIds": string[]}, "letter": {"greeting": string, "paragraphs": [{"text": string, "factIds": string[]}]}}.
"lines" covers every item in INPUT.lines, by id. Each one stays about the same accomplishment. Bring forward the part this job cares about, start with a verb, keep every figure and every named tool, and stay within about the same length. Never raise the degree of ownership: "helped", "supported" and "contributed" stay that way. Use the posting's word for a thing only when the record already describes that same thing. Return the text unchanged when it is already right.
"summary" is two or three short lines about this candidate for this job, using only INPUT.record, with the ids it rests on. No "I".
"letter" is 3 or 4 paragraphs, 200 to 300 words in all, first person, to a person who has the resume beside them. Do not restate resume lines. Say why this job at this company, using only what the posting says about them, then tell one or two things the candidate did as short accounts: what the situation was, what they did, what changed. Where INPUT.record or INPUT.answers does not say, leave it out. Mention a real gap only if it is a must-have, and only as what the record shows. Every paragraph lists the ids it rests on in "factIds". No address block, no sign-off. "greeting" names a person only when the posting names who is hiring.
When INPUT.voice is present, match how that person writes and do not copy what it says.`;
export const REPAIR = `Some cover letter paragraphs have problems, listed in INPUT.paragraphs. Rewrite only those. Return {"paragraphs": [{"id": string, "text": string, "factIds": string[]}]}. Remove or correct what "problems" names, using only INPUT.record and INPUT.answers. When a sentence repeats a resume line, say what was behind it instead, or cut it.`;
export const REVIEW = `Read this application as a careful hiring manager would. INPUT.items are its lines and letter paragraphs, with the record each rests on. Return {"notes": [{"id": string, "note": string}]}: at most 5, only for a line that says something its evidence does not, contradicts another line, or is unclear. One plain sentence each, naming the problem. Return an empty list when there is nothing worth fixing. Do not comment on style or suggest additions.`;

const line = v => String(v ?? '').replace(/\s+/g, ' ').trim();
const personIn = (greeting, posting) => { const m = line(greeting).match(/^Dear ((?:\p{Lu}[\p{L}.'’-]+\s?){1,4}),?$/u); return m && !/team|manager|recruit|committee|sir|madam/i.test(m[1]) && quoteIn(posting, m[1].trim()) ? `Dear ${m[1].trim()},` : 'Dear Hiring Team,'; };

// Lines the candidate wrote, confirmed or switched on or off stay theirs through a redraft.
export const isTheirs = node => node.origin === 'you' || Boolean(node.confirmed);
export function carryOver(previous, next) {
  if (!previous) return 0;
  let kept = 0;
  const entryOf = doc => new Map(doc.sections.flatMap(s => s.entries).map(e => [e.roleId, e]));
  const nextEntries = entryOf(next);
  // Switched on or off by hand: the choice stands.
  for (const { list, entry } of nodeLists(previous)) {
    for (const node of list) if (node.pinned && !isTheirs(node)) for (const twin of allNodes(next)) if (twin.factIds.length && twin.factIds.some(f => node.factIds.includes(f))) Object.assign(twin, { hidden: node.hidden, pinned: true });
    if (entry?.pinned && nextEntries.has(entry.roleId)) Object.assign(nextEntries.get(entry.roleId), { hidden: entry.hidden, pinned: true });
  }
  for (const s of previous.sections) if (s.pinned) { const twin = next.sections.find(x => x.type === s.type); if (twin) Object.assign(twin, { hidden: s.hidden, pinned: true, title: s.title }); }
  for (const { list, entry, section } of nodeLists(previous)) list.forEach((node, index) => {
    if (!isTheirs(node)) return;
    const twin = node.factIds.length ? allNodes(next).find(n => n.factIds.some(f => node.factIds.includes(f))) : null;
    if (twin) { const place = findNode(next, twin.id); place.list[place.index] = structuredClone(node); }
    else if (entry) { const target = nextEntries.get(entry.roleId); if (target) { target.bullets.splice(Math.min(index, target.bullets.length), 0, structuredClone(node)); target.hidden = false; } else { const s = next.sections.find(x => x.type === section.type); s?.entries.push(structuredClone(entry)); } }
    else { let s = next.sections.find(x => x.type === section.type); if (!s) next.sections.push(s = { ...structuredClone(section), lines: [] }); s.lines.splice(Math.min(index, s.lines.length), 0, structuredClone(node)); }
    kept++;
  });
  for (const section of previous.sections) for (const entry of section.entries) { const twin = nextEntries.get(entry.roleId); if (twin && entry.confirmed) Object.assign(twin, { title: entry.title, org: entry.org, location: entry.location, dates: entry.dates, confirmed: entry.confirmed }); }
  if (previous.arranged) {
    // Their order too: known items keep their places and new ones follow.
    const by = (list, before, key) => { const at = new Map(before.map((x, i) => [key(x), i])); list.sort((a, b) => (at.get(key(a)) ?? 999) - (at.get(key(b)) ?? 999)); };
    by(next.sections, previous.sections, s => s.type);
    for (const s of next.sections) by(s.entries, previous.sections.flatMap(x => x.entries), e => e.roleId);
    const nodeKey = n => n.factIds[0] || n.id;
    for (const { list, entry, section } of nodeLists(next)) { const before = [...nodeLists(previous)].find(p => entry ? p.entry?.roleId === entry.roleId : !p.entry && p.section.type === section.type); if (before) by(list, before.list, nodeKey); }
    next.arranged = true;
  }
  next.format = structuredClone(previous.format);
  return kept;
}

export function carryLetter(previous, next) {
  let kept = 0;
  previous.paragraphs.forEach((n, i) => { if (!isTheirs(n)) return; kept++; if (i < next.paragraphs.length) next.paragraphs[i] = structuredClone(n); else next.paragraphs.push(structuredClone(n)); });
  Object.assign(next, { closing: previous.closing, format: structuredClone(previous.format) });
  if (previous.greeting !== 'Dear Hiring Team,') next.greeting = previous.greeting;
  return kept;
}

// ask(task, instruction, data) -> object. fit(doc) -> { pages, format } from a real render.
export async function draftApplication(state, job, { ask, signal, onStage = () => {}, measure = null, pages = 1 }) {
  const report = { reworded: 0, kept: [], yours: 0, notes: [], hidden: 0 };
  const previousLetter = job.letter;
  onStage('Choosing what belongs on the page');
  const { doc: resume, picked } = selectForJob(state, job, { pages });
  report.yours = carryOver(job.resume, resume);

  const candidate = candidateData(state), voice = state.profile.voice || undefined;
  const record = [...recordTexts(state), ...answersData(job).map(a => a.answer)], employer = [job.company, job.title, job.location].filter(Boolean);
  const lines = shownSections(resume).filter(s => ['work', 'project', 'volunteer'].includes(s.type)).flatMap(s => s.entries).flatMap(e => e.bullets).filter(n => n.origin === 'record');
  onStage('Writing the first draft');
  const raw = await ask('draft', DRAFT, {
    job: jobData(job), requirements: (job.evaluation?.requirements || []).map(({ text, importance, status, factIds }) => ({ text, importance, status, factIds })),
    lines: lines.map(n => ({ id: n.id, text: n.text })), ...candidate, answers: answersData(job), voice,
  }, { signal });

  // Resume lines, one at a time: a rewording that does not hold up costs only itself.
  const reworded = new Map((Array.isArray(raw?.lines) ? raw.lines : []).map(l => [l?.id, line(l?.text)]));
  for (const node of lines) {
    const text = reworded.get(node.id), live = findNode(resume, node.id)?.node;
    if (!live || !text || sameText(text, live.text)) continue;
    const facts = live.factIds.map(f => factById(state, f)).filter(Boolean);
    const check = checkClaim(text, { linked: facts.map(f => f.text), record, posting: job.description, employer });
    if (check.rating !== 'balanced') { report.kept.push({ id: live.id, why: check.signals.find(s => s.rating === check.rating)?.detail || '' }); continue; }
    live.text = text; live.origin = 'ai'; report.reworded++;
  }
  // The summary: a supported one, or the candidate's own.
  const summary = resume.sections.find(s => s.type === 'summary'), draftSummary = line(raw?.summary?.text);
  const cited = ids => [...new Set((Array.isArray(ids) ? ids : []).filter(f => { const x = factById(state, f); return x && !isPrivate(state, x); }))];
  if (draftSummary && !summary?.lines.some(isTheirs)) {
    const factIds = cited(raw.summary.factIds), node = makeNode(draftSummary, { origin: 'ai', factIds });
    const rating = assessNode(state, job, node).rating;
    if (rating === 'balanced' || rating === 'undersold') {
      if (summary) { summary.lines.forEach(n => { n.hidden = true; }); summary.lines.unshift(node); }
      else resume.sections.unshift({ id: `s_${node.id.slice(2)}`, type: 'summary', title: 'Summary', hidden: false, entries: [], lines: [node] });
    } else report.kept.push({ id: summary?.lines[0]?.id || null, why: 'The new summary claimed more than your record shows, so yours was kept.' });
  }

  // The letter. Paragraphs the candidate wrote stay where they are.
  const letter = makeLetter({ format: resume.format, greeting: personIn(raw?.letter?.greeting, job.description) });
  letter.paragraphs = (Array.isArray(raw?.letter?.paragraphs) ? raw.letter.paragraphs : []).slice(0, 6).map(p => makeNode(p?.text, { origin: 'ai', factIds: cited(p?.factIds) })).filter(n => n.text);
  if (!letter.paragraphs.length) { if (previousLetter?.paragraphs.length) letter.paragraphs = structuredClone(previousLetter.paragraphs); else throw new UserError('The draft came back without a letter. Try again.', { status: 502, code: 'unreadable' }); }
  else if (previousLetter) report.yours += carryLetter(previousLetter, letter);

  const problemsOf = node => {
    const seen = assessNode(state, job, node, { letter: true }), list = ['stretched', 'unsupported'].includes(seen.rating) ? seen.signals.filter(s => s.rating !== 'balanced').map(s => s.detail) : [];
    return [...list, ...repeatsResume(node.text, shownNodes(resume).map(n => n.text)).map(s => `This repeats a resume line: “${s}”`)];
  };
  const optional = async (label, work) => { try { await work(); } catch (error) { if (signal?.aborted || error.code === 'stopped') throw error; report.notes.push(`${label} did not finish (${error.message.replace(/\.$/, '')}), so the draft is shown without it.`); } };
  const faulty = letter.paragraphs.filter(n => !isTheirs(n)).map(n => ({ n, problems: problemsOf(n) })).filter(x => x.problems.length);
  if (faulty.length) await optional('Correcting the letter', async () => {
    onStage('Correcting the letter');
    const fixed = await ask('repair', REPAIR, { job: jobData(job), record: candidate.record, answers: answersData(job), paragraphs: faulty.map(({ n, problems }) => ({ id: n.id, text: n.text, problems })) }, { signal });
    for (const { n, problems } of faulty) {
      const item = (fixed?.paragraphs || []).find(p => p?.id === n.id), text = line(item?.text);
      if (!text) continue;
      const candidateNode = { ...n, text, factIds: cited(item.factIds).length ? cited(item.factIds) : n.factIds };
      // Kept only when it is better than what it replaces.
      if (problemsOf(candidateNode).length < problems.length) Object.assign(n, candidateNode);
    }
  });

  // The humanizer looks at the letter, and at resume lines that show a tell.
  const items = [...letter.paragraphs.filter(n => n.origin === 'ai').map(n => ({ n, kind: 'letter' })), ...shownNodes(resume).filter(n => n.origin === 'ai' && tells(n.text).length).map(n => ({ n: findNode(resume, n.id).node, kind: 'resume' }))];
  if (items.length) await optional('The plain-language pass', async () => {
    onStage('Making it sound like you');
    const reply = await ask('humanize', HUMANIZE, { items: items.map(({ n, kind }) => ({ id: n.id, kind, text: n.text })), voice }, { signal });
    for (const { n, kind } of items) {
      const text = line((reply?.items || []).find(i => i?.id === n.id)?.text);
      if (!text) continue;
      const merged = kind === 'letter' ? mergeRewrite(n.text, text) : acceptRewrite(n.text, text).ok ? { text } : { text: n.text };
      if (problemsLess(state, job, { ...n, text: merged.text }, n, kind)) n.text = merged.text;
    }
  });
  await optional('The second read', async () => {
    onStage('Reading it over');
    const all = [...shownNodes(resume).filter(n => n.origin !== 'record'), ...letter.paragraphs];
    const reply = await ask('review', REVIEW, { job: jobData(job), items: all.map(n => ({ id: n.id, text: n.text, evidence: n.factIds.map(f => { const x = factById(state, f); return x && !isPrivate(state, x) ? [x.text, roleById(state, x.roleId)?.org].filter(Boolean).join(' (') + (roleById(state, x.roleId)?.org ? ')' : '') : null; }).filter(Boolean) })) }, { signal });
    for (const note of (Array.isArray(reply?.notes) ? reply.notes : []).slice(0, 5)) { const node = (findNode(resume, note?.id) || findNode(letter, note?.id))?.node; if (node && line(note.note)) node.note = line(note.note).slice(0, 240); }
  });

  if (measure) { onStage('Fitting the page'); report.hidden = await settleOnPage(state, job, resume, measure, pages); }
  const used = [...allNodes(resume), ...letter.paragraphs].flatMap(n => n.factIds.map(f => `fact:${f}`));
  return { resume, letter, picked, report, deps: capture(state, job, ['posting', ...used]) };
}
const problemsLess = (state, job, after, before, kind) => { const order = ['balanced', 'undersold', 'stretched', 'unsupported'], rate = n => order.indexOf(assessNode(state, job, n, { letter: kind === 'letter' }).rating); return rate(after) <= rate(before) && comparable(after.text).length > 0; };

// The rendered page decides. Mild tightening is tried first; then the least relevant
// lines are switched off (never deleted), so any of them is one click away.
async function settleOnPage(state, job, resume, measure, pages) {
  const rank = rankFacts(state, job), scoreOf = n => isTheirs(n) ? 99 : Math.max(0, ...n.factIds.map(f => rank.get(f)?.score || 0));
  let hidden = 0;
  for (let guard = 0; guard < 40; guard++) {
    const now = await measure(resume);
    if (now.pages <= pages) return hidden;
    if (now.easyFormat) { resume.format = now.easyFormat; return hidden; }
    const drop = nextToDrop(resume, scoreOf);
    if (!drop) return hidden;
    for (const item of drop.hide) { item.hidden = true; hidden++; }
  }
  return hidden;
}
