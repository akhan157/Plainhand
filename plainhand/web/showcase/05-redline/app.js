(() => {
  const INITIAL_CLAIMS = [
    {
      id: "resume:0",
      rating: "undersold",
      text: "Student Investment Fund: Built the valuation models behind 3 of the fund's 12 holdings.",
      source: "Conversation log: \"In the student investment fund I led the industrials coverage team of four and built three of the valuation models we invested on.\"",
      reason: "Drops leadership of the 4-person industrials coverage team.",
      suggestion: "Student Investment Fund: Led industrials coverage (team of 4) and built the valuation models behind 3 of the fund's 12 holdings.",
      category: "results",
      removed: false,
      decision: null
    },
    {
      id: "cover:1",
      rating: "stretched",
      text: "In our student investment fund I built the valuation models behind 3 of the fund's 12 holdings and presented each one to the investment committee myself.",
      source: "cv.md: \"Built valuation models for 3 of 12 holdings; team presented investment pitches to committee.\"",
      reason: "Ownership climb: source says the team presented, not that you presented each one alone.",
      suggestion: "In our student investment fund I built the valuation models behind 3 of the fund's 12 holdings and helped present them to the investment committee.",
      category: "ownership",
      removed: false,
      decision: null
    },
    {
      id: "answer:1",
      rating: "unsupported",
      text: "Built automated SQL pipelines for corporate finance reporting during my sophomore internship.",
      source: "No matching source quote found in cv.md, profile.yml, or conversation log.",
      reason: "Unsupported claim: blocks packet approval until removed or backed by a real source.",
      suggestion: "",
      category: "unsupported",
      removed: false,
      decision: null
    },
    {
      id: "resume:1",
      rating: "balanced",
      text: "B.S. Finance, Example University, 2027.",
      source: "cv.md: \"B.S. Finance, Example University, 2027.\"",
      reason: "Exact degree, school, and graduation date.",
      suggestion: "",
      category: "exact",
      removed: false,
      decision: "balanced"
    },
    {
      id: "answer:0",
      rating: "balanced",
      text: "Writing down every assumption in my valuation models let other team members challenge them before we pitched.",
      source: "Story note: \"The most useful lesson was writing down my assumptions so someone else could challenge them.\"",
      reason: "Matches your story without inflating scope.",
      suggestion: "",
      category: "exact",
      removed: false,
      decision: "balanced"
    }
  ];

  let claims = INITIAL_CLAIMS.map((c) => ({ ...c }));
  let packetApproved = false;

  const listEl = document.getElementById("claims-list");
  const cntBalanced = document.getElementById("cnt-balanced");
  const cntUndersold = document.getElementById("cnt-undersold");
  const cntStretched = document.getElementById("cnt-stretched");
  const cntUnsupported = document.getElementById("cnt-unsupported");
  const approveBtn = document.getElementById("approve-packet-btn");
  const gateMsg = document.getElementById("gate-msg");
  const learnedList = document.getElementById("learned-list");
  const resetBtn = document.getElementById("reset-lab-btn");

  const STAMP_CLASS = {
    undersold: "stamp stamp-under",
    balanced: "stamp stamp-ok",
    stretched: "stamp stamp-stretch",
    unsupported: "stamp stamp-bad"
  };

  function render() {
    listEl.textContent = "";
    for (const c of claims) {
      const card = document.createElement("article");
      card.className = "claim-card" + (c.removed ? " is-removed" : "");

      const top = document.createElement("div");
      top.className = "claim-top";
      const badge = document.createElement("span");
      badge.className = c.removed ? "stamp stamp-ok" : STAMP_CLASS[c.rating];
      badge.textContent = c.removed ? "REMOVED" : c.rating.toUpperCase();
      const idEl = document.createElement("span");
      idEl.className = "claim-id";
      idEl.textContent = c.id;
      top.appendChild(badge);
      top.appendChild(idEl);

      const textEl = document.createElement("p");
      textEl.className = "claim-text";
      textEl.textContent = c.removed ? "[Unsupported claim removed from packet]" : c.text;

      const srcEl = document.createElement("p");
      srcEl.className = "claim-source";
      srcEl.textContent = c.source;

      const reasonEl = document.createElement("p");
      reasonEl.className = "claim-reason" + (c.rating === "balanced" || c.removed ? " is-ok" : "");
      reasonEl.textContent = c.removed ? "Removed before approval. Packet factual review clears this item." : c.reason;

      card.appendChild(top);
      card.appendChild(textEl);
      card.appendChild(srcEl);
      card.appendChild(reasonEl);

      if (!c.removed && c.rating === "undersold") {
        const actions = document.createElement("div");
        actions.className = "claim-actions";
        const b1 = document.createElement("button");
        b1.type = "button";
        b1.className = "act-btn is-primary";
        b1.textContent = "Say more (restore team of 4)";
        b1.addEventListener("click", () => {
          c.text = c.suggestion;
          c.rating = "balanced";
          c.reason = "Updated to state full verified leadership and numbers.";
          c.decision = "wants-more";
          packetApproved = false;
          render();
        });
        const b2 = document.createElement("button");
        b2.type = "button";
        b2.className = "act-btn";
        b2.textContent = "Keep modest wording";
        b2.addEventListener("click", () => {
          c.rating = "balanced";
          c.reason = "Kept modest wording per your preference.";
          c.decision = "keep-understated";
          packetApproved = false;
          render();
        });
        actions.appendChild(b1);
        actions.appendChild(b2);
        card.appendChild(actions);
      } else if (!c.removed && c.rating === "stretched") {
        const actions = document.createElement("div");
        actions.className = "claim-actions";
        const b1 = document.createElement("button");
        b1.type = "button";
        b1.className = "act-btn is-primary";
        b1.textContent = "Use closer wording (helped present)";
        b1.addEventListener("click", () => {
          c.text = c.suggestion;
          c.rating = "balanced";
          c.reason = "Aligned ownership verb with team presentation evidence.";
          c.decision = "strict-ownership";
          packetApproved = false;
          render();
        });
        const b2 = document.createElement("button");
        b2.type = "button";
        b2.className = "act-btn";
        b2.textContent = "Keep my phrasing";
        b2.addEventListener("click", () => {
          c.rating = "balanced";
          c.reason = "Marked acceptable under your personal line.";
          c.decision = "allow-stretch";
          packetApproved = false;
          render();
        });
        actions.appendChild(b1);
        actions.appendChild(b2);
        card.appendChild(actions);
      } else if (!c.removed && c.rating === "unsupported") {
        const actions = document.createElement("div");
        actions.className = "claim-actions";
        const b1 = document.createElement("button");
        b1.type = "button";
        b1.className = "act-btn is-danger";
        b1.textContent = "Remove unsupported claim";
        b1.addEventListener("click", () => {
          c.removed = true;
          c.decision = "removed-unsupported";
          packetApproved = false;
          render();
        });
        actions.appendChild(b1);
        card.appendChild(actions);
      }

      listEl.appendChild(card);
    }

    const active = claims.filter((c) => !c.removed);
    const counts = {
      balanced: active.filter((c) => c.rating === "balanced").length,
      undersold: active.filter((c) => c.rating === "undersold").length,
      stretched: active.filter((c) => c.rating === "stretched").length,
      unsupported: active.filter((c) => c.rating === "unsupported").length
    };
    cntBalanced.textContent = String(counts.balanced);
    cntUndersold.textContent = String(counts.undersold);
    cntStretched.textContent = String(counts.stretched);
    cntUnsupported.textContent = String(counts.unsupported);

    const blocked = counts.unsupported > 0;
    approveBtn.disabled = blocked;
    approveBtn.classList.toggle("is-approved", packetApproved && !blocked);
    if (blocked) {
      approveBtn.textContent = "Approval blocked (1 unsupported claim)";
      gateMsg.textContent = "Remove the unsupported SQL claim above before Plainhand unlocks packet approval.";
    } else if (packetApproved) {
      approveBtn.textContent = "Packet approved (hash locked)";
      gateMsg.textContent = "Approved for Northbank Financial. Ready for form inspection and manual submission.";
    } else {
      approveBtn.textContent = "Approve packet";
      gateMsg.textContent = counts.undersold + counts.stretched > 0
        ? "Zero unsupported claims remain. You can resolve the remaining advisory notes or approve now."
        : "Every remaining claim is balanced against your sources. Ready to approve.";
    }

    // Update learned rules
    const notes = [];
    const r0 = claims.find((c) => c.id === "resume:0");
    const c1 = claims.find((c) => c.id === "cover:1");
    if (r0.decision === "wants-more") {
      notes.push("Wants verified scope and team numbers stated fully instead of omitted.");
    } else if (r0.decision === "keep-understated") {
      notes.push("Prefers understated phrasing even when sources support broader scope.");
    } else {
      notes.push("Waiting for your choice on undersold results (resume:0).");
    }
    if (c1.decision === "strict-ownership") {
      notes.push("Holds ownership verbs (helped, built, led) tightly to source quotes.");
    } else if (c1.decision === "allow-stretch") {
      notes.push("Allows slight presentation-role framing when you verify it fits.");
    } else {
      notes.push("Waiting for your choice on ownership verbs (cover:1).");
    }
    notes.push("Unsupported facts are never negotiable and always block approval.");

    learnedList.textContent = "";
    for (const n of notes) {
      const li = document.createElement("li");
      li.textContent = n;
      learnedList.appendChild(li);
    }
  }

  approveBtn.addEventListener("click", () => {
    if (!approveBtn.disabled) {
      packetApproved = true;
      render();
    }
  });

  resetBtn.addEventListener("click", () => {
    claims = INITIAL_CLAIMS.map((c) => ({ ...c }));
    packetApproved = false;
    render();
  });

  const OS_CMD = {
    unix: "curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh",
    win: "irm https://raw.githubusercontent.com/akhan157/Plainhand/main/install.ps1 | iex"
  };

  const osChips = document.querySelectorAll(".os-chip");
  const cmdEl = document.getElementById("rl-cmd");
  const copyBtn = document.getElementById("rl-copy");

  osChips.forEach((chip) => {
    chip.addEventListener("click", () => {
      osChips.forEach((c) => {
        const active = c === chip;
        c.classList.toggle("is-active", active);
        c.setAttribute("aria-selected", String(active));
      });
      cmdEl.textContent = OS_CMD[chip.dataset.os];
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

  render();
})();
