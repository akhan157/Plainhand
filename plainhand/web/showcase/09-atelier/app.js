(() => {
  const VOICES = {
    direct: {
      sample: "\"I prefer showing the work I built. On the fund I wrote down every model assumption so teammates could test my numbers before pitch night.\"",
      len: "15 words avg",
      contr: "Rare",
      drift: "0% drift (kept)",
      opener: "I am applying for the Financial Analyst rotational program at Northbank Financial.",
      closer: "I want to bring that habit of clear, testable modeling to your analyst rotations."
    },
    formal: {
      sample: "\"I am writing to apply for the position. In my prior coursework and fund coverage, I prioritized thorough documentation and transparent financial assumptions.\"",
      len: "21 words avg",
      contr: "Avoided (formal kept)",
      drift: "0% drift (register kept)",
      opener: "I am writing to apply for the Financial Analyst rotational program at Northbank Financial.",
      closer: "I would welcome the opportunity to contribute disciplined analysis to your rotational teams."
    },
    plain: {
      sample: "\"I'm proudest of the models our fund actually used. Writing out every assumption upfront made it way easier for the rest of the team to poke holes in them.\"",
      len: "14 words avg",
      contr: "Natural (I'm, it's)",
      drift: "0% drift (kept)",
      opener: "I'm applying for Northbank Financial's Financial Analyst rotational program.",
      closer: "I'd love to bring that same habit of checking assumptions to your rotations."
    }
  };

  let voice = "direct";
  let approved = false;

  const sampleQuote = document.getElementById("sample-quote");
  const uSummary = document.getElementById("u-summary");
  const mLen = document.getElementById("m-len");
  const mContr = document.getElementById("m-contr");
  const mDrift = document.getElementById("m-drift");
  const uLetter = document.getElementById("u-letter");
  const approvalPill = document.getElementById("approval-pill");
  const approveBtn = document.getElementById("approve-u-btn");
  const uHash = document.getElementById("u-hash");
  const customStory = document.getElementById("custom-story");
  const storyInputs = document.querySelectorAll("[data-story]");

  function simpleHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, "0").slice(0, 6);
  }

  function render() {
    const v = VOICES[voice];
    const activeStories = new Set(
      [...storyInputs].filter((i) => i.checked).map((i) => i.dataset.story)
    );
    const custom = customStory.value.trim();

    sampleQuote.textContent = v.sample;
    mLen.textContent = v.len;
    mContr.textContent = v.contr;
    mDrift.textContent = v.drift;

    const summaryParts = ["Finance graduate (Class of 2027)."];
    if (activeStories.has("models")) {
      summaryParts.push("Core evidence: valuation models built for 3 of 12 student investment fund holdings.");
    }
    if (activeStories.has("team")) {
      summaryParts.push("Led the 4-person industrials coverage group.");
    }
    if (activeStories.has("assumptions")) {
      summaryParts.push("Known for documenting assumptions so peers can challenge them.");
    }
    if (custom) {
      summaryParts.push("Additional note: " + custom + ".");
    }
    if (activeStories.size === 0 && !custom) {
      summaryParts.push("Select at least one story on the left to ground your profile in evidence.");
    }
    uSummary.textContent = summaryParts.join(" ");

    const bodyBits = [v.opener];
    if (activeStories.has("team") && activeStories.has("models")) {
      bodyBits.push("In our student investment fund, I led the industrials coverage team of four and built the valuation models behind 3 of the fund's 12 holdings.");
    } else if (activeStories.has("models")) {
      bodyBits.push("In our student investment fund, I built the valuation models behind 3 of the fund's 12 holdings.");
    } else if (activeStories.has("team")) {
      bodyBits.push("In our student investment fund, I led our four-person industrials coverage team.");
    }
    if (activeStories.has("assumptions")) {
      bodyBits.push("I wrote down every assumption so teammates could test the model before committee review.");
    }
    if (custom) {
      bodyBits.push(custom.endsWith(".") ? custom : custom + ".");
    }
    bodyBits.push(v.closer);
    uLetter.textContent = bodyBits.join(" ");

    const fingerprint = simpleHash(voice + "|" + [...activeStories].join(",") + "|" + custom);
    uHash.textContent = "context: " + fingerprint;

    approvalPill.textContent = approved ? "Approved" : "Needs review";
    approvalPill.className = "status-pill" + (approved ? " is-approved" : "");
    approveBtn.textContent = approved ? "Approved for drafting" : "Approve understanding";
  }

  document.querySelectorAll("[data-voice]").forEach((btn) => {
    btn.addEventListener("click", () => {
      voice = btn.dataset.voice;
      approved = false;
      document.querySelectorAll("[data-voice]").forEach((b) => {
        const active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", String(active));
      });
      render();
    });
  });

  storyInputs.forEach((inp) => {
    inp.addEventListener("change", () => {
      approved = false;
      render();
    });
  });

  customStory.addEventListener("input", () => {
    approved = false;
    render();
  });

  approveBtn.addEventListener("click", () => {
    approved = !approved;
    render();
  });

  const OS_CMD = {
    unix: "curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh",
    win: "irm https://raw.githubusercontent.com/akhan157/Plainhand/main/install.ps1 | iex"
  };

  const osBtns = document.querySelectorAll("[data-os]");
  const cmdEl = document.getElementById("at-cmd");
  const copyBtn = document.getElementById("at-copy");

  osBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      osBtns.forEach((b) => {
        const active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", String(active));
      });
      cmdEl.textContent = OS_CMD[btn.dataset.os];
      copyBtn.textContent = "Copy";
    });
  });

  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(cmdEl.textContent.trim());
    } catch {}
    copyBtn.textContent = "Copied";
    setTimeout(() => {
      copyBtn.textContent = "Copy";
    }, 1800);
  });

  render();
})();
