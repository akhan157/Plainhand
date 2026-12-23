// Fine-grained dependencies. Each result remembers exactly what it rested on, so adding a
// story to the record leaves every other evaluation, resume and letter current.
import { digest, normalizeText } from '../text.mjs';
import { factById, factHash } from './facts.mjs';

export const postingHash = job => digest([job.title, job.company, job.location, job.description].map(normalizeText)).slice(0, 16);
export const preferencesHash = state => { const p = state.profile; return digest([p.targetPlaces, p.location, p.needsSponsorship, p.minimumSalary, p.dealbreakers]).slice(0, 16); };
const current = (state, job, key) => {
  if (key === 'posting') return postingHash(job);
  if (key === 'preferences') return preferencesHash(state);
  if (key.startsWith('answer:')) return digest(job.roleAnswers?.find(a => a.id === key.slice(7))?.answer || '').slice(0, 16);
  if (key.startsWith('fact:')) { const fact = factById(state, key.slice(5)); return fact ? factHash(state, fact) : 'gone'; }
  return null;
};
export const capture = (state, job, keys) => Object.fromEntries([...new Set(keys)].map(k => [k, current(state, job, k)]));
export const changed = (state, job, deps) => Object.entries(deps || {}).filter(([k, v]) => current(state, job, k) !== v).map(([k]) => k);
export function explainChanges(keys) {
  const facts = keys.filter(k => k.startsWith('fact:')).length, out = [];
  if (keys.includes('posting')) out.push('The job posting changed.');
  if (keys.includes('preferences')) out.push('Your job preferences changed.');
  if (keys.some(k => k.startsWith('answer:'))) out.push('You changed an answer about this job.');
  if (facts) out.push(`You changed ${facts === 1 ? 'a line' : `${facts} lines`} in your record that this rests on.`);
  return out;
}
