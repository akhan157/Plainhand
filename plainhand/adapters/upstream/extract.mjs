// Adapted from Career Ops 1.37.0 extract.ts; MIT license retained here.
// Build-time TypeScript erasure; passwords excluded, editable/ARIA fields and hidden uploads supported.
                                                   

                          
                                                                                 
                                                                                                                     
                
                    
                     
                     
                 
                                                                                                
                                                                                               
                      
  

                                                                                 

// Extract the application form's STRUCTURE (not pixels) and TAG each control with
// a stable `data-co-field` id on the LIVE page (which the session keeps open), so
// the later fill phase can locate each field deterministically. Generic DOM/a11y
// introspection — clean ATS (Ashby/Lever/Greenhouse) work well; Workday best-effort.
export async function extractForm(ctx              )                         {
  const data = await ctx.evaluate(() => {
    const clean = (s                           ) => (s || "").replace(/\s+/g, " ").trim().slice(0, 160);
    const isUuid = (s        ) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s.trim());
    // generic placeholders that masquerade as labels (Ashby/react-select)
    // Only a short prompt is a placeholder: "Please select the country where you
    // currently reside." (Greenhouse) is the question itself.
    const isGenericPh = (s        ) => s.trim().length <= 30 && /^(start typing|select\b|choose|search\b|type\b|--|please select|e\.?g\.?)/i.test(s.trim());
    // a usable label: not empty, not a UUID, not a generic placeholder
    const ok = (s                           ) => {
      const t = (s || "").trim();
      return t && !isUuid(t) && !isGenericPh(t) ? t : "";
    };
    // Pure label text: a wrapping <label>Gender<select>…</select></label> would
    // otherwise swallow all option text (Lever). Strip controls/options first.
    // Hidden descendants are skipped too: Lever's resume label carries hidden
    // "Analyzing resume... / Couldn't auto-read resume." status spans.
    const SKIP = "input, select, textarea, option, button, [role=option], [class*='menu' i]";
    const pure = (node                , skip = "")         => {
      if (!node) return "";
      const skipped = skip ? SKIP + ", " + skip : SKIP;
      const parts           = [];
      const walk = (n      ) => {
        for (const ch of n.childNodes) {
          if (ch.nodeType === 3) { parts.push(ch.textContent || ""); continue; }
          if (ch.nodeType !== 1 || (ch           ).matches(skipped)) continue;
          const st = getComputedStyle(ch           );
          if (st.display === "none" || st.visibility === "hidden" || (ch               ).hidden) continue;
          const block = st.display !== "inline" && st.display !== "contents";
          if (block) parts.push(" ");
          walk(ch);
          if (block) parts.push(" ");
        }
      };
      walk(node);
      return clean(parts.join(""));
    };

    // The field WRAPPER (Ashby `ashby-application-form-field-entry`, Greenhouse
    // `select__container`/`field`, generic `form-group`/`fieldset`) — deliberately
    // NOT a bare `div` (that matches the immediate parent and misses the real label
    // which lives one wrapper up).
    function fieldGroup(el         )                 {
      return el.closest(
        '[class*="field-entry" i], [class*="fieldEntry" i], [class*="form-group" i], [class*="question" i], [class*="field__" i], [class*="__field" i], fieldset, [class*="field" i]',
      );
    }

    // Which controls count as fields. The main loop and the label heuristics share
    // this rule, so a control the extractor drops (password, hidden, autofill helper,
    // react-select dummy) never competes with a real field for its label.
    const SELECTOR = 'input, textarea, select, [role="combobox"], [contenteditable="true"]';
    const EXCLUDED_TYPES = ["hidden", "password", "submit", "button", "image", "reset"];
    const typeOf = (el         ) => String((el                    ).type || "").toLowerCase();
    function isEligibleControl(ctrl         )          {
      const tag = ctrl.tagName.toLowerCase();
      const itype = typeOf(ctrl);
      if (tag === "input" && EXCLUDED_TYPES.includes(itype)) return false;
      // Keep custom upload and choice widgets whose native input is hidden
      // behind a visible label. Hidden text controls are not user questions.
      if (ctrl.closest('[inert]')) return false;
      if (!["file", "radio", "checkbox"].includes(itype) && ctrl.closest('[aria-hidden="true" i]')) return false;
      if ((ctrl               ).offsetParent === null && itype !== "radio" && itype !== "checkbox" && itype !== "file") return false;
      // skip ATS "autofill from resume / parse my CV" helper widgets (Ashby) — these
      // are convenience uploaders, not real application fields.
      if (ctrl.closest('[class*="autofill" i]')) return false;
      // react-select widgets render an extra internal/autosize <input> next to the
      // real role=combobox input. Keep ONLY the combobox; drop the dummy (it's the
      // "Untitled field" noise). The combobox carries the question's aria label.
      if (tag === "input" && ctrl.getAttribute("role") !== "combobox" && ctrl.closest('[class*="select__"], .select-shell')) return false;
      return true;
    }
    const els = Array.from(document.querySelectorAll(SELECTOR));
    const eligible = new Set(els.filter(isEligibleControl));

    // Radios (and checkboxes) group by (form owner, name); an unnamed one is its own
    // group. A checkbox group is one question with several choices (Greenhouse's
    // "countries you anticipate working in"), never thirty separate fields.
    const choiceGroups = (kind        ) => {
      const groups = new Map                    ();
      const byOwner = new Map                                        ();
      for (const r of els) {
        if (!eligible.has(r) || r.tagName.toLowerCase() !== "input" || typeOf(r) !== kind) continue;
        const name = (r                    ).name;
        if (!name) { groups.set(r, [r]); continue; }
        const owner = (r                    ).form || null;
        let names = byOwner.get(owner);
        if (!names) byOwner.set(owner, (names = new Map()));
        let group = names.get(name);
        if (!group) names.set(name, (group = []));
        group.push(r);
        groups.set(r, group);
      }
      return groups;
    };
    const radioGroups = choiceGroups("radio");
    const checkboxGroups = choiceGroups("checkbox");

    // Distinct form fields: a radio group counts once, and a composite widget
    // (combobox / react-select wrapper with its dummy <input>) counts once, so a
    // single question's wrapper is never mistaken for a multi-field container. A
    // composite wrapper only merges controls when it holds at most one combobox:
    // a broad `select__` section around two comboboxes keeps them distinct.
    const COMPOSITE = '[role="combobox"], [class*="select__"], .select-shell';
    const comboCount = new Map                 ();
    const combos = (p         ) => {
      let n = comboCount.get(p);
      if (n === undefined) {
        n = p.querySelectorAll('[role="combobox"]').length + (p.getAttribute("role") === "combobox" ? 1 : 0);
        comboCount.set(p, n);
      }
      return n;
    };
    const keyCache = new Map                                        ();
    function controlKey(ctrl         , scope                )          {
      let perScope = keyCache.get(ctrl);
      if (!perScope) keyCache.set(ctrl, (perScope = new Map()));
      if (perScope.has(scope)) return perScope.get(scope)         ;
      let key          = ctrl;
      for (let p                 = ctrl; p; p = p.parentElement) {
        if (p.matches(COMPOSITE) && combos(p) <= 1) key = p;
        if (p === scope) break;
      }
      if (key === ctrl && radioGroups.has(ctrl)) key = (radioGroups.get(ctrl)            )[0];
      else if (key === ctrl && checkboxGroups.has(ctrl)) key = (checkboxGroups.get(ctrl)            )[0];
      perScope.set(scope, key);
      return key;
    }
    const inside = new Map                     ();
    const controlsIn = (node         )            => {
      let list = inside.get(node);
      if (!list) {
        list = Array.from(node.querySelectorAll(SELECTOR)).filter((ctrl) => eligible.has(ctrl));
        inside.set(node, list);
      }
      return list;
    };
    // Distinct field keys under `node`, stopping at two: callers only ask whether
    // there is none, one (and which), or more than one.
    const keysCache = new Map                                            ();
    function fieldKeys(node         , scope = node)               {
      let perScope = keysCache.get(node);
      if (!perScope) keysCache.set(node, (perScope = new Map()));
      const hit = perScope.get(scope);
      if (hit) return hit;
      const keys = new Set         ();
      for (const ctrl of controlsIn(node)) {
        keys.add(controlKey(ctrl, scope));
        if (keys.size > 1) break;
      }
      perScope.set(scope, keys);
      return keys;
    }
    const multiField = (scope         ) => fieldKeys(scope).size > 1;
    // A candidate label belongs to a DIFFERENT control when it is a <label for=…>
    // naming another id (an empty for="" labels nothing), wraps another control, or
    // its nearest control-bearing ancestor (up to `scope`) holds some other field —
    // e.g. an earlier field's label inside a shared <form>/section must not be
    // borrowed by an unlabeled one.
    function foreignLabel(lab         , el         , scope         )          {
      if (lab.tagName === "LABEL") {
        const f = lab.getAttribute("for");
        // A for= naming a different element labels that element. One naming no
        // element at all (Ashby's question titles point at the field path, while the
        // radios, yes/no box and location combobox carry other ids or none) proves
        // nothing; the structural checks below decide.
        if (f !== null && (f === "" || (f !== (el               ).id && document.getElementById(f)))) return true;
      }
      const mine = controlKey(el, scope);
      if (controlsIn(lab).some((ctrl) => controlKey(ctrl, scope) !== mine)) return true;
      for (let p                 = lab.parentElement; p; p = p.parentElement) {
        const keys = fieldKeys(p, scope);
        if (keys.size) return keys.size > 1 || !keys.has(mine);
        if (p === scope) break;
      }
      return true;
    }
    function ownLabel(scope         , el         , selector        )         {
      for (const lab of Array.from(scope.querySelectorAll(selector))) {
        if (foreignLabel(lab, el, scope)) continue;
        const t = ok(pure(lab));
        if (t) return t;
      }
      return "";
    }

    const questionTitle = '[class*="question-title" i]';
    function portalQuestion(el) {
      const card = el.closest('li.application-question');
      if (/^cards\[[^\]]+\]\[field\d+\]$/i.test(el.name || '') && card) {
        for (const selector of ['.application-label .text', '.application-label', '.text, [class*="card-title" i], legend']) {
          const label = ok(pure(card.querySelector(selector)));
          if (label) return label;
        }
      }
      for (let scope = el.parentElement; scope && scope !== document.body && !multiField(scope); scope = scope.parentElement) {
        const title = ownLabel(scope, el, questionTitle);
        if (title) return title;
      }
      return "";
    }

    const cleanLabel = value => clean(
      (value || '').replace(/\s+\bATTACH\s+(?:R[ÉE]SUM[ÉE](?:\s*\/\s*CV)?|CV|COVER LETTER)\b/gi, '')
        .replace(/^ATTACH\s+(?=(?:R[ÉE]SUM[ÉE]|CV|COVER LETTER)\b)/i, '')
        .replace(/(?:\s*[*✱])+\s*$/, ''),
    );

    function uploadLabel(el) {
      for (let scope = el.parentElement; scope && scope !== document.body && !multiField(scope); scope = scope.parentElement) {
        for (const node of scope.querySelectorAll('label, legend, [class*="label" i], [class*="title" i], h3, h4')) {
          const text = cleanLabel(pure(node));
          if (/^(?:r[ée]sum[ée](?:\s*\/\s*cv)?|cv|cover letter)$/i.test(text)) return text;
        }
      }
      const name = (el.name || el.id || '').replace(/[_-]/g, ' ');
      if (/cover\s*letter/i.test(name)) return 'Cover Letter';
      if (/r[ée]sum[ée]|\bcv\b/i.test(name)) return 'Resume/CV';
      return "";
    }

    // The control's OWN label: aria-label, aria-labelledby, <label for=id>, or a
    // wrapping <label> that does not name another id. A radio OPTION uses only this
    // (else its value) — the wrapper/ancestor heuristics below would hand every
    // unlabeled option the group's question or name.
    function directLabel(el         )         {
      const aria = el.getAttribute("aria-label");
      if (ok(aria)) return aria ;
      const labelledby = el.getAttribute("aria-labelledby");
      if (labelledby) {
        const t = labelledby.split(/\s+/).map((id) => document.getElementById(id)?.textContent || "").join(" ");
        if (ok(t)) return t;
      }
      const id = (el               ).id;
      if (id) {
        const l = document.querySelector(`label[for="${CSS.escape(id)}"]`);
        if (l && ok(pure(l))) return pure(l);
      }
      // A wrapping <label> whose for= names another id (or is empty) labels that
      // other control, not this one.
      const parentLabel = el.closest("label");
      const parentFor = parentLabel?.getAttribute("for");
      const wraps = parentLabel && (parentFor === null || parentFor === undefined || (parentFor !== "" && parentFor === (el               ).id));
      if (wraps && ok(pure(parentLabel))) return pure(parentLabel);
      return "";
    }

    // A radio OPTION without its own label: the visible text that sits next to it
    // and belongs to it alone — the text after it up to the next control, or the
    // text of an immediate wrapper that holds no other control — never the group's
    // question heading or another field's label. Callers fall back to the value.
    const CONTROL = 'input, select, textarea, button, [role="combobox"], [role="radio"], [contenteditable="true"]';
    const QUESTION = 'h1, h2, h3, h4, h5, h6, legend, [class*="question" i], [class*="heading" i]';
    const isQuestionOrForeign = (node         , r         ) =>
      node.matches(QUESTION) || (node.tagName === "LABEL" && node.getAttribute("for") !== null && node.getAttribute("for") !== (r               ).id);
    function adjacentText(r         )         {
      const parts           = [];
      const siblings = Array.from(r.parentElement?.childNodes || []);
      for (const sib of siblings.slice(siblings.indexOf(r) + 1)) {
        if (sib.nodeType === 3) { parts.push(sib.textContent || ""); continue; }
        if (sib.nodeType !== 1) continue;
        const node = sib           ;
        if (node.matches(CONTROL) || node.querySelector(CONTROL) || node.tagName === "BR" || isQuestionOrForeign(node, r)) break;
        const st = getComputedStyle(node);
        if (st.display === "none" || st.visibility === "hidden" || (node               ).hidden) continue;
        parts.push(" ", pure(node), " ");
      }
      const after = ok(clean(parts.join("")));
      if (after) return after;
      const wrap = r.parentElement;
      if (!wrap || wrap === document.body || wrap === document.documentElement || wrap.matches('label, [role="radiogroup"], fieldset, form')) return "";
      if (wrap.querySelectorAll(CONTROL).length !== 1 || isQuestionOrForeign(wrap, r)) return "";
      return ok(pure(wrap, QUESTION + ', label[for]:not([for="' + CSS.escape((r               ).id || "") + '"])'));
    }
    const radioOptionLabel = (r         ) => directLabel(r) || adjacentText(r);

    function labelFor(el         )         {
      const own = directLabel(el);
      if (typeOf(el) === 'file' && (!own || /^(attach|upload|choose file)$/i.test(cleanLabel(own)))) {
        const title = uploadLabel(el);
        if (title) return title;
      }
      const question = portalQuestion(el);
      if (question) return question;
      if (own) return own;
      // the question title inside the field wrapper (handles Ashby's
      // `ashby-application-form-question-title`, Greenhouse `select__label`, etc.)
      const grp = fieldGroup(el);
      if (grp) {
        const t = ownLabel(grp, el, 'label, legend, [class*="question-title" i], [class*="heading" i], [class*="label" i], [class*="title" i]');
        if (t) return t;
      }
      // walk up a few ancestors for a nearby label/heading, stopping once an
      // ancestor holds more than one field (its labels belong to other controls)
      let c                 = el.parentElement;
      for (let i = 0; i < 4 && c && !multiField(c); i++, c = c.parentElement) {
        const t = ownLabel(c, el, 'label, legend, [class*="label" i], [class*="title" i], h3, h4, h5');
        if (t) return t;
      }
      const ph = (el                    ).placeholder;
      if (ok(ph)) return ph;
      const name = (el                    ).name;
      return /^cards\[/.test(name || '') ? "" : ok(name);
    }

    // The QUESTION of a radio group — NOT the first option's label. Look for a
    // radiogroup/fieldset aria-label/legend, else the first label/heading in the
    // group's container that isn't one of the options.
    // A shared <fieldset>/wrapper around several fields, or <body>/<html> itself
    // (e.g. <body class="application-fields">), never names one radio group.
    const dedicated = (c                )                 =>
      c && c !== document.body && c !== document.documentElement && !multiField(c) ? c : null;
    function groupLabel(firstRadio         , options          )         {
      const rg = dedicated(firstRadio.closest("[role=radiogroup], fieldset"));
      if (rg) {
        const al = rg.getAttribute("aria-label");
        if (al) return al;
        const lb = rg.getAttribute("aria-labelledby");
        if (lb) {
          const t = lb.split(/\s+/).map((id) => document.getElementById(id)?.textContent || "").join(" ");
          if (t.trim()) return t;
        }
        const legend = rg.querySelector("legend");
        if (legend?.textContent?.trim()) return legend.textContent;
      }
      const question = portalQuestion(firstRadio);
      if (question) return question;
      const optSet = new Set(options.map((o) => o.toLowerCase()));
      // Without a field wrapper, fall back to a nearby ancestor only when it is a
      // dedicated container for this one group: never <body>/<html>, and never a
      // <form>/section that also holds other fields (their headings and labels
      // belong to those fields, or to the page).
      let container = dedicated(fieldGroup(firstRadio));
      if (!container) {
        for (const c of [rg, firstRadio.parentElement?.parentElement, firstRadio.parentElement]) {
          if (dedicated(c ?? null)) { container = c ; break; }
        }
      }
      if (container) {
        const cands = container.querySelectorAll(
          'label, legend, h1, h2, h3, h4, h5, h6, [class*="question-title" i], [class*="heading" i], [class*="label" i], [class*="title" i], [class*="question" i]',
        );
        for (const c of Array.from(cands)) {
          // a label/heading owned by another control (or by a multi-field section) is not this question
          if (foreignLabel(c, firstRadio, container)) continue;
          const t = pure(c);
          if (t && t.length > 2 && t.length < 160 && !optSet.has(t.toLowerCase()) && !isUuid(t) && !isGenericPh(t)) return t;
        }
      }
      return "";
    }

    // Required although the control carries no required attribute: Ashby marks the
    // question title (class `_required_…`) of its location, radio and yes/no fields;
    // Greenhouse marks a checkbox group's fieldset with aria-required.
    function requiredMark(el         )          {
      const fieldset = el.closest("fieldset");
      if (fieldset && fieldset.getAttribute("aria-required") === "true" && !multiField(fieldset)) return true;
      const grp = el.closest('[class*="field-entry" i], [class*="fieldEntry" i], fieldset');
      if (!grp || multiField(grp)) return false;
      const title = grp.querySelector('[class*="question-title" i], legend');
      return !!title && /(?:^|[\s_-])required(?:[\s_-]|$)/i.test(title.getAttribute("class") || "");
    }

    const fields                                 = [];
    const seenRadio = new Set          ();
    let n = 0;

    for (const el of els) {
      if (!eligible.has(el)) continue;
      const tag = el.tagName.toLowerCase();
      const itype = typeOf(el);
      const isCombobox = el.getAttribute("role") === "combobox";

      const required = (el                    ).required || el.getAttribute("aria-required") === "true" || requiredMark(el);
      const nativeId = (el               ).id || undefined;
      const nativeName = (el                    ).name || undefined;
      const fid = `co${n++}`;

      if (isCombobox) {
        el.setAttribute("data-co-field", fid);
        const listIds = [el.getAttribute('aria-controls'), el.getAttribute('aria-owns'), el.getAttribute('list')].filter(Boolean).join(' ').split(/\s+/);
        const options = listIds.flatMap(id => Array.from(document.getElementById(id)?.querySelectorAll('[role="option"]:not([aria-disabled="true"]), option:not([disabled])') || []))
          .map(option => clean(option.label || option.textContent || option.value)).filter(Boolean);
        fields.push({ id: fid, type: "select", combobox: true, label: cleanLabel(labelFor(el)), required, options: [...new Set(options)], nativeId, nativeName });
        continue;
      }

      if (itype === "radio") {
        const name = (el                    ).name;
        const group = radioGroups.get(el) || [el];
        if (seenRadio.has(group)) {
          n--;
          continue;
        }
        seenRadio.add(group);
        // One slot per radio, in group order: an unlabeled, empty-valued radio keeps
        // an empty slot (never a later option's label), and fill never picks it.
        const rawOptions = group.map((r) => clean(radioOptionLabel(r) || (r                    ).value));
        const options = rawOptions.filter(Boolean);
        group.forEach((r, i) => {
          r.setAttribute("data-co-field", fid);
          r.setAttribute("data-co-option", rawOptions[i]);
        });
        fields.push({ id: fid, type: "radio", label: cleanLabel(groupLabel(el, options)) || name, required: required || group.some(r => r.required || r.getAttribute('aria-required') === 'true'), options });
        continue;
      }

      if (itype === "checkbox") {
        const group = checkboxGroups.get(el) || [el];
        if (seenRadio.has(group)) {
          n--;
          continue;
        }
        seenRadio.add(group);
        const rawOptions = group.map((r) => clean(radioOptionLabel(r) || (r                    ).value));
        group.forEach((r, i) => {
          r.setAttribute("data-co-field", fid);
          r.setAttribute("data-co-option", rawOptions[i]);
        });
        // One box is a yes/no or an attestation: its own label (or question title)
        // is the question. Several boxes are choices under a group question.
        const label = group.length > 1 ? groupLabel(el, rawOptions.filter(Boolean)) : labelFor(el);
        fields.push({ id: fid, type: "checkbox", label: cleanLabel(label) || (el                    ).name || "", required: required || group.some(r => r.required || r.getAttribute('aria-required') === 'true'), options: group.length > 1 ? rawOptions.filter(Boolean) : [], nativeId, nativeName });
        continue;
      }

      el.setAttribute("data-co-field", fid);

      if (tag === "select") {
        const options = Array.from((el                     ).options).map((o) => clean(o.textContent)).filter((o) => o && !/^(select|choose|--)/i.test(o));
        fields.push({ id: fid, type: "select", label: cleanLabel(labelFor(el)), required, options, nativeId, nativeName });
        continue;
      }
      const type = tag === "textarea" ? "textarea" : ["email", "tel", "url", "number", "date", "checkbox", "file"].includes(itype) ? itype : "text";
      const ml = (el                    ).maxLength;
      fields.push({
        id: fid,
        type,
        label: cleanLabel(labelFor(el)),
        required,
        maxLength: ml && ml > 0 ? ml : undefined,
        value: (el                    ).value || undefined,
        nativeId,
        nativeName,
      });
    }
    return { title: document.title, fields };
  });

  return { title: data.title, url: ctx.url(), fields: data.fields                 };
}
