(() => {
  const PRESETS = {
    cover: {
      sourceFacts: "3 of 12 fund holdings, industrials coverage team of 4, Northbank Financial rotational program",
      draft: "I am thrilled to apply for Northbank Financial's rotational program — I am deeply passionate about financial modeling. It is not just about spreadsheets, it is about leveraging meticulous analysis to drive impact. In our student investment fund, I spearheaded valuation models for 3 of the fund's 12 holdings while fostering collaboration across our team of 4.",
      clean: "I am applying for the Financial Analyst rotational program at Northbank Financial. In our student investment fund, I led the industrials coverage team of 4 and built the valuation models behind 3 of the fund's 12 holdings. I would welcome the chance to bring that same care with assumptions to your rotations."
    },
    resume: {
      sourceFacts: "Impeller-wear test procedure, 40 bench tests, 10-hour clearance check, 2 bad batches caught",
      draft: "Spearheaded a robust impeller-wear testing framework — seamlessly executing 40 bench tests and leveraging a meticulous 10-hour clearance check, underscoring a proven track record by catching 2 bad batches.",
      clean: "Wrote an impeller-wear test procedure the lab still uses and ran 40 bench tests on it. Added a clearance check every 10 hours that caught 2 bad batches."
    },
    answer: {
      sourceFacts: "Formula SAE rear upright, SolidWorks, 18% weight cut, same load rating",
      draft: "Great question! For Formula SAE, I was thrilled to delve into redesigning the rear upright in SolidWorks. It wasn't merely an optimization — it was a pivotal testament to detail-oriented engineering, seamlessly cutting weight by 18% at the same load rating.",
      clean: "For Formula SAE, I redesigned the rear upright in SolidWorks and cut its weight by 18% at the same load rating. Writing down the load cases early made it easier for the rest of the suspension group to check the geometry before machining."
    },
    followup: {
      sourceFacts: "Dana Lee (University recruiter), Riverside Analytics, Data Analyst I, case interview with Sam Rivera",
      draft: "Hi Dana — I hope this helps! I am deeply passionate about Riverside Analytics and thrilled to align with your vibrant team after our call. Additionally, I look forward to showcasing my valuation model with Sam Rivera during the case interview.",
      clean: "Hi Dana, thank you for speaking with me about the Data Analyst I role at Riverside Analytics. I have sent the two references you requested, and I look forward to walking through one of my valuation models with Sam Rivera during the case interview."
    }
  };

  const AI_WORDS = [
    "additionally", "align with", "bolstered", "crucial", "deep dive", "delve",
    "detail-oriented", "enduring", "enhance", "fostering", "garner", "interplay",
    "intricate", "landscape", "leveraging", "meticulous", "passionate about",
    "pivotal", "proven track record", "robust", "seamless", "seamlessly",
    "showcase", "showcasing", "spearheaded", "tapestry", "testament",
    "thrilled", "underscore", "underscoring", "vibrant"
  ];

  const INSTALL_MAP = {
    unix: {
      cmd: "curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh",
      hint: "Opens http://127.0.0.1:3210 after setup. Run plainhand --check to inspect prerequisites without starting."
    },
    win: {
      cmd: "irm https://raw.githubusercontent.com/akhan157/Plainhand/main/install.ps1 | iex",
      hint: "Keeps your workspace in %USERPROFILE%\\.plainhand\\workspace and adds plainhand to your user PATH."
    },
    manual: {
      cmd: "git clone https://github.com/akhan157/plainhand.git && cd plainhand && npm run setup && npm start",
      hint: "Open http://127.0.0.1:3210 (use 127.0.0.1 rather than localhost). Data stays in the checkout folder."
    }
  };

  let currentPreset = "cover";
  let currentView = "audit";

  const draftInput = document.getElementById("draft-input");
  const sourceFactsEl = document.getElementById("source-facts-text");
  const auditOutput = document.getElementById("audit-output");
  const tellCountEl = document.getElementById("tell-count");
  const numberCheckEl = document.getElementById("number-check");
  const deskStatusEl = document.getElementById("desk-status");
  const tellListEl = document.getElementById("tell-list");
  const presetBtns = document.querySelectorAll(".preset-btn");
  const viewBtns = document.querySelectorAll("[data-view]");
  const applyBtn = document.getElementById("apply-rewrite-btn");
  const resetBtn = document.getElementById("reset-draft-btn");

  function extractNumbers(text) {
    const matches = String(text || "").match(/\$?\d[\d,]*(?:\.\d+)?%?/g) || [];
    return [...new Set(matches.map((m) => m.replace(/[$,]/g, "")))].sort();
  }

  function findSpans(text) {
    const hits = [];
    const addMatches = (regex, label) => {
      let m;
      while ((m = regex.exec(text)) !== null) {
        hits.push({ start: m.index, end: m.index + m[0].length, text: m[0], label });
      }
    };
    addMatches(/[—–]| -- /g, "dash");
    addMatches(/\b(?:not (?:just|only|merely)|wasn't merely|it is not just)\b[^.?!]*\b(?:but|it is|it was)\b/gi, "not-x-but-y");
    addMatches(/\b(?:great question!|i hope this helps!?|certainly!|let me know if)\b/gi, "chatbot");
    for (const word of AI_WORDS) {
      const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      addMatches(new RegExp(`\\b${escaped}\\b`, "gi"), `word:${word}`);
    }
    hits.sort((a, b) => a.start - b.start || b.end - a.end);
    const merged = [];
    for (const h of hits) {
      if (!merged.length || h.start >= merged[merged.length - 1].end) {
        merged.push(h);
      }
    }
    return merged;
  }

  function renderAudit() {
    const preset = PRESETS[currentPreset];
    const activeText = currentView === "final" ? preset.clean : draftInput.value;
    const spans = findSpans(activeText);

    auditOutput.textContent = "";
    if (currentView === "final" || spans.length === 0) {
      auditOutput.textContent = activeText;
    } else {
      let cursor = 0;
      for (const s of spans) {
        if (s.start > cursor) {
          auditOutput.appendChild(document.createTextNode(activeText.slice(cursor, s.start)));
        }
        const mark = document.createElement("span");
        mark.className = "tell-mark";
        mark.title = s.label;
        mark.textContent = activeText.slice(s.start, s.end);
        auditOutput.appendChild(mark);
        cursor = s.end;
      }
      if (cursor < activeText.length) {
        auditOutput.appendChild(document.createTextNode(activeText.slice(cursor)));
      }
    }

    tellCountEl.textContent = String(spans.length);
    tellCountEl.className = "tele-value " + (spans.length === 0 ? "is-clean" : "is-alert");

    const sourceNums = extractNumbers(preset.draft);
    const currentNums = extractNumbers(activeText);
    const numsExact = sourceNums.every((n) => currentNums.includes(n));
    numberCheckEl.textContent = numsExact ? `Exact (${currentNums.join(", ") || "none"})` : "Number changed";
    numberCheckEl.className = "tele-value " + (numsExact ? "is-clean" : "is-alert");

    if (spans.length === 0 && numsExact) {
      deskStatusEl.textContent = "Ready for review";
      deskStatusEl.className = "tele-value is-clean";
    } else if (!numsExact) {
      deskStatusEl.textContent = "Blocked (fact drift)";
      deskStatusEl.className = "tele-value is-alert";
    } else {
      deskStatusEl.textContent = "Tells flagged";
      deskStatusEl.className = "tele-value is-alert";
    }

    tellListEl.textContent = "";
    if (spans.length === 0) {
      const li = document.createElement("li");
      li.className = "tell-chip is-ok";
      li.textContent = "Zero AI writing tells detected";
      tellListEl.appendChild(li);
    } else {
      const uniqueLabels = [...new Set(spans.map((s) => s.label))];
      for (const label of uniqueLabels) {
        const li = document.createElement("li");
        li.className = "tell-chip";
        li.textContent = label;
        tellListEl.appendChild(li);
      }
    }
  }

  function loadPreset(key) {
    currentPreset = key;
    const preset = PRESETS[key];
    draftInput.value = preset.draft;
    sourceFactsEl.textContent = preset.sourceFacts;
    presetBtns.forEach((btn) => {
      const active = btn.dataset.preset === key;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    renderAudit();
  }

  presetBtns.forEach((btn) => {
    btn.addEventListener("click", () => loadPreset(btn.dataset.preset));
  });

  viewBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      currentView = btn.dataset.view;
      viewBtns.forEach((b) => b.classList.toggle("is-active", b === btn));
      renderAudit();
    });
  });

  draftInput.addEventListener("input", () => {
    currentView = "audit";
    viewBtns.forEach((b) => b.classList.toggle("is-active", b.dataset.view === "audit"));
    renderAudit();
  });

  applyBtn.addEventListener("click", () => {
    draftInput.value = PRESETS[currentPreset].clean;
    currentView = "audit";
    viewBtns.forEach((b) => b.classList.toggle("is-active", b.dataset.view === "audit"));
    renderAudit();
  });

  resetBtn.addEventListener("click", () => {
    draftInput.value = PRESETS[currentPreset].draft;
    currentView = "audit";
    viewBtns.forEach((b) => b.classList.toggle("is-active", b.dataset.view === "audit"));
    renderAudit();
  });

  // Install tabs & copy
  const osTabs = document.querySelectorAll(".os-tab");
  const cmdEl = document.getElementById("install-cmd");
  const hintEl = document.getElementById("install-hint");
  const copyBtn = document.getElementById("copy-cmd-btn");

  osTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const cfg = INSTALL_MAP[tab.dataset.os];
      osTabs.forEach((t) => {
        const active = t === tab;
        t.classList.toggle("is-active", active);
        t.setAttribute("aria-selected", String(active));
      });
      cmdEl.textContent = cfg.cmd;
      hintEl.textContent = cfg.hint;
      copyBtn.textContent = "Copy";
    });
  });

  copyBtn.addEventListener("click", async () => {
    const text = cmdEl.textContent.trim();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Fallback for non-secure contexts
    }
    copyBtn.textContent = "Copied";
    setTimeout(() => {
      copyBtn.textContent = "Copy";
    }, 1800);
  });

  loadPreset("cover");
})();
