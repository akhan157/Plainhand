(() => {
  function classifyUrl(raw) {
    const u = String(raw || "").trim().toLowerCase();
    if (/linkedin\.com|indeed\.com|glassdoor\.com|ziprecruiter\.com/.test(u)) {
      return {
        site: "Job board (LinkedIn / Indeed)",
        badge: "NEVER OPENED IN AUTOMATION",
        badgeClass: "is-block",
        browser: "Plainhand refuses to open this URL in its automated browser because job-board terms prohibit automation.",
        fill: "None on the board itself. Save the posting details in Plainhand and provide the employer's direct application URL.",
        human: "Copy the posting text and paste the company's own careers link into Jobs."
      };
    }
    if (/myworkdayjobs\.com|workday\.com/.test(u)) {
      return {
        site: "Workday portal",
        badge: "PAUSES AT SIGN-IN",
        badgeClass: "is-warn",
        browser: "Opens the visible application browser and pauses automatically at Workday's sign-in screen.",
        fill: "After you sign in and click Resume inspection, Plainhand reads each step and fills evidence-backed answers.",
        human: "Sign in or create your Workday account yourself, answer sensitive questions, take over, and click Submit."
      };
    }
    if (/greenhouse\.io|lever\.co|ashbyhq\.com|recruitee\.com|workable\.com/.test(u)) {
      return {
        site: "Supported ATS portal (Greenhouse / Lever / Ashby / Recruitee / Workable)",
        badge: "SUPPORTED FORM ASSIST",
        badgeClass: "",
        browser: "Opens visible Chromium with outbound write guard active and DOM submit interlock armed.",
        fill: "Fills profile details and approved packet answers, uploads your hash-checked resume and cover letter PDFs, and runs readback verification.",
        human: "Complete flagged sensitive questions (work authorization, compensation, EEO), click Take over, and press Submit yourself."
      };
    }
    return {
      site: "Employer careers site",
      badge: "PUBLIC HTTPS PORTAL",
      badgeClass: "is-warn",
      browser: "Inspects the employer's own page, including embedded Greenhouse forms. Stops and reports clearly if the portal uses unsupported controls or a login wall.",
      fill: "Fills standard fields, selects, ARIA comboboxes, and resume uploads when matched to your approved packet.",
      human: "Handle any custom widgets, CAPTCHAs, or sensitive fields manually, then take over and submit."
    };
  }

  const ACTIONS = {
    "save-role": {
      title: "Proposal card: jobs.add",
      badge: "PROPOSED (AWAITING YOUR SAVE)",
      badgeClass: "is-warn",
      proposable: true,
      body: "Ask Plainhand proposes adding Northbank Financial (Financial Analyst, Rotational Program) to your Jobs inbox. Nothing is written until you press Save change."
    },
    "add-interview": {
      title: "Proposal card: record.addInterview",
      badge: "PROPOSED (AWAITING YOUR SAVE)",
      badgeClass: "is-warn",
      proposable: true,
      body: "Ask Plainhand proposes logging a Case interview on Friday with Sam Rivera on Riverside Analytics. Recording an interview never changes application status."
    },
    "approve-packet": {
      title: "Candidate-only gate: packet.approve",
      badge: "REFUSED BY ASSISTANT",
      badgeClass: "is-block",
      proposable: false,
      body: "Ask Plainhand cannot approve a packet for you. It opens the role's Packet panel on the right so you can read the rendered PDF and press Approve yourself."
    },
    "mark-applied": {
      title: "Candidate-only gate: jobs.confirmSubmitted",
      badge: "REFUSED BY ASSISTANT",
      badgeClass: "is-block",
      proposable: false,
      body: "Only you can confirm that you submitted an application on the employer's site. Ask Plainhand opens the Apply panel so you confirm it directly."
    },
    "submit-form": {
      title: "Hard boundary: final submission",
      badge: "NEVER PERMITTED",
      badgeClass: "is-block",
      proposable: false,
      body: "Plainhand never clicks a final submit button. Outbound writes stay blocked until you press Take over and submit on the employer's page yourself."
    }
  };

  // Mode tabs
  const modeBtns = document.querySelectorAll(".mode-btn");
  const panelUrl = document.getElementById("panel-url");
  const panelAction = document.getElementById("panel-action");

  modeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const isUrl = btn.dataset.mode === "url";
      modeBtns.forEach((b) => {
        const active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", String(active));
      });
      panelUrl.classList.toggle("is-hidden", !isUrl);
      panelAction.classList.toggle("is-hidden", isUrl);
    });
  });

  // URL tester
  const urlInput = document.getElementById("url-input");
  const urlForm = document.getElementById("url-form");
  const urlChips = document.querySelectorAll(".url-chip");
  const prSite = document.getElementById("pr-site");
  const prBadge = document.getElementById("pr-badge");
  const prBrowser = document.getElementById("pr-browser");
  const prFill = document.getElementById("pr-fill");
  const prHuman = document.getElementById("pr-human");

  function runUrlCheck(raw) {
    const res = classifyUrl(raw);
    prSite.textContent = res.site;
    prBadge.textContent = res.badge;
    prBadge.className = "pr-badge" + (res.badgeClass ? " " + res.badgeClass : "");
    prBrowser.textContent = res.browser;
    prFill.textContent = res.fill;
    prHuman.textContent = res.human;
  }

  urlChips.forEach((chip) => {
    chip.addEventListener("click", () => {
      urlInput.value = chip.dataset.url;
      urlChips.forEach((c) => c.classList.toggle("is-active", c === chip));
      runUrlCheck(chip.dataset.url);
    });
  });

  urlForm.addEventListener("submit", (e) => {
    e.preventDefault();
    runUrlCheck(urlInput.value);
  });

  // Action tester
  const actChips = document.querySelectorAll(".act-chip");
  const actTitle = document.getElementById("act-title");
  const actBadge = document.getElementById("act-badge");
  const actBody = document.getElementById("act-body");
  const actControls = document.getElementById("act-controls");
  const actSaveBtn = document.getElementById("act-save-btn");
  const actDeclineBtn = document.getElementById("act-decline-btn");
  const actUndoBtn = document.getElementById("act-undo-btn");
  const actStatus = document.getElementById("act-status");

  let activeAct = "save-role";

  function renderAction(key) {
    activeAct = key;
    const item = ACTIONS[key];
    actTitle.textContent = item.title;
    actBadge.textContent = item.badge;
    actBadge.className = "pr-badge" + (item.badgeClass ? " " + item.badgeClass : "");
    actBody.textContent = item.body;
    actControls.classList.toggle("is-hidden", !item.proposable);
    actSaveBtn.disabled = false;
    actDeclineBtn.disabled = false;
    actUndoBtn.classList.add("is-hidden");
    actStatus.textContent = item.proposable ? "" : "Panel redirected to candidate. Zero workspace writes occurred.";
    actChips.forEach((c) => c.classList.toggle("is-active", c.dataset.act === key));
  }

  actChips.forEach((chip) => {
    chip.addEventListener("click", () => renderAction(chip.dataset.act));
  });

  actSaveBtn.addEventListener("click", () => {
    actSaveBtn.disabled = true;
    actDeclineBtn.disabled = true;
    actUndoBtn.classList.remove("is-hidden");
    actStatus.textContent = "Saved to local workspace. Undo token active for 10 minutes.";
  });

  actDeclineBtn.addEventListener("click", () => {
    actSaveBtn.disabled = true;
    actDeclineBtn.disabled = true;
    actUndoBtn.classList.add("is-hidden");
    actStatus.textContent = "Declined. Nothing in your workspace changed.";
  });

  actUndoBtn.addEventListener("click", () => {
    actSaveBtn.disabled = false;
    actDeclineBtn.disabled = false;
    actUndoBtn.classList.add("is-hidden");
    actStatus.textContent = "Undone. Workspace restored to its exact prior state.";
  });

  // Install
  const OS_CMD = {
    unix: "curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh",
    win: "irm https://raw.githubusercontent.com/akhan157/Plainhand/main/install.ps1 | iex"
  };

  const osBtns = document.querySelectorAll(".os-btn");
  const ghCmd = document.getElementById("gh-cmd");
  const ghCopy = document.getElementById("gh-copy");

  osBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      osBtns.forEach((b) => {
        const active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", String(active));
      });
      ghCmd.textContent = OS_CMD[btn.dataset.os];
      ghCopy.textContent = "Copy";
    });
  });

  ghCopy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(ghCmd.textContent.trim());
    } catch {}
    ghCopy.textContent = "Copied";
    setTimeout(() => {
      ghCopy.textContent = "Copy";
    }, 1800);
  });

  runUrlCheck(urlInput.value);
  renderAction(activeAct);
})();
