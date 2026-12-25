// The candidate's record: roles, and one fact per accomplishment, skill or credential.
// Every fact has a stable ID, so a line in a resume, a requirement match and a letter
// paragraph can each point at exactly the records they rest on.
import { comparable, digest, normalizeText, quoteIn, sameText } from '../text.mjs';
import { id, notFound, UserError } from '../workspace.mjs';
import { numbersIn, ownershipOf } from './claims.mjs';

export const FACT_KINDS = ['bullet', 'summary', 'skill', 'credential', 'story'];
export const ROLE_KINDS = ['work', 'project', 'education', 'volunteer'];
const clean = (value, max = 600) => normalizeSpace(value).slice(0, max);
const normalizeSpace = value => String(value ?? '').replace(/\s+/g, ' ').trim();

export const roleById = (state, roleId) => state.roles.find(role => role.id === roleId) || null;
export const factById = (state, factId) => state.facts.find(fact => fact.id === factId) || null;
const fromPrivateSource = (state, item) => Boolean(item.sourceId && state.sources.find(s => s.id === item.sourceId)?.private);
// A private file keeps its positions private too, not only their lines.
export const isPrivateRole = (state, role) => Boolean(role.private || fromPrivateSource(state, role));
export const isPrivate = (state, fact) => {
  const role = fact.roleId && roleById(state, fact.roleId);
  return Boolean(fact.private || (role && isPrivateRole(state, role)) || fromPrivateSource(state, fact));
};

// What a fact says, for dependency checks. Only its own content and its role's heading:
// adding, reordering or hiding other facts never changes it.
export function factHash(state, fact) {
  const role = roleById(state, fact.roleId);
  return digest({ kind: fact.kind, text: normalizeText(fact.text), role: role && [role.title, role.org, role.location, role.dates].map(normalizeText), private: isPrivate(state, fact) }).slice(0, 16);
}

// 'source': the words are in something the candidate imported.
// 'stated': the candidate wrote or confirmed it. True on their word, and labelled so.
// 'unmatched': it claims a source that no longer contains it.
export function factStanding(state, fact) {
  if (fact.basis === 'candidate') return 'stated';
  const source = state.sources.find(s => s.id === fact.sourceId);
  return source && quoteIn(source.text, fact.quote) ? 'source' : 'unmatched';
}

export function makeFact(state, input) {
  const kind = FACT_KINDS.includes(input.kind) ? input.kind : 'bullet';
  const text = clean(input.text, kind === 'story' ? 4000 : 600);
  if (!text) throw new UserError('Write something first.');
  if (input.roleId && !roleById(state, input.roleId)) throw notFound('position');
  const source = input.sourceId && state.sources.find(s => s.id === input.sourceId);
  const quote = clean(input.quote || text, 4000);
  const grounded = Boolean(source && quoteIn(source.text, quote));
  return {
    id: input.id || id('fact'), kind, roleId: input.roleId || null, text,
    quote: grounded ? quote : null, sourceId: grounded ? source.id : null, basis: grounded ? 'source' : 'candidate',
    ...measured(text), group: clean(input.group, 60) || null, private: Boolean(input.private), include: input.include !== false,
    updatedAt: new Date().toISOString(),
  };
}
const measured = text => ({ metrics: numbersIn(text).map(n => n.raw), ownership: ownershipOf(text) });

export function addFact(state, input) {
  const fact = makeFact(state, input);
  if (state.facts.some(f => f.kind === fact.kind && f.roleId === fact.roleId && sameText(f.text, fact.text))) throw new UserError('That line is already in your record.', { code: 'duplicate' });
  state.facts.push(fact);
  return fact;
}
export function editFact(state, factId, patch) {
  const fact = factById(state, factId);
  if (!fact) throw notFound('line');
  if (patch.text !== undefined && !sameText(patch.text, fact.text)) {
    const text = clean(patch.text, fact.kind === 'story' ? 4000 : 600);
    if (!text) throw new UserError('Write something first, or delete the line.');
    const source = state.sources.find(s => s.id === fact.sourceId);
    // Edited words are the candidate's own unless the source says exactly that too.
    const grounded = Boolean(source && quoteIn(source.text, text));
    // Rewording a line cuts its link to the file, so the file's privacy moves to the line.
    if (!grounded && source?.private) fact.private = true;
    Object.assign(fact, { text, ...measured(text), basis: grounded ? 'source' : 'candidate', quote: grounded ? text : null, sourceId: grounded ? source.id : null });
  } else if (patch.text !== undefined) fact.text = clean(patch.text, 4000);
  for (const key of ['private', 'include']) if (patch[key] !== undefined) fact[key] = Boolean(patch[key]);
  if (patch.group !== undefined) fact.group = clean(patch.group, 60) || null;
  if (patch.roleId !== undefined) { if (patch.roleId && !roleById(state, patch.roleId)) throw notFound('position'); fact.roleId = patch.roleId || null; }
  fact.updatedAt = new Date().toISOString();
  return fact;
}
export function removeFact(state, factId) {
  const at = state.facts.findIndex(f => f.id === factId);
  if (at < 0) throw notFound('line');
  return state.facts.splice(at, 1)[0];
}
const ROLE_FIELDS = ['title', 'org', 'location', 'dates'];
export function addRole(state, input) {
  const role = { id: input.id || id('role'), kind: ROLE_KINDS.includes(input.kind) ? input.kind : 'work', private: Boolean(input.private), sourceId: input.sourceId || null };
  for (const key of ROLE_FIELDS) role[key] = clean(input[key], 160);
  if (!role.title && !role.org) throw new UserError('Add a title or an organisation.');
  state.roles.push(role);
  return role;
}
export function editRole(state, roleId, patch) {
  const role = roleById(state, roleId);
  if (!role) throw notFound('position');
  for (const key of ROLE_FIELDS) if (patch[key] !== undefined) role[key] = clean(patch[key], 160);
  if (ROLE_KINDS.includes(patch.kind)) role.kind = patch.kind;
  if (patch.private !== undefined) role.private = Boolean(patch.private);
  if (!role.title && !role.org) throw new UserError('Add a title or an organisation.');
  return role;
}
export function removeRole(state, roleId) {
  if (!roleById(state, roleId)) throw notFound('position');
  state.roles = state.roles.filter(r => r.id !== roleId);
  state.facts = state.facts.filter(f => f.roleId !== roleId);
}
export function moveItem(list, itemId, toIndex) {
  const from = list.findIndex(item => item.id === itemId);
  if (from < 0) throw notFound('line');
  const [item] = list.splice(from, 1);
  list.splice(Math.max(0, Math.min(list.length, toIndex)), 0, item);
}
export function addSource(state, { name, kind = 'resume', text }) {
  const body = String(text || '').replace(/\r\n?/g, '\n').slice(0, 400000).trim();
  if (!body) throw new UserError('That file has no text Plainhand can read.');
  const hash = digest(body);
  const existing = state.sources.find(s => s.hash === hash);
  if (existing) return existing;
  const source = { id: id('src'), name: clean(name, 160) || 'Resume', kind, text: body, hash, private: false, addedAt: new Date().toISOString() };
  state.sources.push(source);
  return source;
}
// Same words already on record are kept with their IDs, so importing an updated resume
// adds what is new and disturbs nothing that rests on the old lines.
export function mergeParsed(state, source, parsed) {
  const added = { roles: 0, facts: 0 };
  const keys = new Map();
  const roleKey = r => ['org', 'title', 'dates'].map(k => comparable(r[k])).join('|');
  for (const role of parsed.roles || []) {
    const existing = state.roles.find(r => roleKey(r) === roleKey(role));
    if (existing) { keys.set(role.key, existing.id); continue; }
    try { keys.set(role.key, addRole(state, { ...role, id: undefined, sourceId: source.id }).id); added.roles++; } catch { /* a heading with no name is not a role */ }
  }
  for (const item of parsed.facts || []) {
    try { addFact(state, { ...item, id: undefined, roleId: item.roleKey ? keys.get(item.roleKey) || null : null, sourceId: source.id, quote: item.quote || item.text }); added.facts++; }
    catch (error) { if (error.code !== 'duplicate') throw error; }
  }
  return added;
}
