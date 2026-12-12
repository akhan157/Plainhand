// One source of truth for "how far along is the profile".
//
// Pure functions with no imports, so the Profile page, the Home setup list, the side
// card (browser) and the profile-strength digest (Node, plainhand/profile-strength.mjs)
// all count the same way. Nothing here writes anything.

// A reply that only answers a question or closes a topic ("No, nothing else", "Yes, go
// ahead", "I didn't work then") is not a story, however many words it has.
const ACKNOWLEDGEMENT = /^(?:no|nope|nah|not really|nothing|none|yes|yeah|yep|yup|sure|ok|okay|fine|thanks?|thank you|go ahead|sounds good|that'?s (?:all|it|everything|right|correct)|i(?:'m| am) (?:done|good|finished)|all done|no more|n\/a)\b/i;
const NEGATED = /^(?:i\s+)?(?:didn'?t|did not|don'?t|do not|wasn'?t|was not|haven'?t|have not|never|nothing|none)\b/i;
// Something a person did: a number, or a verb of doing in the past tense.
const DID_SOMETHING = /\d|\b(?:built|led|ran|managed|wrote|designed|launched|owned|created|developed|shipped|delivered|improved|reduced|increased|grew|saved|trained|taught|closed|supported|handled|organi[sz]ed|coordinated|analy[sz]ed|worked|started|founded|studied|completed|earned|passed|volunteered|joined|helped|cut|set up|took over)\b/i;

export function describesExperience(text) {
  const value = String(text || '').replace(/[‘’]/g, "'").trim();
  if (value.split(/\s+/).filter(Boolean).length < 5) return false;
  const closing = (ACKNOWLEDGEMENT.test(value) || NEGATED.test(value)) && value.split(/\s+/).length < 16 && !DID_SOMETHING.test(value);
  return !closing;
}

// The candidate's replies that describe an experience: what "stories" counts.
export const storyReplies = conversation => (conversation || []).filter(message => message?.role === 'user' && describesExperience(message.text));
export const STORIES_NEEDED = 3;

// The candidate's "use the default format for now" choice. It lives in their browser, and
// every screen that counts the steps (Profile, the side card, Home) reads it from here.
let formatSkipped = false;
try { formatSkipped = typeof window !== 'undefined' && window.localStorage.getItem('plainhand:skip-format') === '1'; } catch { /* no browser storage: the choice lasts for this page */ }
export const skipFormatChoice = () => formatSkipped;
export function skipFormatNow() {
  formatSkipped = true;
  try { window.localStorage.setItem('plainhand:skip-format', '1'); } catch { /* kept in memory */ }
}

// The same steps as [done, label] pairs, for the side card.
export const progressChecks = (state, options) => profileProgress(state, options).map(step => [step.done, step.label]);

// Local document preparation requires location and target roles in addition to name and resume.
// Hosted workspaces keep the lighter name + resume requirement.
export function missingProfilePreferences(state) {
  if (state?.cloud) return [];
  const profile = state?.profile || {};
  const missing = [];
  if (!String(profile.location || '').trim()) missing.push('location');
  if (!String(profile.roles || '').trim()) missing.push('target roles');
  return missing;
}

// The five profile steps, in order, as one list. `skipFormat` is the candidate's
// "use the default format for now" choice, which lives in their browser.
export function profileProgress(state, { skipFormat = false } = {}) {
  const profile = state?.profile || {};
  const hasResume = Boolean(String(profile.name || '').trim() && String(profile.resume || '').trim());
  const missingPreferences = missingProfilePreferences(state);
  const basics = hasResume && !missingPreferences.length;
  const stories = storyReplies(state?.conversation).length;
  return [
    { key: 'basics', label: 'Your basics and resume', done: basics, hasResume, missingPreferences },
    { key: 'format', label: 'Your resume format', done: Boolean(state?.resumeFormat) || skipFormat, optional: true },
    { key: 'story', label: 'Your story', done: stories >= STORIES_NEEDED, stories },
    { key: 'understanding', label: 'How Plainhand sees you', done: Boolean(state?.understanding?.approved) },
    { key: 'standard', label: 'Your master resume', done: state?.standardStatus === 'approved' },
  ];
}

// Home's "Get set up" list. The profile steps are exactly profileProgress's, so Home, the
// Profile page and the side card give one count; connecting an AI account and adding a
// role come before and after them and are counted on their own.
export function setupChecklist(state, options = {}) {
  const profile = profileProgress(state, options);
  // aiUsable is false when the chosen AI's program is gone from this computer: the step is
  // then open again, from the same answer the Connections page gives.
  const connect = { key: 'connect', done: Boolean(state?.provider) && options.aiUsable !== false };
  const job = { key: 'job', done: (state?.jobs || []).length > 0 };
  const around = [connect, job];
  return {
    profile, around, steps: [connect, ...profile, job],
    profileDone: profile.filter(step => step.done).length, profileTotal: profile.length,
    aroundDone: around.filter(step => step.done).length, aroundTotal: around.length,
    // Setup is over when every required step is done; the optional format step never holds it open.
    needed: !connect.done || profile.some(step => !step.done && !step.optional) || !job.done,
  };
}

// Everything Plainhand currently holds as the candidate's story, in their own words: the
// step 1 story text and every saved story from the conversation (all of them, in order,
// never only the newest). Pure, so the Profile page and the tests read the same list.
export function currentStory(state) {
  const base = String(state?.profile?.story || '').trim();
  const told = (state?.conversation || []).filter(m => m?.role === 'user' && m.key);
  return { base, told, count: told.length + (base ? 1 : 0) };
}
