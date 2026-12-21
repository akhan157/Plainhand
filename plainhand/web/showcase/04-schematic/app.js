(() => {
  const SCENARIOS = {
    draft: {
      guardText: "WRITE GUARD: STANDBY (NO BROWSER)",
      guardClass: "",
      zones: {
        disk: { cls: "is-active", state: "READING SOURCES", text: "Supplies cv.md, writing samples, and the saved job description." },
        ai: { cls: "is-active", state: "DRAFT + REVIEW", text: "Your connected Claude, Codex, or Antigravity account drafts, humanizes, and checks claims." },
        browser: { cls: "", state: "INACTIVE", text: "Application browser stays closed while drafting and reviewing." },
        external: { cls: "", state: "UNTOUCHED", text: "No requests sent to the employer site during packet preparation." }
      },
      summary: "Plainhand sends only the task's required candidate sources and job description to your connected AI account, then saves the rendered PDF and manifest locally.",
      allowed: [
        "Selected resume text, conversation stories, and writing samples",
        "Target job description and role metadata",
        "Humanizer and claim calibration passes"
      ],
      blocked: [
        "Contacts, interview notes, and recruiter emails",
        "Saved employer portal cookies and local storage",
        "Any excluded source or usage receipt"
      ]
    },
    autofill: {
      guardText: "WRITE GUARD: ACTIVE (SUBMIT BLOCKED)",
      guardClass: "is-locked",
      zones: {
        disk: { cls: "is-active", state: "HASH VERIFIED", text: "Checks approved PDF SHA-256 bytes and loads approved answers." },
        ai: { cls: "is-active", state: "FIELD MAPPING", text: "Maps open questions only if backed by an exact local source quote." },
        browser: { cls: "is-guarded", state: "INTERLOCK ON", text: "Fills verified fields, uploads exact PDF, blocks outbound POSTs and submit buttons." },
        external: { cls: "is-guarded", state: "GREENHOUSE FORM", text: "Receives form field values locally in DOM; final submit stays locked." }
      },
      summary: "Autofill to final review populates evidence-backed fields and attaches your verified resume PDF, then pauses and displays the pre-submit list.",
      allowed: [
        "Profile contact fields and approved packet answers",
        "Exact approved resume and cover letter PDF bytes",
        "Readback verification of entered values"
      ],
      blocked: [
        "Final submit buttons and requestSubmit() handlers",
        "Work authorization, compensation, EEO, and legal questions",
        "Outbound application submission requests"
      ]
    },
    workday: {
      guardText: "WRITE GUARD: PAUSED FOR SIGN-IN",
      guardClass: "is-locked",
      zones: {
        disk: { cls: "is-active", state: "WAITING", text: "Approved packet stays ready on disk while you authenticate." },
        ai: { cls: "", state: "PAUSED", text: "No model calls run while you type your Workday password." },
        browser: { cls: "is-guarded", state: "LOGIN WALL", text: "Opens Workday and pauses so you sign in or create an account yourself." },
        external: { cls: "is-active", state: "WORKDAY AUTH", text: "You complete login and email verification codes directly." }
      },
      summary: "Workday requires candidate accounts. Plainhand stops at the sign-in screen, lets you sign in inside the visible browser, and then inspects each step when you resume.",
      allowed: [
        "Manual candidate login inside the visible Chromium window",
        "Step-by-step form reading once you press Resume inspection",
        "Owner-only local session cookie persistence"
      ],
      blocked: [
        "Password capture or sending credentials to any AI provider",
        "Automatic bypass of CAPTCHAs or email codes",
        "Submitting the final application step"
      ]
    },
    linkedin: {
      guardText: "POLICY BLOCK: JOB BOARD NOT OPENED",
      guardClass: "is-blocked",
      zones: {
        disk: { cls: "is-active", state: "POSTING SAVED", text: "Stores the job details and description you pasted manually." },
        ai: { cls: "is-active", state: "EVALUATION ONLY", text: "Scores fit from the pasted posting text without opening LinkedIn." },
        browser: { cls: "is-blocked", state: "REFUSED BY RULE", text: "Plainhand never opens LinkedIn, Indeed, or similar job boards in automation." },
        external: { cls: "is-blocked", state: "TERMS RESPECTED", text: "Apply using the employer's own application link instead." }
      },
      summary: "Job boards such as LinkedIn and Indeed prohibit automated browsers in their terms. Plainhand refuses to open them; save the posting and give it the employer's link.",
      allowed: [
        "Pasting posting text and the employer's direct apply URL",
        "Evaluating fit and generating your tailored packet locally",
        "Opening the employer's own careers page when supported"
      ],
      blocked: [
        "Opening LinkedIn, Indeed, or other job boards in Playwright",
        "Scraping logged-in job board feeds",
        "One-click board apply automation"
      ]
    },
    takeover: {
      guardText: "WRITE GUARD: RELEASED TO CANDIDATE",
      guardClass: "is-human",
      zones: {
        disk: { cls: "is-active", state: "AWAITING CONFIRM", text: "Status stays Apply until you explicitly confirm submission in Plainhand." },
        ai: { cls: "", state: "DISCONNECTED", text: "AI connector has no access to your final browser session." },
        browser: { cls: "is-human", state: "HUMAN CONTROL", text: "Plainhand stops driving the page and lifts the write guard so you can submit." },
        external: { cls: "is-human", state: "CANDIDATE SUBMIT", text: "You answer remaining flagged questions and click Submit yourself." }
      },
      summary: "When you click Take over, Plainhand releases control and lifts the write guard. Only after you confirm submission does Plainhand freeze the packet and mark Applied.",
      allowed: [
        "Manual answers to sensitive and flagged fields",
        "Candidate clicking the employer's final Submit button",
        "Explicit candidate confirmation to record Applied"
      ],
      blocked: [
        "Inferring submission automatically from page redirects",
        "Marking Applied from the assistant or MCP without you",
        "Modifying the frozen packet after submission is recorded"
      ]
    },
    remote: {
      guardText: "REMOTE VIEW: READ-ONLY SNAPSHOT",
      guardClass: "",
      zones: {
        disk: { cls: "is-active", state: "STATIC BUILD", text: "Builds a static bundle from tracker, reports, and generated PDFs." },
        ai: { cls: "", state: "NOT EXPOSED", text: "No provider keys, connectors, or assistant endpoints are published." },
        browser: { cls: "", state: "LOCAL ONLY", text: "Application browser and portal cookies never leave your machine." },
        external: { cls: "is-active", state: "YOUR VERCEL", text: "Deploys behind a generated password and signed cookie; verified automatically." }
      },
      summary: "Optional Vercel remote view stays off by default. If you turn it on, Plainhand deploys a password-protected read-only dashboard to your own Vercel account.",
      allowed: [
        "Applications table, reports, timeline, and generated PDFs",
        "Password-gated read-only viewing from your phone",
        "Automatic redirect and wrong-password verification after deploy"
      ],
      blocked: [
        "Conversation history, provider credentials, and browser cookies",
        "Workspace control tokens or remote form filling",
        "Publishing without your explicit opt-in"
      ]
    }
  };

  const INSTALL = {
    unix: "curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh",
    win: "irm https://raw.githubusercontent.com/akhan157/Plainhand/main/install.ps1 | iex",
    clone: "git clone https://github.com/akhan157/plainhand.git && cd plainhand && npm run setup && npm start"
  };

  const scenBtns = document.querySelectorAll(".scen-btn");
  const guardStatus = document.getElementById("guard-status");
  const summaryEl = document.getElementById("scen-summary");
  const allowedEl = document.getElementById("scen-allowed");
  const blockedEl = document.getElementById("scen-blocked");

  function fillList(ul, items) {
    ul.textContent = "";
    for (const item of items) {
      const li = document.createElement("li");
      li.textContent = item;
      ul.appendChild(li);
    }
  }

  function renderScenario(key) {
    const s = SCENARIOS[key];
    if (!s) return;
    guardStatus.textContent = s.guardText;
    guardStatus.className = "guard-pill" + (s.guardClass ? " " + s.guardClass : "");
    for (const zoneKey of ["disk", "ai", "browser", "external"]) {
      const z = s.zones[zoneKey];
      const node = document.getElementById("zone-" + zoneKey);
      const text = document.getElementById("zone-" + zoneKey + "-text");
      const state = document.getElementById("zone-" + zoneKey + "-state");
      node.className = "zone-node" + (z.cls ? " " + z.cls : "");
      text.textContent = z.text;
      state.textContent = z.state;
    }
    summaryEl.textContent = s.summary;
    fillList(allowedEl, s.allowed);
    fillList(blockedEl, s.blocked);
    scenBtns.forEach((b) => {
      const active = b.dataset.scen === key;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-selected", String(active));
    });
  }

  scenBtns.forEach((btn) => {
    btn.addEventListener("click", () => renderScenario(btn.dataset.scen));
  });

  const osTabs = document.querySelectorAll(".os-tab");
  const cmdEl = document.getElementById("bp-cmd");
  const copyBtn = document.getElementById("bp-copy");

  osTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      osTabs.forEach((t) => {
        const active = t === tab;
        t.classList.toggle("is-active", active);
        t.setAttribute("aria-selected", String(active));
      });
      cmdEl.textContent = INSTALL[tab.dataset.os];
      copyBtn.textContent = "COPY";
    });
  });

  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(cmdEl.textContent.trim());
    } catch {}
    copyBtn.textContent = "COPIED";
    setTimeout(() => {
      copyBtn.textContent = "COPY";
    }, 1800);
  });

  renderScenario("draft");
})();
