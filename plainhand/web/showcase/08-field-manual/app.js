(() => {
  const PORTALS = {
    greenhouse: {
      url: "https://boards.greenhouse.io/northbank/jobs/4821",
      needsLogin: false,
      resumeFile: "alex-morgan-northbank-sha256-8f2c.pdf (verified)"
    },
    lever: {
      url: "https://jobs.lever.co/greenline/7730-business-analyst",
      needsLogin: false,
      resumeFile: "alex-morgan-greenline-sha256-4a91.pdf (verified)"
    },
    workday: {
      url: "https://cedar.wd5.myworkdayjobs.com/en-US/Careers/job/Risk-Analyst",
      needsLogin: true,
      resumeFile: "alex-morgan-cedar-sha256-1b7e.pdf (verified)"
    }
  };

  let portal = "greenhouse";
  let signedIn = true;
  let autofilled = false;
  let takenOver = false;
  let submitted = false;
  let confirmedApplied = false;

  const mockUrl = document.getElementById("mock-url");
  const browserGuard = document.getElementById("browser-guard");
  const workdayWall = document.getElementById("workday-wall");
  const workdayResumeBtn = document.getElementById("workday-resume-btn");
  const fName = document.getElementById("f-name");
  const fEmail = document.getElementById("f-email");
  const fResume = document.getElementById("f-resume");
  const fProject = document.getElementById("f-project");
  const fAuth = document.getElementById("f-auth");
  const fComp = document.getElementById("f-comp");
  const mockForm = document.getElementById("mock-form");
  const mockSubmit = document.getElementById("mock-submit");

  const runAutofillBtn = document.getElementById("run-autofill-btn");
  const takeoverBtn = document.getElementById("takeover-btn");
  const resetDrillBtn = document.getElementById("reset-drill-btn");
  const sumFilled = document.getElementById("sum-filled");
  const sumFlagged = document.getElementById("sum-flagged");
  const sumMismatch = document.getElementById("sum-mismatch");
  const presubmitList = document.getElementById("presubmit-list");
  const confirmAppliedEl = document.getElementById("confirm-applied");
  const confirmAppliedBtn = document.getElementById("confirm-applied-btn");
  const drillLog = document.getElementById("drill-log");

  function render() {
    const cfg = PORTALS[portal];
    mockUrl.textContent = cfg.url;
    workdayWall.classList.toggle("is-hidden", !cfg.needsLogin || signedIn);

    if (takenOver) {
      browserGuard.textContent = "CANDIDATE IN CONTROL";
      browserGuard.className = "guard-stamp is-open";
    } else {
      browserGuard.textContent = "WRITE GUARD ON";
      browserGuard.className = "guard-stamp is-locked";
    }

    const items = [
      {
        label: "Full name",
        filled: autofilled,
        source: "your profile",
        flag: "Waiting for Autofill to final review."
      },
      {
        label: "Email",
        filled: autofilled,
        source: "your profile",
        flag: "Waiting for Autofill to final review."
      },
      {
        label: "Resume PDF",
        filled: autofilled,
        source: "your approved resume (SHA-256 matched)",
        flag: "Approved PDF ready to attach."
      },
      {
        label: "Project you are proud of",
        filled: autofilled,
        source: "your application materials",
        flag: "Evidence-backed answer ready to fill."
      },
      {
        label: "Work authorization (required)",
        filled: Boolean(fAuth.value),
        source: "you, on the page",
        flag: "Answer this yourself; Plainhand never does."
      },
      {
        label: "Desired compensation",
        filled: Boolean(fComp.value.trim()),
        source: "you, on the page",
        flag: "Answer this yourself; Plainhand never does."
      }
    ];

    const filledCount = items.filter((i) => i.filled).length;
    const flaggedCount = items.length - filledCount;
    sumFilled.textContent = String(filledCount);
    sumFlagged.textContent = String(flaggedCount);
    sumMismatch.textContent = "0";

    presubmitList.textContent = "";
    for (const item of items) {
      const li = document.createElement("li");
      li.className = "ps-item " + (item.filled ? "is-filled" : "is-flagged");
      const head = document.createElement("div");
      head.className = "ps-head";
      const lbl = document.createElement("span");
      lbl.textContent = item.label;
      const st = document.createElement("span");
      st.textContent = item.filled ? "FILLED" : "FLAGGED";
      head.append(lbl, st);
      const note = document.createElement("div");
      note.className = "ps-note";
      note.textContent = item.filled ? "Source: " + item.source : item.flag;
      li.append(head, note);
      presubmitList.appendChild(li);
    }

    runAutofillBtn.disabled = !signedIn || autofilled;
    takeoverBtn.disabled = !autofilled || takenOver;

    const canSubmit = takenOver && Boolean(fAuth.value) && !submitted;
    mockSubmit.disabled = !canSubmit;
    if (submitted) {
      mockSubmit.textContent = "Submitted on employer site";
    } else if (!takenOver) {
      mockSubmit.textContent = "Submit application (locked by guard)";
    } else if (!fAuth.value) {
      mockSubmit.textContent = "Choose work authorization to submit";
    } else {
      mockSubmit.textContent = "Submit application (manual click)";
    }

    confirmAppliedEl.classList.toggle("is-hidden", !submitted || confirmedApplied);
  }

  function resetDrill(nextPortal) {
    if (nextPortal) portal = nextPortal;
    signedIn = !PORTALS[portal].needsLogin;
    autofilled = false;
    takenOver = false;
    submitted = false;
    confirmedApplied = false;
    fName.value = "";
    fEmail.value = "";
    fResume.value = "No file attached";
    fProject.value = "";
    fAuth.value = "";
    fComp.value = "";
    drillLog.textContent = signedIn
      ? "Step 1: Press Autofill to final review to inspect and fill verified fields."
      : "Workday sign-in wall detected. Sign in inside the visible browser, then press Resume inspection.";
    render();
  }

  document.querySelectorAll("[data-portal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-portal]").forEach((b) => {
        const active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", String(active));
      });
      resetDrill(btn.dataset.portal);
    });
  });

  workdayResumeBtn.addEventListener("click", () => {
    signedIn = true;
    drillLog.textContent = "Workday sign-in complete. Press Autofill to final review to inspect this step.";
    render();
  });

  runAutofillBtn.addEventListener("click", () => {
    autofilled = true;
    fName.value = "Alex Morgan";
    fEmail.value = "alex@example.invalid";
    fResume.value = PORTALS[portal].resumeFile;
    fProject.value = "I built the valuation models behind 3 of our student investment fund's 12 holdings and wrote down every assumption so others could challenge them.";
    drillLog.textContent = "Filled 4 verified fields. 2 sensitive questions remain flagged. Answer them and click Take over visible browser.";
    render();
  });

  takeoverBtn.addEventListener("click", () => {
    takenOver = true;
    drillLog.textContent = "Write guard released to you. Select Work authorization, review the form, and click Submit application yourself.";
    render();
  });

  fAuth.addEventListener("change", render);
  fComp.addEventListener("input", render);

  mockForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!takenOver || !fAuth.value) return;
    submitted = true;
    drillLog.textContent = "Application submitted on employer site. Now confirm in Plainhand to record Applied.";
    render();
  });

  confirmAppliedBtn.addEventListener("click", () => {
    confirmedApplied = true;
    drillLog.textContent = "Recorded as Applied. Packet hash frozen for future follow-ups.";
    render();
  });

  resetDrillBtn.addEventListener("click", () => resetDrill());

  const OS_CMD = {
    unix: "curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh",
    win: "irm https://raw.githubusercontent.com/akhan157/Plainhand/main/install.ps1 | iex"
  };

  const osTabs = document.querySelectorAll("[data-os]");
  const fmCmd = document.getElementById("fm-cmd-pre");
  const fmCopy = document.getElementById("fm-copy");

  osTabs.forEach((btn) => {
    btn.addEventListener("click", () => {
      osTabs.forEach((b) => {
        const active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", String(active));
      });
      fmCmd.textContent = OS_CMD[btn.dataset.os];
      fmCopy.textContent = "Copy";
    });
  });

  fmCopy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(fmCmd.textContent.trim());
    } catch {}
    fmCopy.textContent = "Copied";
    setTimeout(() => {
      fmCopy.textContent = "Copy";
    }, 1800);
  });

  resetDrill("greenhouse");
})();
