import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDocument, editBullet, editSummary, addBullet, removeBullet,
  toggleMasterFact, reorderSections, reorderBullets,
  undoDocument, redoDocument, estimateResumePages, fitToTargetPages,
  renderResumeHtml, renderLetterHtml,
} from '../src/core/document.mjs';
import { renderDocumentPdfs } from '../src/core/pdf.mjs';
import { initialState } from '../src/core/store.mjs';
import { createFact } from '../src/core/evidence.mjs';

test('Live-Page Document Editor supports inline edits, honest calibration, master toggles, reorder, and undo/redo', () => {
  const state = initialState();
  state.profile = { ...state.profile, name: 'Taylor Chen', email: 'taylor@example.com', phone: '415-555-0192', location: 'San Francisco, CA' };
  state.sources = [{ id: 'cv', label: 'CV', text: 'Helped test the billing migration for 12 services.\nBuilt automated CI checks.', excluded: false }];
  const fact1 = createFact({ id: 'f1', section: 'Experience', heading: { org: 'FinCorp', title: 'SWE Intern', dates: '2025' }, text: 'Helped test the billing migration for 12 services.', sourceId: 'cv' });
  const fact2 = createFact({ id: 'f2', section: 'Projects', heading: { org: 'OpenCI', title: 'Creator', dates: '2025' }, text: 'Built automated CI checks.', sourceId: 'cv' });
  state.facts = [fact1, fact2];

  const doc = createDocument({
    profile: state.profile,
    summary: 'Software engineer focused on reliable backend systems.',
    sections: [
      {
        name: 'Experience',
        items: [{ heading: fact1.heading, bullets: [{ factId: 'f1', text: fact1.text, provenance: 'verified' }] }],
      },
    ],
    coverLetter: { paragraphs: ['At FinCorp, I helped test the billing migration for 12 services.'] },
  });

  const bulletId = doc.resume.sections[0].items[0].bullets[0].id;
  // Inflating "Helped" -> "Led" MUST be honestly flagged as stretched / needs-check!
  editBullet(doc, { bulletId, text: 'Led the billing migration for 12 services.', state });
  const edited = doc.resume.sections[0].items[0].bullets[0];
  assert.equal(edited.calibration.rating, 'stretched');
  assert.equal(edited.provenance, 'needs-check');
  assert.equal(edited.reviewed, false);

  // Undo restores original verified bullet
  undoDocument(doc, state.profile);
  assert.equal(doc.resume.sections[0].items[0].bullets[0].text, fact1.text);

  // Redo reapplies edit
  redoDocument(doc, state.profile);
  assert.ok(doc.resume.sections[0].items[0].bullets[0].text.startsWith('Led'));

  // Toggle master fact adds Projects section without any AI call
  toggleMasterFact(doc, { fact: fact2, included: true, state });
  assert.equal(doc.resume.sections.length, 2);
  assert.equal(doc.resume.sections[1].name, 'Projects');

  // Reorder sections puts Projects above Experience
  reorderSections(doc, { fromIndex: 1, toIndex: 0, state });
  assert.equal(doc.resume.sections[0].name, 'Projects');

  // Add, reorder, and remove bullets
  const itemId = doc.resume.sections[1].items[0].id;
  const added = addBullet(doc, { itemId, text: 'Documented migration rollback steps.', state });
  reorderBullets(doc, { itemId, fromIndex: 1, toIndex: 0, state });
  assert.equal(doc.resume.sections[1].items[0].bullets[0].id, added.id);
  removeBullet(doc, { bulletId: added.id, state });
  assert.equal(doc.resume.sections[1].items[0].bullets.length, 1);

  editSummary(doc, { text: 'Backend engineer specializing in distributed migrations.', state });
  assert.ok(renderResumeHtml(doc, state.profile).includes('Taylor Chen'));
  assert.ok(renderLetterHtml(doc, state.profile, { title: 'Backend Engineer' }).includes('FinCorp'));
});

test('estimateResumePages detects overflow and fitToTargetPages tightens layout to 1 page', async () => {
  const profile = { name: 'Sam Patel', email: 'sam@example.com', phone: '212-555-0133', location: 'NYC' };
  const longBullets = Array.from({ length: 18 }, (_, i) => ({
    text: `Engineered production subsystem #${i + 1} with automated validation pipelines, reducing latency across regional nodes while maintaining strict reliability targets.`,
    provenance: 'verified',
  }));
  const doc = createDocument({
    profile,
    format: { targetPages: 1, margins: { top: 0.85, right: 0.85, bottom: 0.85, left: 0.85 }, font: { family: 'sans', name: 'Inter', size: 11, lineHeight: 1.4 } },
    summary: 'Systems engineer with hands-on hardware and software test experience.',
    sections: [
      { name: 'Experience', items: [{ heading: { org: 'HyperTech', title: 'Engineer', dates: '2024-2026' }, bullets: longBullets.slice(0, 10) }] },
      { name: 'Projects', items: [{ heading: { org: 'AeroLab', title: 'Lead', dates: '2023-2024' }, bullets: longBullets.slice(10) }] },
    ],
    coverLetter: { paragraphs: ['Excited to contribute to HyperTech hardware testing.'] },
  });

  const before = estimateResumePages(doc);
  assert.equal(before.fits, false);
  assert.ok(before.estimatedPages >= 2);

  const { metrics: after } = fitToTargetPages(doc, { targetPages: 1, state: { profile } });
  assert.equal(after.fits, true);
  assert.ok(after.heightPt < before.heightPt);
  assert.ok(doc.format.margins.top < 0.85 || doc.format.font.size < 11);

  const rendered = await renderDocumentPdfs({ doc, profile, job: { title: 'Systems Engineer' } });
  assert.ok(rendered.resumePdf.toString('latin1').startsWith('%PDF-1.4'));
  assert.equal(rendered.ats.checks.find(c => c.id === 'contact').status, 'pass');
});
