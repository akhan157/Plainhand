// A resume or letter as structured data. Every line is a node with a stable ID, where its
// words came from, and the records it rests on.
//   origin 'record': copied from the candidate's record
//   origin 'ai':     worded by the assistant
//   origin 'you':    typed or changed by the candidate
import { id, notFound, UserError } from '../workspace.mjs';
import { digest, normalizeText, sameText } from '../text.mjs';
import { factById, isPrivate, isPrivateRole, roleById } from '../evidence/facts.mjs';
import { sectionOf } from '../evidence/resume-parse.mjs';
import { cleanFormat, DEFAULT_FORMAT, sectionPlan } from './format.mjs';

export const isKind = kind => kind === 'resume' || kind === 'letter';
export const SECTION_TYPES = ['summary', 'work', 'project', 'education', 'volunteer', 'skill', 'credential'];
const TITLES = { summary: 'Summary', work: 'Experience', project: 'Projects', education: 'Education', volunteer: 'Volunteering', skill: 'Skills', credential: 'Certifications' };
const line = value => String(value ?? '').replace(/\s+/g, ' ').trim();

export const makeNode = (text, { origin = 'you', factIds = [], hidden = false, group = null } = {}) => ({ id: id('n'), text: line(text), origin, factIds: [...factIds], hidden, ...(group ? { group } : {}) });
export const nodeFromFact = fact => makeNode(fact.text, { origin: 'record', factIds: [fact.id], group: fact.kind === 'skill' ? fact.group : null });
export const entryFromRole = role => ({ id: id('e'), roleId: role.id, title: role.title, org: role.org, location: role.location, dates: role.dates, hidden: false, bullets: [] });
const makeSection = (type, title) => ({ id: id('s'), type, title: title || TITLES[type], hidden: false, entries: [], lines: [] });

export const usableFacts = state => state.facts.filter(f => f.include && f.kind !== 'story' && !isPrivate(state, f));

// The master resume as a document: every record the candidate allows, in their own words.
// Tailoring starts here and removes, reorders and rewords; it never starts from a blank page.
export function masterResume(state, format = state.settings.resumeFormat || DEFAULT_FORMAT) {
  const plan = sectionPlan(format, sectionOf), sections = [];
  const open = type => sections.find(s => s.type === type) || (sections.push(makeSection(type, plan.find(p => p.type === type)?.title)), sections.at(-1));
  for (const type of [...new Set([...plan.map(p => p.type), ...SECTION_TYPES])]) {
    const facts = usableFacts(state);
    if (['work', 'project', 'education', 'volunteer'].includes(type)) {
      for (const role of state.roles.filter(r => r.kind === type && !isPrivateRole(state, r))) {
        const entry = entryFromRole(role);
        entry.bullets = facts.filter(f => f.roleId === role.id).map(nodeFromFact);
        open(type).entries.push(entry);
      }
    } else for (const fact of facts.filter(f => f.kind === type && !f.roleId)) open(type).lines.push(nodeFromFact(fact));
  }
  const loose = usableFacts(state).filter(f => f.kind === 'bullet' && !f.roleId);
  if (loose.length) { const s = makeSection('credential', 'Highlights'); s.lines = loose.map(nodeFromFact); sections.push(s); }
  return { kind: 'resume', format: cleanFormat(format), sections };
}
export const makeLetter = ({ format = DEFAULT_FORMAT, greeting = 'Dear Hiring Team,', closing = 'Sincerely,', paragraphs = [] } = {}) => ({ kind: 'letter', format: cleanFormat(format), greeting, paragraphs, closing });

// Every list that can hold nodes, with what owns it.
export function* nodeLists(doc) {
  if (doc.kind === 'letter') { yield { owner: 'letter', list: doc.paragraphs }; return; }
  for (const section of doc.sections) {
    yield { owner: section.id, list: section.lines, section };
    for (const entry of section.entries) yield { owner: entry.id, list: entry.bullets, section, entry };
  }
}
export function allNodes(doc) { return [...nodeLists(doc)].flatMap(({ list }) => list); }
export function findNode(doc, nodeId) {
  for (const place of nodeLists(doc)) { const index = place.list.findIndex(n => n.id === nodeId); if (index >= 0) return { ...place, index, node: place.list[index] }; }
  return null;
}
export const findEntry = (doc, entryId) => { for (const section of doc.sections || []) { const index = section.entries.findIndex(e => e.id === entryId); if (index >= 0) return { section, index, entry: section.entries[index] }; } return null; };
const needNode = (doc, nodeId) => findNode(doc, nodeId) || (() => { throw notFound('line'); })();
const place = (list, item, at) => { list.splice(Math.max(0, Math.min(list.length, Number.isInteger(at) ? at : list.length)), 0, item); };

export const confirmationOf = value => digest(normalizeText(value)).slice(0, 16);
export const headingText = entry => [entry.title, entry.org, entry.location, entry.dates].map(line).join(' | ');

// Applies one edit in place. None of these call a model, and none touch a line they were
// not asked to touch.
export function applyEdit(state, doc, op, context = {}) {
  switch (op.type) {
    case 'text': {
      if (typeof op.field === 'string') return setField(doc, op.field, op.text);
      const { node, list, index } = needNode(doc, op.id), text = line(op.text);
      if (!text) { list.splice(index, 1); return { removed: node.id }; }
      if (text === node.text) return {};
      node.text = text.slice(0, 2000);
      // Typing a record's exact words back makes the line that record again.
      const same = node.factIds.length === 1 && factById(state, node.factIds[0]);
      node.origin = same && sameText(same.text, text) ? 'record' : 'you';
      delete node.confirmed; delete node.note;
      return { id: node.id };
    }
    case 'insert': {
      const node = makeNode(op.text || 'New line', { origin: 'you' });
      const after = op.after && findNode(doc, op.after);
      if (after) { after.list.splice(after.index + 1, 0, node); return { id: node.id }; }
      const target = [...nodeLists(doc)].find(p => p.owner === op.into);
      if (!target) throw notFound('section');
      place(target.list, node, op.at);
      return { id: node.id };
    }
    case 'remove': {
      const found = findNode(doc, op.id);
      if (found) { found.list.splice(found.index, 1); return {}; }
      const entry = findEntry(doc, op.id);
      if (entry) { entry.section.entries.splice(entry.index, 1); return {}; }
      const at = doc.sections?.findIndex(s => s.id === op.id) ?? -1;
      if (at < 0) throw notFound('item');
      doc.sections.splice(at, 1); return {};
    }
    case 'move': {
      doc.arranged = true;
      const found = findNode(doc, op.id);
      if (found) {
        const target = op.into ? [...nodeLists(doc)].find(p => p.owner === op.into) : found;
        if (!target) throw notFound('section');
        // A line proven by one job must not appear to have happened at another.
        if (target.entry && found.entry && target.entry.id !== found.entry.id && found.node.factIds.some(f => factById(state, f)?.roleId)) throw new UserError('That line belongs to another position in your record. Add it there as a new line if it is true of both.');
        found.list.splice(found.index, 1); place(target.list, found.node, op.at); return { id: op.id };
      }
      const entry = findEntry(doc, op.id);
      if (entry) { entry.section.entries.splice(entry.index, 1); place(entry.section.entries, entry.entry, op.at); return { id: op.id }; }
      const at = doc.sections?.findIndex(s => s.id === op.id) ?? -1;
      if (at < 0) throw notFound('item');
      place(doc.sections, doc.sections.splice(at, 1)[0], op.at); return { id: op.id };
    }
    case 'show': {
      const item = findNode(doc, op.id)?.node || findEntry(doc, op.id)?.entry || doc.sections?.find(s => s.id === op.id);
      if (!item) throw notFound('item');
      item.hidden = !op.on; item.pinned = true; return { id: op.id };
    }
    case 'use-fact': return useFact(state, doc, op.factId, op.on);
    case 'use-role': return useRole(state, doc, op.roleId, op.on);
    case 'format': doc.format = cleanFormat({ ...doc.format, ...op.format, margins: { ...doc.format.margins, ...op.format?.margins }, font: { ...doc.format.font, ...op.format?.font }, name: { ...doc.format.name, ...op.format?.name }, headings: { ...doc.format.headings, ...op.format?.headings }, contact: { ...doc.format.contact, ...op.format?.contact }, entry: { ...doc.format.entry, ...op.format?.entry }, source: 'edited' }); return {};
    case 'confirm': {
      const node = findNode(doc, op.id)?.node, entry = !node && findEntry(doc, op.id)?.entry;
      if (!node && !entry) throw notFound('line');
      // The confirmation covers these exact words and nothing later.
      if (op.on === false) delete (node || entry).confirmed;
      else (node || entry).confirmed = { of: confirmationOf(node ? node.text : headingText(entry)), at: context.now || new Date().toISOString() };
      return { id: op.id };
    }
    case 'suggestion': {
      const suggestion = context.suggestion, { node } = needNode(doc, suggestion.nodeId);
      if (!sameText(node.text, suggestion.base)) throw new UserError('That line has changed since this suggestion was written. Ask for a new one.', { status: 409, code: 'stale' });
      const text = line(op.text ?? suggestion.text), edited = !sameText(text, suggestion.text);
      node.text = text; node.origin = edited ? 'you' : 'ai'; delete node.confirmed; delete node.note;
      return { id: node.id };
    }
    default: throw new UserError('Plainhand does not know that edit.');
  }
}

function setField(doc, field, value) {
  const text = field === 'closing' ? String(value ?? '').replace(/\r/g, '').trim().slice(0, 200) : line(value).slice(0, 200);
  if (doc.kind === 'letter') { if (!['greeting', 'closing'].includes(field)) throw notFound('field'); doc[field] = text; return {}; }
  const [owner, name] = field.split('.'), entry = findEntry(doc, owner)?.entry;
  if (entry && ['title', 'org', 'location', 'dates'].includes(name)) { if (entry[name] !== text) delete entry.confirmed; entry[name] = text; return {}; }
  const section = doc.sections.find(s => s.id === owner);
  if (!section || name !== 'title') throw notFound('field');
  if (!text) throw new UserError('A section needs a name. Hide the section instead.');
  section.title = text; return {};
}
const sectionFor = (doc, type) => {
  let section = doc.sections.find(s => s.type === type);
  if (!section) {
    section = makeSection(type);
    const later = doc.sections.findIndex(s => SECTION_TYPES.indexOf(s.type) > SECTION_TYPES.indexOf(type));
    doc.sections.splice(later < 0 ? doc.sections.length : later, 0, section);
  }
  return section;
};
function useRole(state, doc, roleId, on) {
  const role = roleById(state, roleId);
  if (!role) throw notFound('position');
  const existing = doc.sections.flatMap(s => s.entries).find(e => e.roleId === roleId);
  if (existing) { existing.hidden = !on; existing.pinned = true; if (on) doc.sections.find(s => s.entries.includes(existing)).hidden = false; return { id: existing.id }; }
  if (!on) return {};
  if (isPrivateRole(state, role)) throw new UserError('This position is marked private, so it stays out of every application.');
  const entry = entryFromRole(role), section = sectionFor(doc, role.kind);
  entry.bullets = usableFacts(state).filter(f => f.roleId === roleId).map(nodeFromFact);
  const order = state.roles.map(r => r.id), next = section.entries.findIndex(e => order.indexOf(e.roleId) > order.indexOf(roleId));
  section.entries.splice(next < 0 ? section.entries.length : next, 0, entry); section.hidden = false;
  return { id: entry.id };
}
function useFact(state, doc, factId, on) {
  const fact = factById(state, factId);
  if (!fact) throw notFound('line');
  const existing = allNodes(doc).find(n => n.factIds.includes(factId));
  if (existing && !on) { existing.hidden = true; existing.pinned = true; return { id: existing.id }; }
  if (!on) return {};
  if (isPrivate(state, fact)) throw new UserError('This line is marked private, so it stays out of every application.');
  if (existing) { existing.hidden = false; existing.pinned = true; const p = findNode(doc, existing.id); p.section.hidden = false; if (p.entry) p.entry.hidden = false; return { id: existing.id }; }
  const node = { ...nodeFromFact(fact), pinned: true };
  if (!fact.roleId) { const s = sectionFor(doc, fact.kind === 'bullet' ? 'credential' : fact.kind); s.lines.push(node); s.hidden = false; return { id: node.id }; }
  let entry = doc.sections.flatMap(s => s.entries).find(e => e.roleId === fact.roleId);
  if (!entry) { useRole(state, doc, fact.roleId, true); entry = doc.sections.flatMap(s => s.entries).find(e => e.roleId === fact.roleId); entry.bullets = []; }
  entry.hidden = false; doc.sections.find(s => s.entries.includes(entry)).hidden = false;
  entry.bullets.push(node);
  return { id: node.id };
}
