// Experience the posting asks for that a tailored resume dropped.
//
// The packet instruction already says never to leave out a master line that matches
// a requirement, but on a live Anduril packet the draft dropped "Fabricated recovery
// bay components ... using precision machining" for a posting that requires hands-on
// fabrication and prefers machining, and kept a non-technical job instead. This is
// the deterministic check behind that rule, in the same shape as the credential check
// (credential-relevance.mjs): it finds the gap and the draft gets one retry to fix it.
//
// It stays narrow on purpose. A dropped master line is reported only when it holds a
// distinctive word the posting also uses AND that word appears nowhere in the tailored
// resume, so a requirement would vanish from the page. A word another kept line already
// covers ("fabrication" in a skills line) never triggers it, and generic resume words
// never count.

const GENERIC = new Set([
  // resume and posting vocabulary that says nothing about a specific requirement
  'abilit', 'abl', 'about', 'across', 'activit', 'addition', 'advanc', 'align', 'analys', 'analyz', 'applic', 'appli',
  'approach', 'assist', 'background', 'benefit', 'build', 'built', 'busines', 'candidat', 'career', 'client', 'collabor',
  'communic', 'compan', 'compet', 'complet', 'compon', 'comprehens', 'condit', 'conduct', 'contribut', 'coordin',
  'creat', 'current', 'custom', 'daily', 'degre', 'deliver', 'demonstr', 'depart', 'design', 'detail', 'develop',
  'differ', 'effect', 'employ', 'engin', 'engine', 'engineer', 'ensur', 'environ', 'equal', 'establish', 'evalu',
  'exampl', 'excel', 'exist', 'experi', 'expert', 'factor', 'field', 'focus', 'follow', 'framework', 'futur', 'general',
  'group', 'growth', 'handl', 'help', 'high', 'ident', 'impact', 'implement', 'improv', 'includ', 'industr', 'inform',
  'initi', 'innov', 'interest', 'intern', 'involv', 'issu', 'knowledg', 'larg', 'lead', 'learn', 'level', 'manag',
  'mechan', 'meet', 'member', 'method', 'minimum', 'mission', 'multipl', 'need', 'offer', 'oper', 'opportun',
  'organ', 'other', 'part', 'perform', 'plan', 'posit', 'practic', 'prefer', 'present', 'princip', 'problem', 'process',
  'product', 'profession', 'program', 'project', 'provid', 'qualif', 'qualifi', 'rang', 'recent', 'relat', 'relev',
  'report', 'requir', 'research', 'resourc', 'respons', 'result', 'review', 'role', 'salar', 'select', 'servic',
  'skill', 'small', 'solut', 'solv', 'specif', 'standard', 'start', 'strong', 'student', 'success', 'support', 'system',
  'target', 'task', 'team', 'technic', 'technolog', 'their', 'there', 'these', 'through', 'time', 'tool', 'train',
  'univers', 'using', 'valu', 'variou', 'where', 'which', 'while', 'within', 'without', 'work', 'world', 'would', 'year',
]);

// A shared root for the forms a posting and a resume use for one word: machining /
// machined / machine, fabrication / fabricated / fabricate.
export function stem(word) {
  const w = String(word ?? '').toLowerCase().replace(/[^a-z]/g, '');
  const s = w.replace(/(?:ations|ation|ating|ated|ates|ate|ings|ing|ions|ion|ies|ed|es|e|s|y)$/, '');
  return s.length >= 5 ? s : '';
}

// Requirements are written as short lines (bullets, one-sentence asks); company
// blurbs, benefits and legal notices are long paragraphs or name themselves. Reading only
// the short, non-boilerplate lines keeps "health, recovery" in a benefits paragraph or
// "extract payment" in a scam warning from counting as something the job asks for.
const BOILERPLATE = /\b(?:benefits?|salary|compensation|equity|insurance|401\(?k\)?|pto|paid time|equal[- ]opportunity|eeo|accommodat\w*|disabilit\w*|veteran|privacy|personal (?:data|information)|scam|fraud\w*|phishing|consent|background check|e-?verify|recruit\w*|agency|agencies)\b/i;
const REQUIREMENT_HEADING = /^(?:what (?:you(?:'|’)?ll|you will) (?:do|bring|need)|(?:basic |minimum |required |preferred |desired |key )?(?:qualifications?|requirements?|responsibilit(?:y|ies)|skills?(?: and experience)?)|(?:what|who) (?:we(?:'|’)?re|we are) looking for|(?:you have|you bring|must have|nice to have|bonus points?)|the role|about the (?:role|job))\b/i;
const heading = line => line.length <= 60 && !/[.]$/.test(line) && (/^[^a-z]*[A-Z][^a-z]*$/.test(line) || /:$/.test(line) || REQUIREMENT_HEADING.test(line));
const shortLines = lines => lines.filter(line => line.length <= 240 && !BOILERPLATE.test(line));
export function requirementText(jobText) {
  const lines = String(jobText ?? '').split(/\r?\n|(?<=[.!?])\s+(?=[A-Z])/).map(line => line.trim()).filter(Boolean);
  // A posting with requirement headings: read only those sections, each up to the next heading.
  const picked = [];
  let inside = false, found = false;
  for (const line of lines) {
    if (heading(line)) { inside = REQUIREMENT_HEADING.test(line.replace(/:$/, '')); found ||= inside; continue; }
    if (inside) picked.push(line);
  }
  return shortLines(found ? picked : lines).join('\n');
}

const stems = text => new Set((String(text ?? '').match(/[A-Za-z][A-Za-z-]+/g) || [])
  .flatMap(word => word.split('-')).map(stem).filter(s => s && !GENERIC.has(s)));
const CREDENTIAL_SECTION = /certif|licen[cs]|credential/i;
const lineText = entry => String(entry?.text ?? '').trim();
const entryLabel = entry => entry?.heading?.title || entry?.heading?.org || '';

// Master lines the packet left out that would put a posting word back on the page.
// At most `limit` lines, the ones bringing back the most such words first.
export function relevantMissingExperience({ master = null, packet = null, jobText = '', limit = 3 } = {}) {
  const rows = Array.isArray(master?.resume) ? master.resume : [];
  const posting = stems(requirementText(jobText));
  if (!rows.length || !posting.size) return [];
  const kept = stems((Array.isArray(packet?.resume) ? packet.resume : [])
    .map(entry => [entry?.text, entry?.heading?.org, entry?.heading?.title].filter(Boolean).join(' ')).join('\n'));
  const gaps = [];
  const seen = new Set();
  for (const entry of rows) {
    const text = lineText(entry);
    if (!text || CREDENTIAL_SECTION.test(String(entry?.section ?? '')) || seen.has(text)) continue;
    seen.add(text);
    const terms = [...stems(text)].filter(s => posting.has(s) && !kept.has(s));
    if (terms.length) gaps.push({ text, heading: entry.heading ? { ...entry.heading } : null, label: entryLabel(entry), terms });
  }
  // A role or project that brings back several requirements outranks a lone match.
  const groupKey = gap => gap.label || gap.text;
  const groupHits = new Map();
  for (const gap of gaps) groupHits.set(groupKey(gap), (groupHits.get(groupKey(gap)) || 0) + gap.terms.length);
  return gaps.sort((a, b) => b.terms.length - a.terms.length || groupHits.get(groupKey(b)) - groupHits.get(groupKey(a))).slice(0, limit);
}

// The posting's own word for each term, for feedback the model can act on.
function postingWord(term, jobText) {
  const match = (String(jobText ?? '').match(/[A-Za-z][A-Za-z-]+/g) || []).find(word => stem(word) === term);
  return match ? match.toLowerCase() : term;
}

export function experienceRetryFeedback(gaps, jobText = '') {
  return gaps.map(gap => {
    const words = gap.terms.map(term => `"${postingWord(term, jobText)}"`).join(', ');
    return `The posting asks for ${words}, and no resume line says so. The master resume has it: "${gap.text}"${gap.label ? ` (${gap.label})` : ''}. Keep that line, in its approved wording; if the page is full, leave out a line that matches no requirement instead.`;
  });
}

export function experienceSuggestion(gap, jobText = '') {
  const words = gap.terms.map(term => postingWord(term, jobText)).join(', ');
  return `Left out "${gap.text}"${gap.label ? ` (${gap.label})` : ''} although the posting asks for ${words}. Ask for this change to put it back.`;
}
