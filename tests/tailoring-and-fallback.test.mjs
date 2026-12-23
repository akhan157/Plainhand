import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WorkspaceStore, initialState } from '../src/core/store.mjs';
import { createFact } from '../src/core/evidence.mjs';
import { evaluateJob, prepareApplication, copilotEditItem, draftFormAnswers } from '../src/core/tailor.mjs';
import { createAiRouter } from '../src/ai/providers.mjs';
import { SecretStore } from '../src/core/secrets.mjs';

test('2-stage tailoring preserves valid fallback draft if humanizer or reviewer throws', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'plainhand-tailor-'));
  try {
    const workspace = new WorkspaceStore(dir);
    const state = initialState();
    state.profile = { ...state.profile, name: 'Dana Brooks', email: 'dana@example.com', phone: '555-010-2020', location: 'Austin, TX', yearsExperience: 2 };
    state.settings.provider = 'openai-api';
    state.sources = [{ id: 'cv', label: 'CV', text: 'Designed pressure test rig rated to 400 psi using CNC aluminum.', excluded: false }];
    state.facts = [
      createFact({ id: 'fact_rig', section: 'Experience', heading: { org: 'AeroCorp', title: 'Intern', dates: '2025' }, text: 'Designed pressure test rig rated to 400 psi using CNC aluminum.', sourceId: 'cv' }),
    ];

    const job = {
      id: 'job_aero',
      company: 'OrbitDefense',
      title: 'Mechanical Test Engineer',
      description: 'Required: pressure test rig design and CNC machining.',
      capturedFormFields: [{ key: 'q_why', label: 'Describe a hardware test rig you built', type: 'textarea' }],
    };

    let stageCount = 0;
    const ai = createAiRouter({
      secrets: new SecretStore({ memoryOnly: true }),
      customAdapter: async ({ instruction }) => {
        stageCount++;
        if (instruction.includes('Extract the job')) {
          return {
            summary: 'Strong fit for hardware pressure testing.',
            requirements: [{ text: 'Pressure test rig design and CNC machining', priority: 'must-have', status: 'met', evidenceFactIds: ['fact_rig'] }],
            hardBlockers: [],
          };
        }
        if (instruction.includes('Select and rank')) {
          return { selectedFactIds: ['fact_rig'], dropped: [], sectionOrder: ['Experience'] };
        }
        if (instruction.includes('Draft tailored resume bullets')) {
          return {
            summary: 'Mechanical engineer experienced in pressure testing and CNC fabrication.',
            bullets: [{ factId: 'fact_rig', text: 'Designed a 400 psi CNC aluminum pressure test rig.' }],
            coverLetter: { greeting: 'Dear Hiring Team,', paragraphs: ['At AeroCorp, I designed a 400 psi CNC aluminum pressure test rig.'], closing: 'Sincerely,' },
            formAnswers: [{ fieldKey: 'q_why', question: 'Describe a hardware test rig you built', answer: 'I designed a 400 psi CNC aluminum test rig at AeroCorp.', factIds: ['fact_rig'] }],
          };
        }
        if (instruction.includes('Rewrite each text item')) {
          throw new Error('Simulated humanizer timeout');
        }
        if (instruction.includes('Independently verify')) {
          throw new Error('Simulated reviewer failure');
        }
        if (instruction.includes('Apply the requested single-item edit')) {
          return { text: 'Designed 400 psi CNC aluminum test rig.', note: 'Tightened phrasing.' };
        }
        if (instruction.includes('Draft truthful, concise answers')) {
          return { answers: [{ fieldKey: 'q_late', question: 'What CAD tools do you use?', answer: 'I use CNC/CAD workflows from my AeroCorp test rig.', factIds: ['fact_rig'] }] };
        }
        return {};
      },
    });

    const evalRes = await evaluateJob({ state, job, ai });
    job.evaluation = evalRes.evaluation;
    assert.equal(job.evaluation.recommendation, 'Apply');

    // Prepare MUST survive humanizer + reviewer failures without losing the valid Stage 2 draft!
    const prepared = await prepareApplication({ state, job, ai, workspace });
    assert.equal(prepared.fallbackUsed, true);
    assert.equal(prepared.document.resume.sections[0].items[0].bullets[0].text, 'Designed a 400 psi CNC aluminum pressure test rig.');
    assert.ok(prepared.artifacts.pdfHash);
    assert.ok(prepared.artifacts.coverPdfHash);
    assert.equal(prepared.pageCount, 1);

    // Targeted copilot edit updates only the targeted bullet
    job.document = prepared.document;
    const bulletId = job.document.resume.sections[0].items[0].bullets[0].id;
    const cop = await copilotEditItem({ state, job, ai, targetType: 'bullet', targetId: bulletId, action: 'tighten' });
    assert.equal(cop.text, 'Designed 400 psi CNC aluminum test rig.');
    assert.equal(job.document.resume.sections[0].items[0].bullets[0].provenance, 'ai-copilot');

    // Newly drafted form answers are tagged newlyDrafted: true, approved: false
    const draftedAnswers = await draftFormAnswers({
      state,
      job,
      ai,
      fields: [
        { key: 'q_late', label: 'What CAD tools do you use?', type: 'text' },
        { key: 'q_sal', label: 'Desired salary expectation', type: 'text' }, // sensitive -> filtered out!
      ],
    });
    assert.equal(draftedAnswers.length, 1);
    assert.equal(draftedAnswers[0].newlyDrafted, true);
    assert.equal(draftedAnswers[0].approved, false);
    assert.ok(stageCount >= 5);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
