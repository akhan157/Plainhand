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

// The same steps as [done, label] pairs, for the side card.
export const progressChecks = (state, options) => profileProgress(state, options).map(step => [step.done, step.label]);

// The five profile steps, in order, as one list. `skipFormat` is the candidate's
// "use the default format for now" choice, which lives in their browser.
export function profileProgress(state, { skipFormat = false } = {}) {
  const profile = state?.profile || {};
  const basics = Boolean(profile.name && profile.resume);
  const stories = storyReplies(state?.conversation).length;
  return [
    { key: 'basics', label: 'Your basics and resume', done: basics },
    { key: 'format', label: 'Your resume format', done: Boolean(state?.resumeFormat) || skipFormat, optional: true },
    { key: 'story', label: 'Your story', done: stories >= STORIES_NEEDED, stories },
    { key: 'understanding', label: 'How Plainhand sees you', done: Boolean(state?.understanding?.approved) },
    { key: 'standard', label: 'Your master resume', done: state?.standardStatus === 'approved' },
  ];
}
