// Pure and import-free: the profile screens (browser) and the checks (Node) share it.
// A form field's name as a person reads it. A page that has no visible label for a field leaves
// the inspector with the field's code name ("smsConsent", "_systemfield_name", "question_3f9a..."):
// that is turned into words ("Text-message consent", "Name") and a name that cannot be read
// becomes "A question on this form". Labels that are already words are returned untouched.
const WORDS = { sms: 'text-message', mms: 'text-message', whatsapp: 'WhatsApp', url: 'URL', id: 'ID', ssn: 'SSN', dob: 'date of birth', linkedin: 'LinkedIn', github: 'GitHub', phone: 'phone', tel: 'phone', zip: 'ZIP', zipcode: 'ZIP code' };
export function readableFieldLabel(label) {
  const raw = String(label ?? '').trim();
  if (!raw) return 'A question on this form';
  // Already words: a space, or more than one capital-led word, or ordinary punctuation.
  if (/\s/.test(raw) || /[?:.,!]/.test(raw)) return raw;
  const identifier = /^[a-z][a-zA-Z0-9]*$/.test(raw) && /[A-Z0-9]/.test(raw) || /^[A-Za-z0-9]+(?:[_.\-\[\]]+[A-Za-z0-9]+)+$/.test(raw) || /^_+[A-Za-z]/.test(raw);
  if (!identifier) return raw;
  let name = raw.replace(/^_+systemfield_/i, '').replace(/^_+/, '').replace(/\[\]/g, ' ').replace(/WhatsApp/gi, 'whatsapp');
  // A hash or UUID in the name means no human word is left to show.
  const parts = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s_.\-\[\]]+/).filter(Boolean)
    .filter(part => !/^(?:question|field|input|answer|q|f|text|custom|fields?|entry|form|name)$/i.test(part) || part.toLowerCase() === 'name');
  const words = parts.filter(part => !/^(?=.*\d)[0-9a-f]{4,}$/i.test(part) && !/^[0-9a-f]{8,}$/i.test(part) && !/^\d+$/.test(part));
  if (!words.length) return 'A question on this form';
  const sentence = words.map(word => WORDS[word.toLowerCase()] || word.toLowerCase()).join(' ');
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}
