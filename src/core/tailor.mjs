import { digest, newId, now, slug } from './ids.mjs';
import { buildProviderPayload, permittedFacts, permittedSources } from './privacy.mjs';
import { evaluateRequirements, checkSelectionPolicy, rankFactsForJob } from './requirements.mjs';
import { calibrateClaim } from './calibration.mjs';
import { applyHumanizedItems, humanizerRules } from './humanizer.mjs';
import { createDocument, editBullet, editCoverParagraph, estimateResumePages, fitToTargetPages } from './document.mjs';
import { renderDocumentPdfs } from './pdf.mjs';
import { sanitizePosting } from './text.mjs';
import { contactHash } from './store.mjs';
import { isSensitiveLabel } from './form-plan.mjs';
import {
  EVALUATE_REQUIREMENTS_PROMPT,
  STAGE1_SELECT_PROMPT,
  STAGE2_DRAFT_PROMPT,
  HUMANIZE_PROMPT,
  REVIEW_CLAIMS_PROMPT,
  COPILOT_EDIT_PROMPT,
  DRAFT_FORM_ANSWERS_PROMPT,
} from '../ai/prompts.mjs';

/**
 * Evaluates a job into a structured Requirement table with verified fact citations
 * and unified hard-blocker enforcement.
 */
export async function evaluateJob({ state, job, ai }) {
  const providerId = state.settings?.provider;
  const facts = permittedFacts(state);
  if (!facts.length) throw new Error('Import your resume or add career facts before evaluating a job.');

  const integrity = sanitizePosting(job.description || '');
  const payload = buildProviderPayload({ state, job, includeFacts: true, includeSamples: false });

  let raw;
  if (ai && providerId) {
    raw = await ai.call({
      providerId,
      model: state.settings?.models?.[providerId] || null,
      instruction: EVALUATE_REQUIREMENTS_PROMPT,
      payload,
    });
  } else {
    // Deterministic local fallback when no AI provider is connected yet (or offline preview)
    const ranked = rankFactsForJob(facts, [], integrity.sanitized);
    const topIds = ranked.filter(r => r.score > 0).slice(0, 5).map(r => r.fact.id);
    raw = {
      summary: topIds.length ? `Matched ${topIds.length} candidate facts against ${job.title}.` : 'Connect an AI provider for full requirement analysis.',
      requirements: [{ text: `${job.title} core qualifications`, priority: 'must-have', status: topIds.length ? 'partial' : 'missing', evidenceFactIds: topIds, note: 'Local keyword match.' }],
      hardBlockers: [],
    };
  }

  const evaluation = evaluateRequirements({
    requirements: raw?.requirements || [],
    hardBlockers: raw?.hardBlockers || [],
    permittedFacts: facts,
    summary: raw?.summary || '',
  });
  return { evaluation, integrity };
}

function buildSectionsFromSelected({ selectedFacts, draftedBullets, sectionOrder, sourceText, jobText }) {
  const bulletByFactId = new Map((draftedBullets || []).map(b => [b.factId, b.text]));
  const grouped = new Map();

  for (const fact of selectedFacts) {
    const secName = fact.section || 'Experience';
    if (!grouped.has(secName)) grouped.set(secName, []);
    const items = grouped.get(secName);
    const hKey = JSON.stringify(fact.heading || null);
    let item = items.find(i => JSON.stringify(i.heading || null) === hKey);
    if (!item) {
      item = { id: newId('item'), factId: fact.id, included: true, heading: fact.heading ? { ...fact.heading } : null, bullets: [] };
      items.push(item);
    }
    const text = String(bulletByFactId.get(fact.id) || fact.text).trim();
    const cal = calibrateClaim({
      text,
      evidenceQuotes: [fact.quote || fact.text],
      permittedSourceText: sourceText,
      jobText,
    });
    item.bullets.push({
      id: newId('bul'),
      factId: fact.id,
      text,
      included: true,
      provenance: cal.rating === 'unsupported' || cal.rating === 'stretched' ? 'needs-check' : 'verified',
      calibration: cal,
      reviewed: true,
    });
  }

  const order = Array.isArray(sectionOrder) && sectionOrder.length ? sectionOrder : ['Summary', 'Experience', 'Projects', 'Education', 'Skills', 'Certifications'];
  const rank = name => {
    const idx = order.findIndex(o => o.toLowerCase() === name.toLowerCase());
    return idx >= 0 ? idx : 100;
  };
  return [...grouped.entries()]
    .sort((a, b) => rank(a[0]) - rank(b[0]))
    .map(([name, items]) => ({ id: newId('sec'), name, items }));
}

/**
 * 2-Stage Tailoring Pipeline with Page-Fit Loop & Fallback Preservation:
 *   Stage 1: Structured fact selection & relevance ranking within page budget.
 *   Stage 2: Focused drafting -> Fact-preserving humanizer -> Independent review.
 *   Fallback: A retry error NEVER destroys a valid prior draft!
 *   Page-Fit: Measures real rendered pageCount and applies fitToTargetPages if overflowing.
 */
export async function prepareApplication({ state, job, ai, workspace, printHtmlToPdf = null }) {
  const policy = checkSelectionPolicy(job);
  if (!policy.allowed) {
    throw new Error(`Cannot prepare yet: ${policy.reasons.join(' ')} Record an override reason if you still want to apply.`);
  }

  const providerId = state.settings?.provider;
  const facts = permittedFacts(state);
  const sourceText = permittedSources(state).map(s => s.text).join('\n');
  const targetPages = (state.profile?.yearsExperience || 0) >= 10 ? 2 : (state.resumeFormat?.targetPages || 1);
  const maxBullets = targetPages === 1 ? 14 : 26;

  // ── Stage 1: Structured Selection & Relevance Ranking ─────────────────────
  const ranked = rankFactsForJob(facts, job.evaluation?.requirements || [], job.description || '');
  let selectedIds = ranked.slice(0, maxBullets).map(r => r.fact.id);
  let sectionOrder = state.resumeFormat?.sectionOrder || ['Summary', 'Experience', 'Projects', 'Education', 'Skills', 'Certifications'];
  let selectionNotes = [];

  if (ai && providerId) {
    try {
      const stage1Payload = buildProviderPayload({
        state,
        job,
        includeFacts: true,
        includeSamples: false,
        extra: {
          requirements: job.evaluation?.requirements || [],
          rankedCandidates: ranked.map(r => ({ factId: r.fact.id, score: r.score, section: r.fact.section, matchedTerms: r.matchedTerms })),
          targetPages,
          maxBullets,
        },
      });
      const sel = await ai.call({
        providerId,
        model: state.settings?.models?.[providerId] || null,
        instruction: STAGE1_SELECT_PROMPT,
        payload: stage1Payload,
      });
      const validSet = new Set(facts.map(f => f.id));
      const picked = (sel?.selectedFactIds || []).filter(id => validSet.has(id));
      if (picked.length > 0) selectedIds = picked.slice(0, maxBullets + 4);
      if (Array.isArray(sel?.sectionOrder) && sel.sectionOrder.length) sectionOrder = sel.sectionOrder;
      if (Array.isArray(sel?.dropped)) selectionNotes = sel.dropped;
    } catch {
      // Deterministic ranking already provides a clean fallback selection
    }
  }

  const factMap = new Map(facts.map(f => [f.id, f]));
  const selectedFacts = selectedIds.map(id => factMap.get(id)).filter(Boolean);
  const formFields = (job.capturedFormFields || []).filter(f => !isSensitiveLabel(f.label));

  // Build deterministic baseline document first so we ALWAYS have a safe fallback!
  const baselineDoc = createDocument({
    format: { ...state.resumeFormat, targetPages },
    summary: job.evaluation?.summary || '',
    sections: buildSectionsFromSelected({ selectedFacts, draftedBullets: [], sectionOrder, sourceText, jobText: job.description || '' }),
    coverLetter: {
      greeting: 'Dear Hiring Team,',
      paragraphs: [
        `I am applying for the ${job.title} role at ${job.company}.`,
        selectedFacts.slice(0, 2).map(f => f.text).join(' '),
      ].filter(Boolean),
      closing: 'Sincerely,',
      signature: state.profile?.name || '',
    },
    profile: state.profile,
  });

  let doc = baselineDoc;
  let formAnswers = [];
  let humanizerReport = null;
  let reviewReport = { passed: true, issues: [] };
  let fallbackUsed = false;

  // ── Stage 2: Focused Drafting + Humanize + Review (with Fallback Preservation) ──
  if (ai && providerId) {
    let validFallback = baselineDoc;
    try {
      const stage2Payload = buildProviderPayload({
        state,
        job,
        includeFacts: false,
        includeSamples: true,
        extra: {
          selectedFacts: selectedFacts.map(f => ({ id: f.id, section: f.section, heading: f.heading, text: f.text, quote: f.quote })),
          requirements: job.evaluation?.requirements || [],
          formFields: formFields.map(f => ({ key: f.key, label: f.label, type: f.type })),
        },
      });
      const drafted = await ai.call({
        providerId,
        model: state.settings?.models?.[providerId] || null,
        instruction: STAGE2_DRAFT_PROMPT,
        payload: stage2Payload,
      });

      const sections = buildSectionsFromSelected({
        selectedFacts,
        draftedBullets: drafted?.bullets || [],
        sectionOrder,
        sourceText,
        jobText: job.description || '',
      });
      doc = createDocument({
        format: { ...state.resumeFormat, targetPages },
        summary: drafted?.summary || '',
        sections,
        coverLetter: {
          greeting: drafted?.coverLetter?.greeting || 'Dear Hiring Team,',
          paragraphs: (drafted?.coverLetter?.paragraphs || []).map(text => {
            const cal = calibrateClaim({ text, evidenceQuotes: [], permittedSourceText: sourceText, jobText: job.description || '' });
            return {
              text,
              provenance: cal.rating === 'unsupported' || cal.rating === 'stretched' ? 'needs-check' : 'verified',
              calibration: cal,
              reviewed: true,
            };
          }),
          closing: drafted?.coverLetter?.closing || 'Sincerely,',
          signature: state.profile?.name || '',
        },
        profile: state.profile,
      });
      formAnswers = (drafted?.formAnswers || [])
        .filter(a => a && a.fieldKey && a.answer && !isSensitiveLabel(a.question || ''))
        .map(a => ({
          fieldKey: a.fieldKey,
          question: a.question || a.fieldKey,
          answer: String(a.answer).trim(),
          factIds: (a.factIds || []).filter(id => factMap.has(id)),
          approved: false,
          newlyDrafted: false,
        }));
      validFallback = structuredClone(doc);

      // Fact-preserving humanizer pass
      try {
        const itemsToHumanize = [
          ...doc.resume.sections.flatMap(s => s.items.flatMap(i => i.bullets.map(b => ({ id: `bul:${b.id}`, text: b.text })))),
          ...doc.coverLetter.paragraphs.map(p => ({ id: `para:${p.id}`, text: p.text })),
        ];
        if (itemsToHumanize.length) {
          const humRes = await ai.call({
            providerId,
            model: state.settings?.models?.[providerId] || null,
            instruction: `${HUMANIZE_PROMPT}\n\nRULES:\n${humanizerRules().rules.slice(0, 6000)}`,
            payload: buildProviderPayload({ state, includeFacts: false, includeSamples: true, extra: { items: itemsToHumanize } }),
          });
          const applied = applyHumanizedItems(itemsToHumanize, humRes?.items || []);
          humanizerReport = applied.report;
          const byId = new Map(applied.items.map(i => [i.id, i.text]));
          for (const sec of doc.resume.sections) {
            for (const item of sec.items) {
              for (const b of item.bullets) {
                const nextText = byId.get(`bul:${b.id}`);
                if (nextText) b.text = nextText;
              }
            }
          }
          for (const p of doc.coverLetter.paragraphs) {
            const nextText = byId.get(`para:${p.id}`);
            if (nextText) p.text = nextText;
          }
          validFallback = structuredClone(doc);
        }
      } catch {
        // Keep unhumanized valid draft rather than failing
        doc = validFallback;
      }

      // Independent factual review
      try {
        const rev = await ai.call({
          providerId,
          model: state.settings?.models?.[providerId] || null,
          instruction: REVIEW_CLAIMS_PROMPT,
          payload: buildProviderPayload({
            state,
            job,
            includeFacts: true,
            extra: {
              draft: {
                summary: doc.resume.summary,
                bullets: doc.resume.sections.flatMap(s => s.items.flatMap(i => i.bullets.map(b => ({ id: b.id, factId: b.factId, text: b.text })))),
                coverLetter: doc.coverLetter.paragraphs.map(p => ({ id: p.id, text: p.text })),
              },
            },
          }),
        });
        reviewReport = {
          passed: Boolean(rev?.passed),
          issues: Array.isArray(rev?.issues) ? rev.issues : [],
        };
        for (const issue of reviewReport.issues) {
          if (issue.severity === 'hard') {
            for (const sec of doc.resume.sections) {
              for (const item of sec.items) {
                const b = item.bullets.find(x => x.id === issue.targetId);
                if (b) { b.provenance = 'needs-check'; b.calibration = { rating: 'unsupported', signals: ['review-flagged'], reason: issue.reason }; }
              }
            }
          }
        }
      } catch {
        // Preserve valid fallback draft if review call errors
        doc = validFallback;
        fallbackUsed = true;
      }
    } catch {
      doc = validFallback;
      fallbackUsed = true;
    }
  }

  // ── Page-Fit Enforcement Loop ─────────────────────────────────────────────
  if (!estimateResumePages(doc).fits) {
    fitToTargetPages(doc, { targetPages, state });
  }

  const rendered = await renderAndStoreArtifacts({ workspace, state, job, doc, printHtmlToPdf });
  if (rendered.pageCount > targetPages) {
    fitToTargetPages(doc, { targetPages, state });
  }

  return {
    document: doc,
    formAnswers,
    usedFactIds: selectedFacts.map(f => f.id),
    selectionNotes,
    humanizerReport,
    reviewReport,
    fallbackUsed,
    artifacts: rendered.artifacts,
    ats: rendered.ats,
    pageCount: rendered.pageCount,
  };
}

export async function renderAndStoreArtifacts({ workspace, state, job, doc, printHtmlToPdf = null }) {
  const { resumeHtml, letterHtml, resumePdf, letterPdf, pageCount, ats } = await renderDocumentPdfs({
    doc,
    profile: state.profile,
    job,
    printHtmlToPdf,
  });

  const versionId = newId('v');
  const base = `${slug(job.company)}-${slug(job.title)}-${job.id.slice(-6)}/${versionId}`;
  const resArtifact = await workspace.writeArtifact(`${base}/resume.pdf`, resumePdf);
  const letArtifact = await workspace.writeArtifact(`${base}/cover-letter.pdf`, letterPdf);
  await workspace.writeArtifact(`${base}/resume.html`, resumeHtml);
  await workspace.writeArtifact(`${base}/cover-letter.html`, letterHtml);

  return {
    pageCount,
    ats,
    artifacts: {
      resumePdfPath: resArtifact.path,
      pdfHash: resArtifact.sha256,
      coverPdfPath: letArtifact.path,
      coverPdfHash: letArtifact.sha256,
      contactHash: contactHash(state.profile),
      documentHash: doc.documentHash,
      renderedAt: now(),
      pageCount,
    },
  };
}

/**
 * Targeted single-item AI copilot edit inside the Live-Page Editor.
 */
export async function copilotEditItem({ state, job, ai, targetType, targetId, action }) {
  const doc = job.document;
  if (!doc) throw new Error('Prepare a document first.');
  let currentText = '';
  if (targetType === 'bullet') {
    for (const s of doc.resume.sections) {
      for (const i of s.items) {
        const b = i.bullets.find(x => x.id === targetId);
        if (b) currentText = b.text;
      }
    }
  } else if (targetType === 'paragraph') {
    currentText = doc.coverLetter.paragraphs.find(p => p.id === targetId)?.text || '';
  }
  if (!currentText) throw new Error('Item not found.');

  const providerId = state.settings?.provider;
  let nextText = currentText;
  let note = '';
  if (ai && providerId) {
    const res = await ai.call({
      providerId,
      model: state.settings?.models?.[providerId] || null,
      instruction: COPILOT_EDIT_PROMPT,
      payload: buildProviderPayload({ state, job, includeFacts: true, extra: { action, currentText } }),
    });
    if (typeof res?.text === 'string' && res.text.trim()) nextText = res.text.trim();
    note = String(res?.note || '');
  } else if (action === 'tighten') {
    nextText = currentText.replace(/\b(?:in order to|effectively|successfully|various|utilizing)\b/gi, '').replace(/\s+/g, ' ').trim();
    note = 'Tightened filler words locally.';
  }

  if (targetType === 'bullet') {
    editBullet(doc, { bulletId: targetId, text: nextText, state, job, provenance: 'ai-copilot' });
  } else {
    editCoverParagraph(doc, { paraId: targetId, text: nextText, state, job, provenance: 'ai-copilot' });
  }
  return { text: nextText, note, document: doc };
}

/**
 * Drafts answers for newly captured employer form fields; marks them explicitly as
 * `newlyDrafted: true` so the user reviews them before any autofill!
 */
export async function draftFormAnswers({ state, job, ai, fields = [] }) {
  const safeFields = fields.filter(f => f && !isSensitiveLabel(f.label));
  if (!safeFields.length) return [];
  const providerId = state.settings?.provider;
  if (!ai || !providerId) return [];

  const res = await ai.call({
    providerId,
    model: state.settings?.models?.[providerId] || null,
    instruction: DRAFT_FORM_ANSWERS_PROMPT,
    payload: buildProviderPayload({
      state,
      job,
      includeFacts: true,
      extra: { fields: safeFields.map(f => ({ key: f.key, label: f.label, type: f.type })) },
    }),
  });
  const factSet = new Set(permittedFacts(state).map(f => f.id));
  return (res?.answers || [])
    .filter(a => a && a.fieldKey && a.answer)
    .map(a => ({
      fieldKey: a.fieldKey,
      question: a.question || a.fieldKey,
      answer: String(a.answer).trim(),
      factIds: (a.factIds || []).filter(id => factSet.has(id)),
      approved: false,
      newlyDrafted: true,
    }));
}
