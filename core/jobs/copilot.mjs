// One line, one request. The copilot never writes to the document: it returns a suggestion
// the candidate accepts, edits or ignores, already checked against the record.
import { comparable, words } from '../text.mjs';
import { UserError, id } from '../workspace.mjs';
import { factById, isPrivate, roleById } from '../evidence/facts.mjs';
import { assessNode } from '../evidence/provenance.mjs';
import { answersData, jobData } from './evaluate.mjs';
import { acceptRewrite, tells } from './wording.mjs';
import { makeNode } from '../documents/model.mjs';

const BASE = `INPUT.line is one line from the candidate's application. Return {"text": string, "note": string}. "note" says in under 12 words what you changed. Keep every figure, name and degree of ownership exactly as INPUT.evidence and INPUT.line have them, and add none. A resume line has no "I"; a letter paragraph is first person.`;
export const ACTIONS = {
  tighten: { label: 'Tighten', instruction: `${BASE}\nMake it shorter: cut filler and repetition and keep what was done and what changed. Aim for two thirds of the length.` },
  tailor: { label: 'Tailor to job', instruction: `${BASE}\nBring forward the part of the evidence INPUT.job and INPUT.requirements care about most, and use the posting's word for something only where the evidence describes that same thing. Say nothing the evidence does not.` },
  humanize: { label: 'Humanize', instruction: `${BASE}\nMake it read as if a specific person wrote it: plain verbs, concrete nouns, no sales words, no em dashes, no "not just X but Y", no trailing "-ing" claims of importance. When INPUT.voice is present, match how that person writes.` },
  evidence: { label: 'Check evidence', instruction: `${BASE}\nINPUT.problems lists what the record does not support. Rewrite the line so it says only what INPUT.evidence shows. Prefer the evidence's own wording.` },
};

// The records closest to a line, by the words they share.
export function closestFacts(state, text, limit = 4) {
  const want = new Set(words(text).filter(w => w.length > 3));
  return state.facts.filter(f => !isPrivate(state, f)).map(f => { const has = new Set(words(f.text)); return { fact: f, shared: [...want].filter(w => has.has(w)).length }; })
    .filter(x => x.shared >= 2).sort((a, b) => b.shared - a.shared).slice(0, limit).map(({ fact }) => ({ id: fact.id, text: fact.text, role: roleById(state, fact.roleId) ? [roleById(state, fact.roleId).title, roleById(state, fact.roleId).org].filter(Boolean).join(', ') : '' }));
}
// Instant, and works with no AI connected.
export function checkEvidence(state, job, node, letter) {
  const assessment = assessNode(state, job, node, { letter });
  const linked = node.factIds.map(f => factById(state, f)).filter(Boolean).map(f => ({ id: f.id, text: f.text, role: roleById(state, f.roleId) ? [roleById(state, f.roleId).title, roleById(state, f.roleId).org].filter(Boolean).join(', ') : '' }));
  return { assessment, linked, nearby: closestFacts(state, node.text).filter(f => !linked.some(l => l.id === f.id)), wording: tells(node.text) };
}
export async function suggest(state, job, node, action, { ask, signal, letter = false }) {
  if (!Object.hasOwn(ACTIONS, action)) throw new UserError('Plainhand does not know that action.');
  const { assessment, linked, nearby } = checkEvidence(state, job, node, letter);
  const evidence = linked.length ? linked : nearby;
  const data = {
    line: { kind: letter ? 'letter' : 'resume', text: node.text }, evidence: evidence.map(({ text, role }) => ({ text, role })),
    job: jobData(job), requirements: (job.evaluation?.requirements || []).slice(0, 12).map(r => r.text), answers: letter ? answersData(job) : undefined,
    voice: state.profile.voice || undefined, problems: assessment.signals.filter(s => s.rating !== 'balanced').map(s => s.detail),
  };
  let reply = await ask(`edit-${action}`, ACTIONS[action].instruction, data, { signal });
  const judge = text => {
    // A stated line that was already right must keep its facts. A doubtful one may lose the doubtful part.
    const kept = action === 'evidence' ? { ok: true } : acceptRewrite(node.text, text);
    const next = assessNode(state, job, { ...makeNode(text, { origin: 'ai', factIds: node.factIds }), confirmed: undefined }, { letter });
    return { problem: !kept.ok ? `This version ${kept.reason}.` : null, assessment: next };
  };
  let text = clean(reply?.text), seen = text && judge(text);
  if (!text || seen.problem) {
    reply = await ask(`edit-${action}`, `${ACTIONS[action].instruction}\nThe last attempt was not usable: ${seen?.problem || 'it was empty'}. Correct that.`, { ...data, previous: text }, { signal });
    const second = clean(reply?.text);
    if (second) { text = second; seen = judge(text); }
  }
  if (!text) throw new UserError('No usable suggestion came back. Your line is unchanged.', { status: 502, code: 'unreadable' });
  if (comparable(text) === comparable(node.text)) return { unchanged: true, message: 'Nothing to change here.' };
  return { id: id('sg'), nodeId: node.id, action, base: node.text, text, note: clean(reply?.note).slice(0, 120), problem: seen.problem, assessment: seen.assessment, at: new Date().toISOString() };
}
const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 2400);
