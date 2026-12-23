import test from 'node:test';
import assert from 'node:assert/strict';
import { comparable, digest, quoteIn, sameText } from '../core/text.mjs';
import { checkClaim, keepsFacts, numbersIn, ownershipTier } from '../core/evidence/claims.mjs';
import { acceptRewrite, mergeRewrite, repeatsResume, tells } from '../core/jobs/wording.mjs';

const RECORD = ['Helped migrate 14 services to Kubernetes, cutting deploy time by 40%.', 'Wrote Python tooling for the support team.', 'Managed a budget of $1.2 million.'];
const POSTING = 'We use Terraform and AWS. Our 25 engineers ship daily.';
const rate = (text, options = {}) => checkClaim(text, { linked: [RECORD[0]], record: RECORD, posting: POSTING, ...options });

test('Quote checks ignore curly quotes, dashes, ligatures and spacing', () => {
  assert.ok(quoteIn('Built the team’s “on‑call” rota — 24/7', `Built the team's "on-call" rota - 24/7`));
  assert.ok(quoteIn('Two  lines\nof text', 'two lines of text'));
  assert.ok(sameText('Cut costs by 12%.', 'cut costs by 12%'));
  assert.equal(comparable('2018 – 2020'), comparable('2018-2020'));
});
test('A quote is matched on whole words and whole numbers', () => {
  assert.equal(quoteIn('grew sales 12%', 'grew sales 1'), false);
  assert.equal(quoteIn('raised $1.5M', 'raised $1'), false);
  assert.equal(quoteIn('JavaScript', 'Java'), false);
  assert.equal(quoteIn('1,200 users', '1'), false);
});
test('Figures are compared by value and unit', () => {
  assert.deepEqual(numbersIn('$1.2 million').map(n => [n.value, n.unit]), [[1200000, 'money']]);
  assert.equal(checkClaim('Managed a budget of $1.2M.', { linked: [RECORD[2]], record: RECORD }).rating, 'balanced');
  assert.equal(checkClaim('Managed 12 people.', { linked: ['Raised margin 12%.'], record: ['Raised margin 12%.'] }).rating, 'unsupported');
  assert.deepEqual(numbersIn('S3 and C++ and Node.js'), []);
});
test('Honest calibration: a stretched line is called stretched', () => {
  assert.equal(rate(RECORD[0]).rating, 'balanced');
  assert.equal(rate('Led the migration of 14 services to Kubernetes, cutting deploy time by 40%.').rating, 'stretched');
  assert.equal(rate('Helped migrate 14 services to Kubernetes, cutting deploy time by 45%.').rating, 'unsupported');
  assert.equal(rate('Helped migrate services to Kubernetes.').rating, 'undersold');
  assert.equal(ownershipTier('Helped lead the migration'), 1);
});
test('Words grafted on from the posting are caught', () => {
  const found = rate('Helped migrate 14 services to Kubernetes and Terraform, cutting deploy time by 40%.');
  assert.equal(found.rating, 'unsupported');
  assert.equal(found.signals[0].kind, 'from-posting');
});
test('A letter may state the employer’s own figures, and may not claim them', () => {
  assert.equal(checkClaim('Your 25 engineers ship daily.', { record: RECORD, posting: POSTING, letter: true }).rating, 'balanced');
  assert.equal(checkClaim('I managed 25 engineers.', { record: RECORD, posting: POSTING, letter: true }).rating, 'unsupported');
  assert.equal(checkClaim('I would like to hear how your 25 engineers ship.', { record: RECORD, posting: POSTING, letter: true }).rating, 'balanced');
});
test('A rewrite may change wording freely and facts not at all', () => {
  assert.ok(keepsFacts('Cut costs by 12% using Go.', 'Using Go, brought costs down 12%.').ok);
  assert.equal(keepsFacts('Cut costs by 12%.', 'Cut costs.').ok, false);
  assert.equal(acceptRewrite('I have not managed payroll.', 'I have managed payroll.').ok, false);
  assert.equal(acceptRewrite('Helped build it.', 'Led it.').ok, false);
});
test('One bad sentence costs one sentence, never the paragraph', () => {
  const merged = mergeRewrite('I rebuilt the model in 2021. It delved into 40 routes. Drivers liked it.', 'In 2021 I rebuilt the model. It covered 45 routes. Drivers liked it a lot.');
  assert.equal(merged.text, 'In 2021 I rebuilt the model. It delved into 40 routes. Drivers liked it a lot.');
  assert.equal(merged.kept.length, 1);
});
test('Wording tells and repeated resume lines are found', () => {
  assert.ok(tells('A robust — seamless platform').length >= 2);
  assert.deepEqual(tells('I fixed the build and told the team.'), []);
  assert.equal(repeatsResume('I cut late deliveries by eighteen percent by rebuilding the routing model in Python last spring.', ['Cut late deliveries by eighteen percent by rebuilding the routing model in Python']).length, 1);
});
test('Digests ignore key order and read bytes', () => {
  assert.equal(digest({ a: 1, b: 2 }), digest({ b: 2, a: 1 }));
  assert.equal(digest(Buffer.from('x')), digest('x'));
});
