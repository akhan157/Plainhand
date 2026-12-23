// Plainhand v2 form extraction and safety helpers. See vendor/LICENSE.
;(() => {
  'use strict'
  if (globalThis.__plainhandVendor) return
  const __modules = {}
  // ---- plainhand/field-policy.mjs
  __modules['plainhand/field-policy.mjs'] = (() => {
    // One policy for questions a machine must never answer on the candidate's behalf.
    function isSensitiveLabel(label) {
      // Large-employer portals also ask for age, national identifiers, conviction
      // history and pay rate in their own words; those are the candidate's to answer too.
      return /sponsor|authoriz|eligible|gender|race|veteran|disabil|salary|compens|consent|agree|legal|citizen|relocat|privacy|ethnic|\bcountry\s+of\s+birth\b|\bnationality\b|\b(?:hispanic|latin[oa]|latinx)\b|\bright\s+to\s+work\b|\bvisa\s+support\b|\bwork\s+permit\b|\bage\b|years of age|date of birth|birth ?date|\bdob\b|\bssn\b|social security|convict|felony|criminal|background check|desired pay|pay rate|pay expectation|\bwages?\b|hourly rate/i.test(
        String(label || ''),
      )
    }

    return { isSensitiveLabel }
  })()

  // ---- plainhand/adapters/upstream/option-match.mjs
  __modules['plainhand/adapters/upstream/option-match.mjs'] = (() => {
    /**
     * Which option of an open combobox menu the fill step may click for an answer.
     *
     * An exact label (trimmed, case-insensitive) wins. Otherwise only a whole-word
     * match is accepted, and only when exactly one option has it: a substring
     * match let "US" click "Australia" and "Male" click "Female". -1 means leave
     * the field for the person.
     */

    const norm = (s) =>
      String(s ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase()

    /**
     * @param {string[]} optionTexts
     * @param {string} value
     * @returns {number}
     */
    function pickComboboxOption(optionTexts, value) {
      const want = norm(value)
      if (!want) return -1
      const texts = optionTexts.map(norm)
      const exact = texts.indexOf(want)
      if (exact >= 0) return exact
      const esc = want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const word = new RegExp(`(^|[^\\p{L}\\p{N}])${esc}($|[^\\p{L}\\p{N}])`, 'u')
      const hits = texts.flatMap((t, i) => (word.test(t) ? [i] : []))
      return hits.length === 1 ? hits[0] : -1
    }

    return { pickComboboxOption }
  })()

  // ---- plainhand/adapters/upstream/resume-label.mjs
  __modules['plainhand/adapters/upstream/resume-label.mjs'] = (() => {
    /**
     * Whether a file field's label asks for the candidate's résumé, the one upload
     * the apply flow attaches itself. Shared by the fill step (`session.ts`) and the
     * review screen (`apply-view.tsx`) so the badge and the upload agree. Covers the
     * locales the repo ships modes for; other uploads stay with the person.
     */
    const RESUME_LABEL_RX =
      /resume|résumé|\bcv\b|curr[ií]cul(?:um|o)|lebenslauf|резюме|życiorys|özgeçmiş|履歴書|職務経歴書|简历|簡歷|履歷|이력서|السيرة الذاتية|रिज्यूमे|बायोडाटा|riwayat hidup/iu

    /** @param {string | undefined} label */
    function isResumeLabel(label) {
      return RESUME_LABEL_RX.test(label || '')
    }

    return { isResumeLabel }
  })()

  // ---- plainhand/adapters/upstream/submit-guard.mjs
  __modules['plainhand/adapters/upstream/submit-guard.mjs'] = (() => {
    /**
     * submit-guard.mjs — the one definition of "this control submits the form",
     * shared by the two places in the agentic drive loop that have to agree on it:
     * the snapshot that decides which elements the planner may address
     * (`web/src/lib/apply/drive.ts`), and the action path that executes what it
     * picked (`element-facts.mjs`).
     *
     * NEVER-SUBMIT is by construction for the planner's ACTION VOCABULARY
     * (`web/AGENTS.md`: "There is no exception, no flag"): there is no "submit"
     * action to issue, a control this guard recognises as a submit control is
     * listed with no ref so it cannot be named, and the guard cannot rest on a
     * string the planner never saw. The snapshot labels an element
     * `aria-label || placeholder || text || value || name`; the click guard used
     * to test `innerText || value` only, which is empty for an icon-only
     * `<button aria-label="Submit application">`, against a regex of English and
     * Spanish words, which does not contain "Absenden" or "Отправить". Both call
     * sites now read the same element facts and call the same predicate.
     *
     * What this does NOT construct away: an allowed control's own JS handler can
     * still call `form.submit()`/`requestSubmit()` on a click this guard has no
     * wording or shape to object to (a `<button type="button">Continue</button>`
     * that quietly files the form). No DOM heuristic closes that; only an
     * independent interlock on the `submit`/`requestSubmit` event itself would,
     * and that is the documented next step (PR body, "Out of scope"), not this
     * guard's job.
     *
     * Plain .mjs (same pattern as exit.mjs / cv-match.mjs) so `node --test` imports
     * it with no build step and every branch can be pinned in a test.
     */

    /**
     * The facts both call sites decide on, read from the live DOM by `factsOf`
     * (`element-facts.mjs`):
     *
     * - `tag`          lowercase tag name
     * - `type`         the authored `type` attribute, lowercased ("" when absent).
     *                  Not `el.type`: the DOM resolves a missing button type to
     *                  "submit", which would hide the case below it.
     * - `role`         explicit role, else the tag (`a` reads as "link")
     * - `inForm`       the element belongs to a `<form>`
     * - `aria` `placeholder` `text` `value` `name`  the label sources, raw. `aria`
     *                  is the accessible name: `aria-label`, or the text of the
     *                  `aria-labelledby` targets when there is no `aria-label`.
     * - `title` `alt`  further names an icon-only control can carry. Classification
     *                  only: they never reach the snapshot line (see snapshotLabel).
     *
     * @typedef {{ tag?: string, type?: string, role?: string, inForm?: boolean,
     *             aria?: string, placeholder?: string, text?: string, value?: string,
     *             name?: string, title?: string, alt?: string }} ElementFacts
     */

    // Whitespace-collapsed, uncapped: what the guard classifies on.
    const collapse = (s) => (s || '').replace(/\s+/g, ' ').trim()
    // The 80-char cap is for the snapshot line the planner reads, never for the
    // decision: a submit term past the cap must still be seen by the guard.
    const clean = (s) => collapse(s).slice(0, 80)

    /**
     * The label the planner is shown for an element, and therefore a string the
     * guard is obliged to test.
     *
     * Deliberately narrower than what the guard reads: this is the planner's view
     * of the page, so it stays the five sources the snapshot has always printed.
     * `title` and `alt` widen the guard, not the planner.
     *
     * @param {ElementFacts} [facts]
     */
    function snapshotLabel(facts = {}) {
      return clean(labelSource(facts))
    }

    const labelSource = (facts) => facts.aria || facts.placeholder || facts.text || facts.value || facts.name

    /**
     * Every string that names this control, for classification only.
     *
     * Each source is tested on its own, not funnelled through `labelSource`'s
     * single winner: `aria` outranks `value` for the planner's display label, but
     * a control whose `aria` says "Continue" and whose `value` says "Submit
     * application" still submits — an `input[type="button"]` has no `text` to
     * fall back to, so testing only the winning source would let the losing one
     * hide the wording from the guard entirely. Deduplicated so two sources that
     * agree are not tested twice.
     *
     * `name` is deliberately left out: it is a machine identifier, not a label a
     * person reads — a field `name="submit_note"` names a text box, not a submit
     * action — so folding it in here would refuse ordinary fields for the
     * accident of their attribute name. It stays in `labelSource`, used only by
     * `snapshotLabel` below, where guessing wrong just shows the planner a worse
     * fallback label, never a false submit refusal.
     */
    const names = (facts) => {
      const seen = new Set()
      const out = []
      for (const raw of [facts.aria, facts.placeholder, facts.text, facts.value, facts.title, facts.alt]) {
        const s = collapse(raw)
        if (s && !seen.has(s)) {
          seen.add(s)
          out.push(s)
        }
      }
      return out
    }

    // Two vocabularies, because the same verb means two things on a job portal.
    //
    // SUBMIT_TERMS name the action that sends the application, in the languages
    // the portals we drive actually ship. Refused wherever they appear. Deliberately
    // bounded: every entry costs the loop a click it could otherwise make, so this
    // is the "sends it" vocabulary and not everything that moves a form forward
    // ("next", "continue", "weiter"). «Откликнуться» sits here and not below
    // because on hh.ru that button sends the response in one click, and "başvur"
    // for the same reason: on kariyer.net it completes the application. The bare
    // nl/tr send verbs are here, unlike English "send" (see IN_FORM_TERMS).
    const SUBMIT_TERMS = [
      // en
      'submit',
      'send application',
      'finish( application)?',
      'complete application',
      'apply (and|&) submit',
      // es
      'enviar',
      'finalizar',
      // de
      'absenden',
      'abschicken',
      'bewerbung senden',
      'senden',
      // fr
      'envoyer',
      'soumettre',
      // it
      'invia',
      // pt
      'enviar candidatura',
      'submeter',
      // nl
      'verzend(en)?',
      'verstu(ur|ren)',
      'sollicitatie (versturen|verzenden)',
      // pl
      'wyślij',
      'prześlij',
      // ru
      'отправить',
      'откликнуться',
      // ua
      'надіслати',
      'подати',
      // ar
      'إرسال',
      'تقديم',
      // id
      'kirim',
      // hi
      'जमा करें',
      'सबमिट',
      // da
      'indsend',
      'send ansøgning',
      // tr
      'gönder',
      'başvur',
    ]

    // IN_FORM_TERMS are refused only on a clickable inside a form. Outside a form
    // the apply verbs are the entry point the loop exists to click ("Apply for this
    // job", <a>Postuler</a>); inside one the same word is the final button. Bare
    // "send" sits here for the same reason: on a listing page it is "Send to a
    // friend", on the last step of a form it is the button that files the
    // application, and a custom ATS ships exactly that as
    // `<div role="button">Send</div>`, which no type or tag rule can catch.
    // English "send" is the one bare send verb held to a form: "Send to a friend"
    // is a listing-page link the loop may need. The nl/tr/ja/zh/ko send verbs sit
    // in the global tier above instead, because on those markets' portals the
    // bare verb IS the final button and a form-less ATS renders it outside any
    // <form>. The cost is a control like Indeed NL's bare "Versturen" on its
    // phone-confirmation step, which is refused too: the loop stops there and
    // the person clicks it, which is the side this guard errs on.
    const IN_FORM_TERMS = [
      'apply( now| for this job)?',
      'postuler',
      'candidati',
      'candidatar(-se|-me)?',
      'solliciteren',
      'solliciteer',
      'aplikuj',
      'bewerben',
      'postular(me|se)?',
      'відгукнутися',
      'lamar',
      'आवेदन करें',
      'ansøg',
      'send',
    ]

    // The same two tiers for Japanese, Chinese and Korean, matched as substrings:
    // these scripts put no spaces around words, so a term inside a real label has
    // letters on both sides (応募内容を送信する, 提交申请, 제출하기) and the
    // `\p{L}` boundaries below never match. What the substring form refuses by
    // design: 已提交 ("submitted", a tab of sent applications) and 发送验证码
    // ("send a verification code") anywhere, 応募者一覧 or 지원자 inside a form.
    // A lost click on those is the accepted price; a false allow on a real submit
    // button is not.
    const CJK_SUBMIT_TERMS = [
      // ja: submit, send
      '提出',
      '送信',
      // zh: submit, send (simplified and traditional)
      '提交',
      '发送',
      '發送',
      // ko: submit, send
      '제출',
      '보내기',
    ]
    const CJK_IN_FORM_TERMS = [
      // ja: apply
      '応募',
      // zh: apply, deliver (a résumé)
      '申请',
      '申請',
      '投递',
      '投遞',
      // ko: apply
      '지원',
    ]

    const wordRx = (terms) => new RegExp(`(^|[^\\p{L}])(${terms.join('|')})($|[^\\p{L}])`, 'iu')

    /**
     * Matches a label naming the submit action.
     *
     * The boundaries are `\p{L}` classes under the `u` flag rather than `\b`,
     * because JS word boundaries are ASCII-only: `/\bотправить\b/` matches nothing
     * at all, in either direction, so a Cyrillic submit button reads as ordinary
     * text. Not global, so the exported regex holds no `lastIndex` between calls.
     */
    const SUBMIT_RX = wordRx(SUBMIT_TERMS)

    /** Matches the in-form tier: refused only on a clickable inside a form. */
    const IN_FORM_RX = wordRx(IN_FORM_TERMS)

    const substringRx = (terms) => new RegExp(terms.join('|'), 'u')

    /** The CJK submit tier: no word boundaries, see CJK_SUBMIT_TERMS. */
    const CJK_SUBMIT_RX = substringRx(CJK_SUBMIT_TERMS)

    /** The CJK in-form tier. */
    const CJK_IN_FORM_RX = substringRx(CJK_IN_FORM_TERMS)

    const namesSubmit = (s) => SUBMIT_RX.test(s) || CJK_SUBMIT_RX.test(s)
    const namesInFormAction = (s) => IN_FORM_RX.test(s) || CJK_IN_FORM_RX.test(s)

    /**
     * A control a click can act on. The in-form tier is held to this, so a checkbox
     * labelled "Send me updates", or a field whose placeholder says "Apply by…",
     * stays fillable: neither can file an application, and refusing them would cost
     * the loop a turn for nothing.
     */
    const isClickable = (tag, type, role) =>
      tag === 'button' ||
      tag === 'a' ||
      role === 'button' ||
      role === 'link' ||
      (tag === 'input' && ['button', 'submit', 'reset', 'image'].includes(type))

    /**
     * Would clicking this element submit the application?
     *
     * Independent readings, because each one alone has a blind spot: the element's
     * own type, HTML's default (a `<button>` inside a `<form>` with no honoured
     * type is a submit button), the wording (both the label and the visible text
     * an aria-label can outrank), and the absence of any wording — an icon-only
     * control inside a form is exactly the shape of the submit button we cannot
     * identify, so it is refused rather than guessed at.
     *
     * @param {ElementFacts} [facts]
     */
    function isSubmitControl(facts = {}) {
      const tag = (facts.tag || '').toLowerCase()
      const type = (facts.type || '').toLowerCase()
      const role = (facts.role || '').toLowerCase()
      if (tag === 'input' && (type === 'submit' || type === 'image')) return true
      // A <button> honours only submit/reset/button; with anything else — absent,
      // empty, misspelt — it is still a submit button inside a form. Derived here
      // from tag and type rather than sent from the page: one less fact for the two
      // sides of the wire to disagree about.
      const declared = ['submit', 'reset', 'button'].includes(type)
      if (tag === 'button' && (type === 'submit' || (!declared && facts.inForm))) return true
      // Classified on the full label, not the 80-char snapshot line: a scripted
      // control whose submit wording sits past the display cap still submits.
      // Every source is read on its own — text, placeholder and value all read
      // even when an aria-label outranks them for display — so markup that labels
      // a button reading "Submit application" as "Continue" cannot hide the
      // wording from the guard while still showing it to the user, and `title`
      // and `alt` are read because an icon-only control is often named by them
      // alone. Held to `isClickable` for the same reason the tier below is: a
      // click is the only thing this guard is deciding about, so a fillable field
      // whose placeholder happens to read "Submit your feedback" is not one, and
      // reading every source independently must not turn that ordinary field into
      // one just because its secondary label shares a word with the vocabulary.
      const named = names(facts)
      if (isClickable(tag, type, role) && named.some(namesSubmit)) return true
      // `role="button"` counts as a button here and for the silence rule below, but
      // NOT for HTML's typeless default above: a <div> does not submit on its own,
      // while its wording and its silence read exactly like a <button>'s, and its
      // handler can call requestSubmit() either way.
      if (facts.inForm && isClickable(tag, type, role) && named.some(namesInFormAction)) return true
      // No wording at all inside a form: an icon-only <button>, a
      // <div role="button">, an unlabelled <a>, or an <input type="button"> that
      // submits through its handler. Held to `isClickable`, not to button/input
      // only: a clickable anchor with no aria, placeholder, text, value, title or
      // alt is exactly as unidentifiable as a silent <button>, and its handler can
      // call requestSubmit() the same way. Refused rather than guessed at, same as
      // the two rules above.
      if (!named.length && facts.inForm && isClickable(tag, type, role)) return true
      return false
    }

    return { snapshotLabel, SUBMIT_RX, IN_FORM_RX, CJK_SUBMIT_RX, CJK_IN_FORM_RX, isSubmitControl }
  })()

  // ---- plainhand/adapters/upstream/element-facts.mjs
  __modules['plainhand/adapters/upstream/element-facts.mjs'] = (() => {
    // Inspect the actual element immediately before acting.
    const factsOf = (el, ref) => {
      const field = /** @type {HTMLInputElement} */ (el)
      const tag = el.tagName.toLowerCase()
      const flat = (/** @type {string | null} */ s) => (s || '').replace(/\s+/g, ' ').trim()
      // The accessible name, not just the attribute: a control named through
      // aria-labelledby has no aria-label at all, and reading only the attribute
      // would leave the guard classifying an empty string.
      let aria = flat(el.getAttribute('aria-label'))
      if (!aria) {
        const ids = flat(el.getAttribute('aria-labelledby')).split(' ').filter(Boolean)
        aria = flat(ids.map((id) => document.getElementById(id)?.textContent || '').join(' ')).slice(0, 200)
      }
      return {
        ref: ref || el.getAttribute('data-co-ref') || '',
        tag,
        type: flat(el.getAttribute('type')).toLowerCase(),
        role: flat(el.getAttribute('role')).toLowerCase() || (tag === 'a' ? 'link' : tag),
        // `.form` also covers a control placed outside its form by form="id".
        inForm: Boolean(field.form) || el.closest('form') !== null,
        aria,
        placeholder: field.placeholder || '',
        // Capped here, not in Node: a [role="button"] can wrap a whole section, and
        // 70 of those would cross the wire in full every turn. Well above the 80
        // chars the snapshot line keeps, but still a cap ahead of classification:
        // a submit phrase past character 200 of an unusually large clickable is
        // invisible to isSubmitControl. Accepted: the alternative is unbounded text
        // per element every turn, or classifying inside the page.
        text: flat(el.textContent).slice(0, 200),
        value: field.value || '',
        name: field.name || '',
        // Classification only (see submit-guard.mjs): they name an icon-only
        // control that carries nothing else, and never reach the snapshot line.
        // Same 200-char cap and the same caveat as `text` above.
        title: flat(el.getAttribute('title')).slice(0, 200),
        alt: flat(el.getAttribute('alt')).slice(0, 200),
      }
    }

    return { factsOf }
  })()

  // ---- plainhand/adapters/upstream/extract.mjs
  __modules['plainhand/adapters/upstream/extract.mjs'] = (() => {
    // Adapted from Career Ops 1.37.0 extract.ts; MIT license retained here.
    // Build-time TypeScript erasure; passwords excluded, editable/ARIA fields and hidden uploads supported.

    // Extract the application form's STRUCTURE (not pixels) and TAG each control with
    // a stable `data-co-field` id on the LIVE page (which the session keeps open), so
    // the later fill phase can locate each field deterministically. Generic DOM/a11y
    // introspection — clean ATS (Ashby/Lever/Greenhouse) work well; Workday best-effort.
    async function extractForm(ctx) {
      const data = await ctx.evaluate(() => {
        const clean = (s) => (s || '').replace(/\s+/g, ' ').trim().slice(0, 160)
        const isUuid = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s.trim())
        // generic placeholders that masquerade as labels (Ashby/react-select)
        // Only a short prompt is a placeholder: "Please select the country where you
        // currently reside." (Greenhouse) is the question itself.
        const isGenericPh = (s) =>
          s.trim().length <= 30 &&
          /^(start typing|select\b|choose|search\b|type\b|--|please select|e\.?g\.?)/i.test(s.trim())
        // a usable label: not empty, not a UUID, not a generic placeholder
        const ok = (s) => {
          const t = (s || '').trim()
          return t && !isUuid(t) && !isGenericPh(t) ? t : ''
        }
        // Pure label text: a wrapping <label>Gender<select>…</select></label> would
        // otherwise swallow all option text (Lever). Strip controls/options first.
        // Hidden descendants are skipped too: Lever's resume label carries hidden
        // "Analyzing resume... / Couldn't auto-read resume." status spans.
        const SKIP = "input, select, textarea, option, button, [role=option], [class*='menu' i]"
        const pure = (node, skip = '') => {
          if (!node) return ''
          const skipped = skip ? SKIP + ', ' + skip : SKIP
          const parts = []
          const walk = (n) => {
            for (const ch of n.childNodes) {
              if (ch.nodeType === 3) {
                parts.push(ch.textContent || '')
                continue
              }
              if (ch.nodeType !== 1 || ch.matches(skipped)) continue
              const st = getComputedStyle(ch)
              if (st.display === 'none' || st.visibility === 'hidden' || ch.hidden) continue
              const block = st.display !== 'inline' && st.display !== 'contents'
              if (block) parts.push(' ')
              walk(ch)
              if (block) parts.push(' ')
            }
          }
          walk(node)
          return clean(parts.join(''))
        }

        // The field WRAPPER (Ashby `ashby-application-form-field-entry`, Greenhouse
        // `select__container`/`field`, generic `form-group`/`fieldset`) — deliberately
        // NOT a bare `div` (that matches the immediate parent and misses the real label
        // which lives one wrapper up).
        function fieldGroup(el) {
          return el.closest(
            '[class*="field-entry" i], [class*="fieldEntry" i], [class*="form-group" i], [class*="question" i], [class*="field__" i], [class*="__field" i], fieldset, [class*="field" i]',
          )
        }

        // Which controls count as fields. The main loop and the label heuristics share
        // this rule, so a control the extractor drops (password, hidden, autofill helper,
        // react-select dummy) never competes with a real field for its label.
        const SELECTOR = 'input, textarea, select, [role="combobox"], [contenteditable="true"]'
        const EXCLUDED_TYPES = ['hidden', 'password', 'submit', 'button', 'image', 'reset']
        const typeOf = (el) => String(el.type || '').toLowerCase()
        function isEligibleControl(ctrl) {
          const tag = ctrl.tagName.toLowerCase()
          const itype = typeOf(ctrl)
          if (tag === 'input' && EXCLUDED_TYPES.includes(itype)) return false
          // Keep custom upload and choice widgets whose native input is hidden
          // behind a visible label. Hidden text controls are not user questions.
          if (ctrl.closest('[inert]')) return false
          if (!['file', 'radio', 'checkbox'].includes(itype) && ctrl.closest('[aria-hidden="true" i]'))
            return false
          if (ctrl.offsetParent === null && itype !== 'radio' && itype !== 'checkbox' && itype !== 'file')
            return false
          // skip ATS "autofill from resume / parse my CV" helper widgets (Ashby) — these
          // are convenience uploaders, not real application fields.
          if (ctrl.closest('[class*="autofill" i]')) return false
          // react-select widgets render an extra internal/autosize <input> next to the
          // real role=combobox input. Keep ONLY the combobox; drop the dummy (it's the
          // "Untitled field" noise). The combobox carries the question's aria label.
          if (
            tag === 'input' &&
            ctrl.getAttribute('role') !== 'combobox' &&
            ctrl.closest('[class*="select__"], .select-shell')
          )
            return false
          return true
        }
        const els = Array.from(document.querySelectorAll(SELECTOR))
        const eligible = new Set(els.filter(isEligibleControl))

        // Radios (and checkboxes) group by (form owner, name); an unnamed one is its own
        // group. A checkbox group is one question with several choices (Greenhouse's
        // "countries you anticipate working in"), never thirty separate fields.
        const choiceGroups = (kind) => {
          const groups = new Map()
          const byOwner = new Map()
          for (const r of els) {
            if (!eligible.has(r) || r.tagName.toLowerCase() !== 'input' || typeOf(r) !== kind) continue
            const name = r.name
            if (!name) {
              groups.set(r, [r])
              continue
            }
            const owner = r.form || null
            let names = byOwner.get(owner)
            if (!names) byOwner.set(owner, (names = new Map()))
            let group = names.get(name)
            if (!group) names.set(name, (group = []))
            group.push(r)
            groups.set(r, group)
          }
          return groups
        }
        const radioGroups = choiceGroups('radio')
        const checkboxGroups = choiceGroups('checkbox')

        // Distinct form fields: a radio group counts once, and a composite widget
        // (combobox / react-select wrapper with its dummy <input>) counts once, so a
        // single question's wrapper is never mistaken for a multi-field container. A
        // composite wrapper only merges controls when it holds at most one combobox:
        // a broad `select__` section around two comboboxes keeps them distinct.
        const COMPOSITE = '[role="combobox"], [class*="select__"], .select-shell'
        const comboCount = new Map()
        const combos = (p) => {
          let n = comboCount.get(p)
          if (n === undefined) {
            n =
              p.querySelectorAll('[role="combobox"]').length + (p.getAttribute('role') === 'combobox' ? 1 : 0)
            comboCount.set(p, n)
          }
          return n
        }
        const keyCache = new Map()
        function controlKey(ctrl, scope) {
          let perScope = keyCache.get(ctrl)
          if (!perScope) keyCache.set(ctrl, (perScope = new Map()))
          if (perScope.has(scope)) return perScope.get(scope)
          let key = ctrl
          for (let p = ctrl; p; p = p.parentElement) {
            if (p.matches(COMPOSITE) && combos(p) <= 1) key = p
            if (p === scope) break
          }
          if (key === ctrl && radioGroups.has(ctrl)) key = radioGroups.get(ctrl)[0]
          else if (key === ctrl && checkboxGroups.has(ctrl)) key = checkboxGroups.get(ctrl)[0]
          perScope.set(scope, key)
          return key
        }
        const inside = new Map()
        const controlsIn = (node) => {
          let list = inside.get(node)
          if (!list) {
            list = Array.from(node.querySelectorAll(SELECTOR)).filter((ctrl) => eligible.has(ctrl))
            inside.set(node, list)
          }
          return list
        }
        // Distinct field keys under `node`, stopping at two: callers only ask whether
        // there is none, one (and which), or more than one.
        const keysCache = new Map()
        function fieldKeys(node, scope = node) {
          let perScope = keysCache.get(node)
          if (!perScope) keysCache.set(node, (perScope = new Map()))
          const hit = perScope.get(scope)
          if (hit) return hit
          const keys = new Set()
          for (const ctrl of controlsIn(node)) {
            keys.add(controlKey(ctrl, scope))
            if (keys.size > 1) break
          }
          perScope.set(scope, keys)
          return keys
        }
        const multiField = (scope) => fieldKeys(scope).size > 1
        // A candidate label belongs to a DIFFERENT control when it is a <label for=…>
        // naming another id (an empty for="" labels nothing), wraps another control, or
        // its nearest control-bearing ancestor (up to `scope`) holds some other field —
        // e.g. an earlier field's label inside a shared <form>/section must not be
        // borrowed by an unlabeled one.
        function foreignLabel(lab, el, scope) {
          if (lab.tagName === 'LABEL') {
            const f = lab.getAttribute('for')
            // A for= naming a different element labels that element. One naming no
            // element at all (Ashby's question titles point at the field path, while the
            // radios, yes/no box and location combobox carry other ids or none) proves
            // nothing; the structural checks below decide.
            if (f !== null && (f === '' || (f !== el.id && document.getElementById(f)))) return true
          }
          const mine = controlKey(el, scope)
          if (controlsIn(lab).some((ctrl) => controlKey(ctrl, scope) !== mine)) return true
          for (let p = lab.parentElement; p; p = p.parentElement) {
            const keys = fieldKeys(p, scope)
            if (keys.size) return keys.size > 1 || !keys.has(mine)
            if (p === scope) break
          }
          return true
        }
        function ownLabel(scope, el, selector) {
          for (const lab of Array.from(scope.querySelectorAll(selector))) {
            if (foreignLabel(lab, el, scope)) continue
            const t = ok(pure(lab))
            if (t) return t
          }
          return ''
        }

        const questionTitle = '[class*="question-title" i]'
        function portalQuestion(el) {
          const card = el.closest('li.application-question')
          if (/^cards\[[^\]]+\]\[field\d+\]$/i.test(el.name || '') && card) {
            for (const selector of [
              '.application-label .text',
              '.application-label',
              '.text, [class*="card-title" i], legend',
            ]) {
              const label = ok(pure(card.querySelector(selector)))
              if (label) return label
            }
          }
          for (
            let scope = el.parentElement;
            scope && scope !== document.body && !multiField(scope);
            scope = scope.parentElement
          ) {
            const title = ownLabel(scope, el, questionTitle)
            if (title) return title
          }
          return ''
        }

        const cleanLabel = (value) =>
          clean(
            (value || '')
              .replace(/\s+\bATTACH\s+(?:R[ÉE]SUM[ÉE](?:\s*\/\s*CV)?|CV|COVER LETTER)\b/gi, '')
              .replace(/^ATTACH\s+(?=(?:R[ÉE]SUM[ÉE]|CV|COVER LETTER)\b)/i, '')
              .replace(/(?:\s*[*✱])+\s*$/, ''),
          )

        function uploadLabel(el) {
          for (
            let scope = el.parentElement;
            scope && scope !== document.body && !multiField(scope);
            scope = scope.parentElement
          ) {
            for (const node of scope.querySelectorAll(
              'label, legend, [class*="label" i], [class*="title" i], h3, h4',
            )) {
              const text = cleanLabel(pure(node))
              if (/^(?:r[ée]sum[ée](?:\s*\/\s*cv)?|cv|cover letter)$/i.test(text)) return text
            }
          }
          const name = (el.name || el.id || '').replace(/[_-]/g, ' ')
          if (/cover\s*letter/i.test(name)) return 'Cover Letter'
          if (/r[ée]sum[ée]|\bcv\b/i.test(name)) return 'Resume/CV'
          return ''
        }

        // The control's OWN label: aria-label, aria-labelledby, <label for=id>, or a
        // wrapping <label> that does not name another id. A radio OPTION uses only this
        // (else its value) — the wrapper/ancestor heuristics below would hand every
        // unlabeled option the group's question or name.
        function directLabel(el) {
          const aria = el.getAttribute('aria-label')
          if (ok(aria)) return aria
          const labelledby = el.getAttribute('aria-labelledby')
          if (labelledby) {
            const t = labelledby
              .split(/\s+/)
              .map((id) => document.getElementById(id)?.textContent || '')
              .join(' ')
            if (ok(t)) return t
          }
          const id = el.id
          if (id) {
            const l = document.querySelector(`label[for="${CSS.escape(id)}"]`)
            if (l && ok(pure(l))) return pure(l)
          }
          // A wrapping <label> whose for= names another id (or is empty) labels that
          // other control, not this one.
          const parentLabel = el.closest('label')
          const parentFor = parentLabel?.getAttribute('for')
          const wraps =
            parentLabel &&
            (parentFor === null || parentFor === undefined || (parentFor !== '' && parentFor === el.id))
          if (wraps && ok(pure(parentLabel))) return pure(parentLabel)
          return ''
        }

        // A radio OPTION without its own label: the visible text that sits next to it
        // and belongs to it alone — the text after it up to the next control, or the
        // text of an immediate wrapper that holds no other control — never the group's
        // question heading or another field's label. Callers fall back to the value.
        const CONTROL =
          'input, select, textarea, button, [role="combobox"], [role="radio"], [contenteditable="true"]'
        const QUESTION = 'h1, h2, h3, h4, h5, h6, legend, [class*="question" i], [class*="heading" i]'
        const isQuestionOrForeign = (node, r) =>
          node.matches(QUESTION) ||
          (node.tagName === 'LABEL' && node.getAttribute('for') !== null && node.getAttribute('for') !== r.id)
        function adjacentText(r) {
          const parts = []
          const siblings = Array.from(r.parentElement?.childNodes || [])
          for (const sib of siblings.slice(siblings.indexOf(r) + 1)) {
            if (sib.nodeType === 3) {
              parts.push(sib.textContent || '')
              continue
            }
            if (sib.nodeType !== 1) continue
            const node = sib
            if (
              node.matches(CONTROL) ||
              node.querySelector(CONTROL) ||
              node.tagName === 'BR' ||
              isQuestionOrForeign(node, r)
            )
              break
            const st = getComputedStyle(node)
            if (st.display === 'none' || st.visibility === 'hidden' || node.hidden) continue
            parts.push(' ', pure(node), ' ')
          }
          const after = ok(clean(parts.join('')))
          if (after) return after
          const wrap = r.parentElement
          if (
            !wrap ||
            wrap === document.body ||
            wrap === document.documentElement ||
            wrap.matches('label, [role="radiogroup"], fieldset, form')
          )
            return ''
          if (wrap.querySelectorAll(CONTROL).length !== 1 || isQuestionOrForeign(wrap, r)) return ''
          return ok(pure(wrap, QUESTION + ', label[for]:not([for="' + CSS.escape(r.id || '') + '"])'))
        }
        const radioOptionLabel = (r) => directLabel(r) || adjacentText(r)

        function labelFor(el) {
          const own = directLabel(el)
          if (typeOf(el) === 'file' && (!own || /^(attach|upload|choose file)$/i.test(cleanLabel(own)))) {
            const title = uploadLabel(el)
            if (title) return title
          }
          const question = portalQuestion(el)
          if (question) return question
          if (own) return own
          // the question title inside the field wrapper (handles Ashby's
          // `ashby-application-form-question-title`, Greenhouse `select__label`, etc.)
          const grp = fieldGroup(el)
          if (grp) {
            const t = ownLabel(
              grp,
              el,
              'label, legend, [class*="question-title" i], [class*="heading" i], [class*="label" i], [class*="title" i]',
            )
            if (t) return t
          }
          // walk up a few ancestors for a nearby label/heading, stopping once an
          // ancestor holds more than one field (its labels belong to other controls)
          let c = el.parentElement
          for (let i = 0; i < 4 && c && !multiField(c); i++, c = c.parentElement) {
            const t = ownLabel(c, el, 'label, legend, [class*="label" i], [class*="title" i], h3, h4, h5')
            if (t) return t
          }
          const ph = el.placeholder
          if (ok(ph)) return ph
          const name = el.name
          return /^cards\[/.test(name || '') ? '' : ok(name)
        }

        // The QUESTION of a radio group — NOT the first option's label. Look for a
        // radiogroup/fieldset aria-label/legend, else the first label/heading in the
        // group's container that isn't one of the options.
        // A shared <fieldset>/wrapper around several fields, or <body>/<html> itself
        // (e.g. <body class="application-fields">), never names one radio group.
        const dedicated = (c) =>
          c && c !== document.body && c !== document.documentElement && !multiField(c) ? c : null
        function groupLabel(firstRadio, options) {
          const rg = dedicated(firstRadio.closest('[role=radiogroup], fieldset'))
          if (rg) {
            const al = rg.getAttribute('aria-label')
            if (al) return al
            const lb = rg.getAttribute('aria-labelledby')
            if (lb) {
              const t = lb
                .split(/\s+/)
                .map((id) => document.getElementById(id)?.textContent || '')
                .join(' ')
              if (t.trim()) return t
            }
            const legend = rg.querySelector('legend')
            if (legend?.textContent?.trim()) return legend.textContent
          }
          const question = portalQuestion(firstRadio)
          if (question) return question
          const optSet = new Set(options.map((o) => o.toLowerCase()))
          // Without a field wrapper, fall back to a nearby ancestor only when it is a
          // dedicated container for this one group: never <body>/<html>, and never a
          // <form>/section that also holds other fields (their headings and labels
          // belong to those fields, or to the page).
          let container = dedicated(fieldGroup(firstRadio))
          if (!container) {
            for (const c of [rg, firstRadio.parentElement?.parentElement, firstRadio.parentElement]) {
              if (dedicated(c ?? null)) {
                container = c
                break
              }
            }
          }
          if (container) {
            const cands = container.querySelectorAll(
              'label, legend, h1, h2, h3, h4, h5, h6, [class*="question-title" i], [class*="heading" i], [class*="label" i], [class*="title" i], [class*="question" i]',
            )
            for (const c of Array.from(cands)) {
              // a label/heading owned by another control (or by a multi-field section) is not this question
              if (foreignLabel(c, firstRadio, container)) continue
              const t = pure(c)
              if (
                t &&
                t.length > 2 &&
                t.length < 160 &&
                !optSet.has(t.toLowerCase()) &&
                !isUuid(t) &&
                !isGenericPh(t)
              )
                return t
            }
          }
          return ''
        }

        // Required although the control carries no required attribute: Ashby marks the
        // question title (class `_required_…`) of its location, radio and yes/no fields;
        // Greenhouse marks a checkbox group's fieldset with aria-required.
        function requiredMark(el) {
          const fieldset = el.closest('fieldset')
          if (fieldset && fieldset.getAttribute('aria-required') === 'true' && !multiField(fieldset))
            return true
          const grp = el.closest('[class*="field-entry" i], [class*="fieldEntry" i], fieldset')
          if (!grp || multiField(grp)) return false
          const title = grp.querySelector('[class*="question-title" i], legend')
          return !!title && /(?:^|[\s_-])required(?:[\s_-]|$)/i.test(title.getAttribute('class') || '')
        }

        const fields = []
        const seenRadio = new Set()
        let n = 0

        for (const el of els) {
          if (!eligible.has(el)) continue
          const tag = el.tagName.toLowerCase()
          const itype = typeOf(el)
          const isCombobox = el.getAttribute('role') === 'combobox'

          const required = el.required || el.getAttribute('aria-required') === 'true' || requiredMark(el)
          const nativeId = el.id || undefined
          const nativeName = el.name || undefined
          const fid = `co${n++}`

          if (isCombobox) {
            el.setAttribute('data-co-field', fid)
            const listIds = [
              el.getAttribute('aria-controls'),
              el.getAttribute('aria-owns'),
              el.getAttribute('list'),
            ]
              .filter(Boolean)
              .join(' ')
              .split(/\s+/)
            const options = listIds
              .flatMap((id) =>
                Array.from(
                  document
                    .getElementById(id)
                    ?.querySelectorAll(
                      '[role="option"]:not([aria-disabled="true"]), option:not([disabled])',
                    ) || [],
                ),
              )
              .map((option) => clean(option.label || option.textContent || option.value))
              .filter(Boolean)
            fields.push({
              id: fid,
              type: 'select',
              combobox: true,
              label: cleanLabel(labelFor(el)),
              required,
              options: [...new Set(options)],
              nativeId,
              nativeName,
            })
            continue
          }

          if (itype === 'radio') {
            const name = el.name
            const group = radioGroups.get(el) || [el]
            if (seenRadio.has(group)) {
              n--
              continue
            }
            seenRadio.add(group)
            // One slot per radio, in group order: an unlabeled, empty-valued radio keeps
            // an empty slot (never a later option's label), and fill never picks it.
            const rawOptions = group.map((r) => clean(radioOptionLabel(r) || r.value))
            const options = rawOptions.filter(Boolean)
            group.forEach((r, i) => {
              r.setAttribute('data-co-field', fid)
              r.setAttribute('data-co-option', rawOptions[i])
            })
            fields.push({
              id: fid,
              type: 'radio',
              label: cleanLabel(groupLabel(el, options)) || name,
              required:
                required || group.some((r) => r.required || r.getAttribute('aria-required') === 'true'),
              options,
            })
            continue
          }

          if (itype === 'checkbox') {
            const group = checkboxGroups.get(el) || [el]
            if (seenRadio.has(group)) {
              n--
              continue
            }
            seenRadio.add(group)
            const rawOptions = group.map((r) => clean(radioOptionLabel(r) || r.value))
            group.forEach((r, i) => {
              r.setAttribute('data-co-field', fid)
              r.setAttribute('data-co-option', rawOptions[i])
            })
            // One box is a yes/no or an attestation: its own label (or question title)
            // is the question. Several boxes are choices under a group question.
            const label = group.length > 1 ? groupLabel(el, rawOptions.filter(Boolean)) : labelFor(el)
            fields.push({
              id: fid,
              type: 'checkbox',
              label: cleanLabel(label) || el.name || '',
              required:
                required || group.some((r) => r.required || r.getAttribute('aria-required') === 'true'),
              options: group.length > 1 ? rawOptions.filter(Boolean) : [],
              nativeId,
              nativeName,
            })
            continue
          }

          el.setAttribute('data-co-field', fid)

          if (tag === 'select') {
            const options = Array.from(el.options)
              .map((o) => clean(o.textContent))
              .filter((o) => o && !/^(select|choose|--)/i.test(o))
            fields.push({
              id: fid,
              type: 'select',
              label: cleanLabel(labelFor(el)),
              required,
              options,
              nativeId,
              nativeName,
            })
            continue
          }
          const type =
            tag === 'textarea'
              ? 'textarea'
              : ['email', 'tel', 'url', 'number', 'date', 'checkbox', 'file'].includes(itype)
                ? itype
                : 'text'
          const ml = el.maxLength
          fields.push({
            id: fid,
            type,
            label: cleanLabel(labelFor(el)),
            required,
            maxLength: ml && ml > 0 ? ml : undefined,
            value: el.value || undefined,
            nativeId,
            nativeName,
          })
        }
        return { title: document.title, fields }
      })

      return { title: data.title, url: ctx.url(), fields: data.fields }
    }

    return { extractForm }
  })()

  globalThis.__plainhandVendor = Object.freeze({
    isSensitiveLabel: __modules['plainhand/field-policy.mjs'].isSensitiveLabel,
    pickComboboxOption: __modules['plainhand/adapters/upstream/option-match.mjs'].pickComboboxOption,
    isResumeLabel: __modules['plainhand/adapters/upstream/resume-label.mjs'].isResumeLabel,
    isSubmitControl: __modules['plainhand/adapters/upstream/submit-guard.mjs'].isSubmitControl,
    factsOf: __modules['plainhand/adapters/upstream/element-facts.mjs'].factsOf,
    extractForm: __modules['plainhand/adapters/upstream/extract.mjs'].extractForm,
  })
})()
