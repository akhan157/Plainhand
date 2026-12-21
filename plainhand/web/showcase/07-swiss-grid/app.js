(() => {
  const ROLES = {
    northbank: {
      company: "Northbank Financial",
      title: "Financial Analyst, Rotational Program · Boston, MA",
      score: 4.6,
      summary: "Modeling and analysis work from your student investment fund matches this rotational role closely.",
      evidence: "cv.md: \"Built the valuation models behind 3 of the student investment fund's 12 holdings.\"",
      gap: "Corporate finance experience is not yet documented."
    },
    greenline: {
      company: "Greenline Software",
      title: "Business Analyst · Denver, CO · Hybrid",
      score: 4.4,
      summary: "Strong fit for turning quantitative models into team decisions.",
      evidence: "Story: \"I like getting a model to the point where someone can make a decision from it.\"",
      gap: "SQL experience is not yet documented in your sources."
    },
    cedar: {
      company: "Cedar Insurance",
      title: "Risk Analyst · Austin, TX · On-site",
      score: 3.7,
      summary: "Quantitative modeling aligns, though insurance and claims domain knowledge is missing.",
      evidence: "cv.md: \"Built the valuation models behind 3 of the student investment fund's 12 holdings.\"",
      gap: "Experience with insurance or claims data is not documented."
    },
    beacon: {
      company: "Beacon Retail Group",
      title: "Senior Merchandising Planner · Chicago, IL",
      score: 2.8,
      summary: "Posting requires 5+ years of retail inventory planning. Plainhand recommends skipping unless you record a specific reason.",
      evidence: "General spreadsheet and forecasting habits overlap partially.",
      gap: "Seniority level and retail merchandising experience are absent from your profile."
    }
  };

  const DEFAULT_BANDS = [
    { label: "4.5 to 5.0", interviews: 4, rejected: 2, silent: 1 },
    { label: "4.0 to 4.4", interviews: 2, rejected: 3, silent: 2 },
    { label: "3.0 to 3.9", interviews: 0, rejected: 3, silent: 2 },
    { label: "0.0 to 2.9", interviews: 0, rejected: 0, silent: 1 }
  ];

  let activeRole = "northbank";
  let bands = DEFAULT_BANDS.map((b) => ({ ...b }));

  const rdCompany = document.getElementById("rd-company");
  const rdTitle = document.getElementById("rd-title");
  const rdScore = document.getElementById("rd-score");
  const rdScoreBox = document.getElementById("rd-score-box");
  const rdSummary = document.getElementById("rd-summary");
  const rdEvidence = document.getElementById("rd-evidence");
  const rdGap = document.getElementById("rd-gap");
  const overrideBox = document.getElementById("override-box");
  const overrideInput = document.getElementById("override-input");
  const selectBtn = document.getElementById("select-role-btn");
  const selectStatus = document.getElementById("select-status");

  function renderRole(key) {
    activeRole = key;
    const r = ROLES[key];
    rdCompany.textContent = r.company;
    rdTitle.textContent = r.title;
    rdScore.textContent = r.score.toFixed(1);
    rdScoreBox.className = "score-box" + (r.score < 4.0 ? " is-low" : "");
    rdSummary.textContent = r.summary;
    rdEvidence.textContent = r.evidence;
    rdGap.textContent = r.gap;
    overrideBox.classList.toggle("is-hidden", r.score >= 4.0);
    overrideInput.value = "";
    selectStatus.textContent = "";
    selectStatus.className = "select-status";
    document.querySelectorAll(".role-tab").forEach((b) => {
      const active = b.dataset.role === key;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-selected", String(active));
    });
  }

  document.querySelectorAll(".role-tab").forEach((btn) => {
    btn.addEventListener("click", () => renderRole(btn.dataset.role));
  });

  selectBtn.addEventListener("click", () => {
    const r = ROLES[activeRole];
    if (r.score < 4.0 && overrideInput.value.trim().length < 5) {
      selectStatus.textContent = "Blocked: enter an override reason for scores under 4.0/5.";
      selectStatus.className = "select-status is-warn";
      overrideInput.focus();
      return;
    }
    selectStatus.textContent = r.score < 4.0
      ? `Selected with recorded override reason. Ready to prepare packet.`
      : `Selected ${r.company}. Ready to prepare tailored packet.`;
    selectStatus.className = "select-status";
  });

  const insTbody = document.getElementById("ins-tbody");
  const insBanner = document.getElementById("ins-banner");
  const silenceToggle = document.getElementById("silence-toggle");
  const thSilence = document.getElementById("th-silence");
  const resetInsBtn = document.getElementById("reset-ins-btn");

  function renderInsights() {
    const showSilence = silenceToggle.checked;
    thSilence.classList.toggle("is-hidden", !showSilence);
    insTbody.textContent = "";

    let totalObserved = 0;
    let highObs = 0;
    let highInt = 0;
    let lowObs = 0;
    let lowInt = 0;

    bands.forEach((b, idx) => {
      const observed = b.interviews + b.rejected;
      totalObserved += observed;
      if (idx <= 1) {
        highObs += observed;
        highInt += b.interviews;
      } else {
        lowObs += observed;
        lowInt += b.interviews;
      }

      const tr = document.createElement("tr");
      const c1 = document.createElement("td");
      c1.textContent = b.label;
      const c2 = document.createElement("td");
      c2.textContent = String(observed);
      const c3 = document.createElement("td");
      c3.textContent = String(b.interviews);
      const c4 = document.createElement("td");
      c4.textContent = String(b.silent);

      const c5 = document.createElement("td");
      if (observed < 5) {
        c5.className = "rate-nodata";
        c5.textContent = "Not enough data";
      } else {
        c5.className = "rate-strong";
        c5.textContent = Math.round((b.interviews / observed) * 100) + "%";
      }

      const c6 = document.createElement("td");
      c6.className = "col-silence" + (showSilence ? "" : " is-hidden");
      const withSilent = observed + b.silent;
      if (withSilent < 5) {
        c6.textContent = "Not enough data";
      } else {
        c6.textContent = Math.round((b.interviews / withSilent) * 100) + "%";
      }

      const c7 = document.createElement("td");
      const grp = document.createElement("div");
      grp.className = "sim-btns";
      for (const [label, field] of [["+Int", "interviews"], ["+Rej", "rejected"], ["+Sil", "silent"]]) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "sim-btn";
        btn.textContent = label;
        btn.addEventListener("click", () => {
          b[field] += 1;
          renderInsights();
        });
        grp.appendChild(btn);
      }
      c7.appendChild(grp);

      tr.append(c1, c2, c3, c4, c5, c6, c7);
      insTbody.appendChild(tr);
    });

    if (totalObserved < 20) {
      insBanner.textContent = `Provisional: ${totalObserved} of 20 observed outcomes recorded. Add outcomes below to unlock trend readout.`;
    } else {
      const highRate = highObs ? Math.round((highInt / highObs) * 100) : 0;
      const lowRate = lowObs ? Math.round((lowInt / lowObs) * 100) : 0;
      insBanner.textContent = `${totalObserved} observed outcomes recorded: 4.0+ bands reached ${highRate}% interviews vs ${lowRate}% below 4.0 (correlation in your data, not proof).`;
    }
  }

  silenceToggle.addEventListener("change", renderInsights);
  resetInsBtn.addEventListener("click", () => {
    bands = DEFAULT_BANDS.map((b) => ({ ...b }));
    renderInsights();
  });

  const INSTALL = {
    unix: "curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh",
    win: "irm https://raw.githubusercontent.com/akhan157/Plainhand/main/install.ps1 | iex",
    clone: "git clone https://github.com/akhan157/plainhand.git && cd plainhand && npm run setup && npm start"
  };

  const osTabs = document.querySelectorAll(".os-tab");
  const swCmd = document.getElementById("sw-cmd");
  const swCopy = document.getElementById("sw-copy");

  osTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      osTabs.forEach((t) => {
        const active = t === tab;
        t.classList.toggle("is-active", active);
        t.setAttribute("aria-selected", String(active));
      });
      swCmd.textContent = INSTALL[tab.dataset.os];
      swCopy.textContent = "Copy";
    });
  });

  swCopy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(swCmd.textContent.trim());
    } catch {}
    swCopy.textContent = "Copied";
    setTimeout(() => {
      swCopy.textContent = "Copy";
    }, 1800);
  });

  renderRole("northbank");
  renderInsights();
})();
