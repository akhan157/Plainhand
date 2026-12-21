(() => {
  const COMMANDS = {
    help: {
      tone: "normal",
      out: [
        "Available commands in this preview:",
        "  plainhand --check             Check Node, Chromium, and workspace path",
        "  plainhand evaluate northbank  Show sample fit score and evidence quotes",
        "  plainhand calibrate           Show claim calibration for Northbank packet",
        "  plainhand presubmit           Run pre-submit form audit (no click/submit)",
        "  plainhand providers           List supported AI account connectors",
        "  clear                         Clear terminal output"
      ].join("\n")
    },
    "plainhand --check": {
      tone: "normal",
      out: [
        "node:       v22.x (ok, requires 22+)",
        "chromium:   installed via Playwright (visible browser ready)",
        "workspace:  ~/.plainhand/workspace (separate from code checkout)",
        "server:     http://127.0.0.1:3210 (loopback only)",
        "remote:     disabled (optional Vercel read-only snapshot off)"
      ].join("\n")
    },
    "plainhand evaluate northbank": {
      tone: "normal",
      out: [
        "Role:       Northbank Financial / Financial Analyst, Rotational Program",
        "Fit score:  4.6 / 5.0 (Recommendation: Apply)",
        "Liveness:   active (sample workspace fixture)",
        "Evidence:   [cv] \"Built the valuation models behind 3 of the student investment fund's 12 holdings.\"",
        "Gap noted:  Corporate finance experience is not yet documented."
      ].join("\n")
    },
    "plainhand calibrate": {
      tone: "warn",
      out: [
        "Claim calibration (4 claims inspected):",
        "  [undersold] resume:0  Left out leading the industrials coverage team of 4.",
        "  [balanced]  resume:1  B.S. Finance, Example University, 2027.",
        "  [balanced]  answer:0  Matches your student fund story verbatim.",
        "  [stretched] cover:1   Changed team presentation to \"presented each one myself\".",
        "Action: review flagged claims before approving packet."
      ].join("\n")
    },
    "plainhand presubmit": {
      tone: "warn",
      out: [
        "Pre-submit inspection (Greenhouse sample form):",
        "  filled (6):   Full name, Email, Location, Approved Resume PDF (SHA-256 verified), Cover letter, Project answer",
        "  flagged (3):  Work authorization (sensitive), Desired salary (sensitive), EEO disclosure (sensitive)",
        "  mismatched:   0",
        "  write guard:  ACTIVE (submit controls blocked until you click Take over)"
      ].join("\n")
    },
    "plainhand providers": {
      tone: "normal",
      out: [
        "Connected AI accounts use your own subscription:",
        "  chatgpt      codex exec (ephemeral read-only workspace)",
        "  claude       claude -p (tools disabled, empty MCP config)",
        "  antigravity  official desktop app (plan mode, sandbox enabled)"
      ].join("\n")
    }
  };

  const FILES = {
    profile: {
      path: "config/profile.yml",
      badge: "Task context only",
      badgeClass: "is-task",
      content: [
        "name: Alex Morgan",
        "email: alex@example.invalid",
        "location: Boston, MA",
        "graduation: Finance, Class of 2027",
        "target_roles:",
        "  - Financial analyst",
        "  - Data analyst",
        "  - Business analyst"
      ].join("\n"),
      policy: "User-layer file excluded from Git and auto-updates. Only the fields needed for a task are sent to your connected AI account."
    },
    cv: {
      path: "cv.md",
      badge: "Task context only",
      badgeClass: "is-task",
      content: [
        "# Alex Morgan",
        "B.S. Finance, Example University, 2027.",
        "",
        "## Experience",
        "- Student Investment Fund: Led industrials coverage (team of 4).",
        "- Built the valuation models behind 3 of the fund's 12 holdings."
      ].join("\n"),
      policy: "Canonical resume source. Every tailored bullet and cover letter claim must quote from cv.md or your approved conversation stories."
    },
    tracker: {
      path: "data/applications.md",
      badge: "Local only",
      badgeClass: "",
      content: [
        "| # | Date | Company | Role | Score | Status |",
        "| - | ---- | ------- | ---- | ----- | ------ |",
        "| 1 | 2026-11-19 | Northbank Financial | Financial Analyst | 4.6/5 | Apply |",
        "| 2 | 2026-11-09 | Riverside Analytics | Data Analyst I | 4.3/5 | Interview |",
        "| 3 | 2026-11-18 | Greenline Software | Business Analyst | 4.4/5 | Evaluated |"
      ].join("\n"),
      policy: "Canonical tracker using states from templates/states.yml. Duplicate company-plus-role rows are prevented automatically."
    },
    report: {
      path: "reports/01-northbank.md",
      badge: "Local only",
      badgeClass: "",
      content: [
        "Score: 4.6/5",
        "URL: https://example.invalid/northbank",
        "Legitimacy: verified (sample)",
        "Blocks A-F: Fit summary, evidence quotes, gaps, questions",
        "Block G: Posting legitimacy and liveness verification"
      ].join("\n"),
      policy: "Saved locally as Markdown. Published to a password-gated Vercel view only if you explicitly enable Remote view."
    },
    usage: {
      path: "data/plainhand/usage/receipt.json",
      badge: "Never sent to AI",
      badgeClass: "is-secret",
      content: [
        "{",
        "  \"provider\": \"claude\",",
        "  \"purpose\": \"evaluate\",",
        "  \"status\": \"complete\",",
        "  \"durationMs\": 3142,",
        "  \"inputTokens\": 2955,",
        "  \"outputTokens\": 9",
        "}"
      ].join("\n"),
      policy: "Owner-only atomic receipt. Prompts, answers, raw CLI output, and credentials are never stored here or sent back to any model."
    },
    cookies: {
      path: "data/plainhand/browser/greenhouse.json",
      badge: "Never sent to AI",
      badgeClass: "is-secret",
      content: [
        "// Owner-only ATS portal session storage",
        "// Restored locally when you reopen an application page",
        "// Excluded from Git, workspace exports, and AI provider context"
      ].join("\n"),
      policy: "Employer portal cookies stay on your disk with owner-only file permissions. They never leave your computer."
    }
  };

  const INSTALL = {
    unix: {
      cmd: "curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh",
      note: "Re-run the same command later to upgrade; ~/.plainhand/workspace is preserved."
    },
    win: {
      cmd: "irm https://raw.githubusercontent.com/akhan157/Plainhand/main/install.ps1 | iex",
      note: "Installs to %USERPROFILE%\\.plainhand and adds plainhand to your user PATH."
    },
    clone: {
      cmd: "git clone https://github.com/akhan157/plainhand.git && cd plainhand && npm run setup && npm start",
      note: "Open http://127.0.0.1:3210. Workspace files stay inside the checkout directory."
    }
  };

  const termOutput = document.getElementById("terminal-output");
  const termForm = document.getElementById("terminal-form");
  const termInput = document.getElementById("terminal-input");
  const cmdChips = document.querySelectorAll(".cmd-chip");

  function appendEntry(cmd, out, tone) {
    const wrap = document.createElement("div");
    wrap.className = "term-entry";
    const cmdLine = document.createElement("div");
    cmdLine.className = "term-cmd";
    cmdLine.textContent = "$ " + cmd;
    const body = document.createElement("div");
    body.className = "term-body" + (tone === "warn" ? " term-warn" : tone === "err" ? " term-err" : "");
    body.textContent = out;
    wrap.appendChild(cmdLine);
    wrap.appendChild(body);
    termOutput.appendChild(wrap);
    termOutput.scrollTop = termOutput.scrollHeight;
  }

  function runCommand(raw) {
    const clean = String(raw || "").trim().toLowerCase();
    if (!clean) return;
    if (clean === "clear") {
      termOutput.textContent = "";
      return;
    }
    const alias = clean.startsWith("plainhand ") || clean === "help" ? clean : "plainhand " + clean;
    const match = COMMANDS[clean] || COMMANDS[alias];
    if (match) {
      appendEntry(raw.trim(), match.out, match.tone);
    } else {
      appendEntry(raw.trim(), "Unknown preview command. Type help or click one of the chips above.", "err");
    }
  }

  cmdChips.forEach((chip) => {
    chip.addEventListener("click", () => runCommand(chip.dataset.cmd));
  });

  termForm.addEventListener("submit", (e) => {
    e.preventDefault();
    runCommand(termInput.value);
    termInput.value = "";
  });

  // File inspector
  const treeBtns = document.querySelectorAll(".tree-btn");
  const filePathEl = document.getElementById("file-path");
  const fileContentEl = document.getElementById("file-content");
  const filePolicyEl = document.getElementById("file-policy");
  const fileBoundaryEl = document.getElementById("file-boundary");

  function showFile(key) {
    const f = FILES[key];
    if (!f) return;
    filePathEl.textContent = f.path;
    fileContentEl.textContent = f.content;
    filePolicyEl.textContent = f.policy;
    fileBoundaryEl.textContent = f.badge;
    fileBoundaryEl.className = "boundary-badge" + (f.badgeClass ? " " + f.badgeClass : "");
    treeBtns.forEach((b) => b.classList.toggle("is-active", b.dataset.file === key));
  }

  treeBtns.forEach((btn) => {
    btn.addEventListener("click", () => showFile(btn.dataset.file));
  });

  // Install tabs
  const osBtns = document.querySelectorAll(".os-btn");
  const installPre = document.getElementById("install-pre");
  const installNote = document.getElementById("install-note");
  const copyBtn = document.getElementById("copy-btn");

  osBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const cfg = INSTALL[btn.dataset.os];
      osBtns.forEach((b) => {
        const active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", String(active));
      });
      installPre.textContent = cfg.cmd;
      installNote.textContent = cfg.note;
      copyBtn.textContent = "Copy";
    });
  });

  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(installPre.textContent.trim());
    } catch {}
    copyBtn.textContent = "Copied";
    setTimeout(() => {
      copyBtn.textContent = "Copy";
    }, 1800);
  });

  // Initial state
  runCommand("plainhand --check");
  showFile("profile");
})();
