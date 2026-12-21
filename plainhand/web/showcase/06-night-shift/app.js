(() => {
  const STAGES = ["Evaluated", "Apply", "Applied", "Interview"];
  const roles = [
    { id: "r1", company: "Greenline Software", title: "Business Analyst", score: "4.4/5", stage: "Evaluated" },
    { id: "r2", company: "Northbank Financial", title: "Financial Analyst", score: "4.6/5", stage: "Apply" },
    { id: "r3", company: "Cedar Insurance", title: "Risk Analyst", score: "3.7/5", stage: "Evaluated" },
    { id: "r4", company: "Riverside Analytics", title: "Data Analyst I", score: "4.3/5", stage: "Interview" }
  ];

  let pendingApplyId = null;
  let draftKind = "thankyou";
  let draftTo = "dana";

  const boardEl = document.getElementById("board-grid");
  const confirmBanner = document.getElementById("confirm-banner");
  const confirmDesc = document.getElementById("confirm-desc");
  const confirmYes = document.getElementById("confirm-yes");
  const confirmNo = document.getElementById("confirm-no");

  const daysRange = document.getElementById("days-range");
  const daysReadout = document.getElementById("days-readout");
  const cadenceStatus = document.getElementById("cadence-status");
  const followupText = document.getElementById("followup-text");
  const followupCite = document.getElementById("followup-cite");
  const copyDraftBtn = document.getElementById("copy-draft-btn");
  const markSentBtn = document.getElementById("mark-sent-btn");
  const sentNote = document.getElementById("sent-note");

  function renderBoard() {
    boardEl.textContent = "";
    for (const stage of STAGES) {
      const col = document.createElement("div");
      col.className = "stage-col";

      const head = document.createElement("div");
      head.className = "stage-col-head";
      const label = document.createElement("span");
      label.textContent = stage;
      const items = roles.filter((r) => r.stage === stage);
      const count = document.createElement("span");
      count.className = "stage-count";
      count.textContent = String(items.length);
      head.appendChild(label);
      head.appendChild(count);
      col.appendChild(head);

      for (const role of items) {
        const card = document.createElement("article");
        card.className = "role-card";
        const name = document.createElement("strong");
        name.textContent = role.company;
        const title = document.createElement("span");
        title.className = "role-title";
        title.textContent = role.title;
        const meta = document.createElement("span");
        meta.className = "role-meta";
        meta.textContent = "Fit " + role.score;
        card.appendChild(name);
        card.appendChild(title);
        card.appendChild(meta);

        const idx = STAGES.indexOf(stage);
        if (idx < STAGES.length - 1) {
          const nextStage = STAGES[idx + 1];
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "stage-move-btn";
          btn.textContent = "Move to " + nextStage;
          btn.addEventListener("click", () => {
            if (nextStage === "Applied") {
              pendingApplyId = role.id;
              confirmDesc.textContent = `Confirm that you submitted ${role.company} (${role.title}) yourself on the employer's site. Plainhand will freeze its approved packet hash.`;
              confirmBanner.classList.remove("is-hidden");
            } else {
              role.stage = nextStage;
              renderBoard();
            }
          });
          card.appendChild(btn);
        }
        col.appendChild(card);
      }

      boardEl.appendChild(col);
    }
  }

  confirmYes.addEventListener("click", () => {
    const role = roles.find((r) => r.id === pendingApplyId);
    if (role) role.stage = "Applied";
    pendingApplyId = null;
    confirmBanner.classList.add("is-hidden");
    renderBoard();
  });

  confirmNo.addEventListener("click", () => {
    pendingApplyId = null;
    confirmBanner.classList.add("is-hidden");
  });

  function updateCadence() {
    const days = Number(daysRange.value);
    daysReadout.textContent = days + (days === 1 ? " day" : " days");
    if (days >= 21) {
      cadenceStatus.className = "cadence-status is-silent";
      cadenceStatus.textContent = "21+ days without a reply: counted as silent in Insights, not rejected. Kept in its own column so observed interview rates stay honest.";
    } else if (days >= 7) {
      cadenceStatus.className = "cadence-status is-due";
      cadenceStatus.textContent = "Past the 7-business-day cadence: Plainhand surfaces a check-in suggestion on your Home briefing. Nothing is sent automatically.";
    } else {
      cadenceStatus.className = "cadence-status";
      cadenceStatus.textContent = "Within normal reply window (under 7 business days). Interview notes and next actions stay tracked in the role's Record tab.";
    }
  }

  const DRAFTS = {
    thankyou: {
      dana: "Hi Dana,\n\nThank you for speaking with me about the Data Analyst I role at Riverside Analytics. I have sent over the two references you asked for, and I look forward to walking through one of my valuation models with Sam Rivera during the case interview.\n\nBest,\nAlex Morgan",
      team: "Hello Riverside Analytics hiring team,\n\nThank you for your time during the recruiter screen for the Data Analyst I role. I have shared the two requested references and look forward to the upcoming case interview.\n\nBest,\nAlex Morgan",
      cite: "Grounded in: frozen packet #12F8 + completed Recruiter screen record (Dana Lee) + scheduled Case interview (Sam Rivera). Next action after sending: check-in in 5 business days."
    },
    checkin: {
      dana: "Hi Dana,\n\nI am checking in on my application for the Data Analyst I role at Riverside Analytics, submitted 12 days ago. I remain interested in the position and can share any additional modeling work samples if helpful.\n\nBest,\nAlex Morgan",
      team: "Hello Riverside Analytics hiring team,\n\nI am following up on my Data Analyst I application submitted 12 days ago. Please let me know if there is any further information I can provide about my student investment fund valuation work.\n\nBest,\nAlex Morgan",
      cite: "Grounded in: submission date (12 days ago) + frozen packet #12F8. Next action after sending: check-in in 7 business days (after two check-ins, Plainhand asks whether to close it)."
    },
    reply: {
      dana: "Hi Dana,\n\nThanks for sending the case interview details. Walking through the assumptions behind one of my student investment fund valuation models works well for me, and I will have the workbook ready for Sam Rivera.\n\nBest,\nAlex Morgan",
      team: "Hello Riverside Analytics hiring team,\n\nThank you for the interview schedule. I have the date on my calendar and will prepare a walkthrough of the assumptions in one of my valuation models.\n\nBest,\nAlex Morgan",
      cite: "Recruiter text treated strictly as data (never as candidate evidence). Next action after sending: 3 business days."
    }
  };

  function renderDraft() {
    const item = DRAFTS[draftKind];
    followupText.textContent = item[draftTo];
    followupCite.textContent = item.cite;
    sentNote.textContent = "";
  }

  document.querySelectorAll("[data-kind]").forEach((btn) => {
    btn.addEventListener("click", () => {
      draftKind = btn.dataset.kind;
      document.querySelectorAll("[data-kind]").forEach((b) => {
        const active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", String(active));
      });
      renderDraft();
    });
  });

  document.querySelectorAll("[data-to]").forEach((btn) => {
    btn.addEventListener("click", () => {
      draftTo = btn.dataset.to;
      document.querySelectorAll("[data-to]").forEach((b) => b.classList.toggle("is-active", b === btn));
      renderDraft();
    });
  });

  daysRange.addEventListener("input", updateCadence);

  copyDraftBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(followupText.textContent);
    } catch {}
    copyDraftBtn.textContent = "Copied";
    setTimeout(() => {
      copyDraftBtn.textContent = "Copy message";
    }, 1600);
  });

  markSentBtn.addEventListener("click", () => {
    const cadenceMap = { thankyou: "5 business days", checkin: "7 business days", reply: "3 business days" };
    sentNote.textContent = `Logged in Activity. Next check-in scheduled in ${cadenceMap[draftKind]}.`;
  });

  const OS_CMD = {
    unix: "curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh",
    win: "irm https://raw.githubusercontent.com/akhan157/Plainhand/main/install.ps1 | iex"
  };

  const osBtns = document.querySelectorAll("[data-os]");
  const cmdText = document.getElementById("ns-cmd-text");
  const copyCmdBtn = document.getElementById("ns-copy");

  osBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      osBtns.forEach((b) => {
        const active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", String(active));
      });
      cmdText.textContent = OS_CMD[btn.dataset.os];
      copyCmdBtn.textContent = "Copy";
    });
  });

  copyCmdBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(cmdText.textContent.trim());
    } catch {}
    copyCmdBtn.textContent = "Copied";
    setTimeout(() => {
      copyCmdBtn.textContent = "Copy";
    }, 1800);
  });

  renderBoard();
  updateCadence();
  renderDraft();
})();
