(() => {
  const ROLES = {
    pumps: {
      label: "Test Engineer, Fluid Systems",
      hash: "sha256:8f2c9a14...b41e",
      expBullets: [
        { text: "Wrote an impeller-wear test procedure the lab still uses; ran 40 bench tests on it.", primary: true },
        { text: "Added a clearance check every 10 hours that caught 2 bad batches before shipment.", primary: true },
        { text: "Logged bearing temperature curves in MATLAB to verify pump housing tolerances.", primary: false }
      ],
      projBullets: [
        { text: "Redesigned the Formula SAE rear upright in SolidWorks, cutting weight by 18% at the same load rating.", primary: false },
        { text: "Machined test fixtures in 7075 aluminum and checked flatness with a dial indicator.", primary: true }
      ]
    },
    chassis: {
      label: "Mechanical Design Engineer",
      hash: "sha256:4d19c7b2...91f0",
      expBullets: [
        { text: "Wrote an impeller-wear test procedure the lab still uses; ran 40 bench tests on it.", primary: false },
        { text: "Added a clearance check every 10 hours that caught 2 bad batches before shipment.", primary: false }
      ],
      projBullets: [
        { text: "Redesigned the Formula SAE rear upright in SolidWorks, cutting weight by 18% at the same load rating.", primary: true },
        { text: "Ran static and cornering FEA load cases in ANSYS before CNC machining the upright.", primary: true },
        { text: "Machined test fixtures in 7075 aluminum and checked flatness with a dial indicator.", primary: true }
      ]
    },
    mfg: {
      label: "Manufacturing Quality Engineer",
      hash: "sha256:a70e3f81...2c6d",
      expBullets: [
        { text: "Added a clearance check every 10 hours that caught 2 bad batches before shipment.", primary: true },
        { text: "Wrote an impeller-wear test procedure the lab still uses; ran 40 bench tests on it.", primary: true },
        { text: "Documented assembly tolerances and inspection sign-off sheets for shop technicians.", primary: true }
      ],
      projBullets: [
        { text: "Machined test fixtures in 7075 aluminum and checked flatness with a dial indicator.", primary: true }
      ]
    }
  };

  const state = {
    layout: "classic",
    margin: "standard",
    order: "exp-first",
    role: "pumps",
    rev: "default"
  };

  const sheetEl = document.getElementById("resume-sheet");
  const bodyEl = document.getElementById("resume-body");
  const countEl = document.getElementById("bullet-count");
  const fitEl = document.getElementById("page-fit");
  const hashEl = document.getElementById("packet-hash");
  const captionEl = document.getElementById("paper-caption");

  function buildSection(title, org, roleTitle, dates, bullets) {
    const sec = document.createElement("div");
    sec.className = "rs-section";
    const h = document.createElement("h4");
    h.className = "rs-sec-title";
    h.textContent = title;
    sec.appendChild(h);

    const head = document.createElement("div");
    head.className = "rs-entry-head";
    const left = document.createElement("span");
    left.textContent = org + " · " + roleTitle;
    const right = document.createElement("span");
    right.className = "rs-dates";
    right.textContent = dates;
    head.appendChild(left);
    head.appendChild(right);
    sec.appendChild(head);

    const ul = document.createElement("ul");
    ul.className = "rs-bullets";
    for (const b of bullets) {
      const li = document.createElement("li");
      li.textContent = b.text;
      if (b.primary) li.className = "is-highlighted";
      ul.appendChild(li);
    }
    sec.appendChild(ul);
    return sec;
  }

  function render() {
    const roleData = ROLES[state.role];
    let exp = [...roleData.expBullets];
    let proj = [...roleData.projBullets];

    if (state.rev === "shorter") {
      exp = exp.slice(0, 2);
      proj = proj.slice(0, 1);
    } else if (state.rev === "pump") {
      exp = [
        { text: "Wrote an impeller-wear test procedure the lab still uses; ran 40 bench tests on it.", primary: true },
        { text: "Added a clearance check every 10 hours that caught 2 bad batches before shipment.", primary: true }
      ];
    }

    sheetEl.className = `resume-sheet layout-${state.layout} margin-${state.margin}`;
    bodyEl.textContent = "";

    const eduSec = document.createElement("div");
    eduSec.className = "rs-section";
    const eduH = document.createElement("h4");
    eduH.className = "rs-sec-title";
    eduH.textContent = "Education";
    const eduHead = document.createElement("div");
    eduHead.className = "rs-entry-head";
    eduHead.innerHTML = "";
    const eduLeft = document.createElement("span");
    eduLeft.textContent = "Example University · B.S. Mechanical Engineering";
    const eduDates = document.createElement("span");
    eduDates.className = "rs-dates";
    eduDates.textContent = "May 2027";
    eduHead.appendChild(eduLeft);
    eduHead.appendChild(eduDates);
    const eduSub = document.createElement("p");
    eduSub.className = "rs-contact";
    eduSub.textContent = "Coursework: Machine Design, Heat Transfer, Controls";
    eduSec.appendChild(eduH);
    eduSec.appendChild(eduHead);
    eduSec.appendChild(eduSub);

    const expSec = buildSection("Experience", "Example Pumps", "Engineering Intern", "Jun 2026 to Aug 2026", exp);
    const projSec = buildSection("Projects", "Formula SAE", "Suspension Lead", "2024 to 2026", proj);

    const skillSec = document.createElement("div");
    skillSec.className = "rs-section";
    const skillH = document.createElement("h4");
    skillH.className = "rs-sec-title";
    skillH.textContent = "Skills";
    const skillP = document.createElement("p");
    skillP.className = "rs-contact";
    skillP.textContent = "SolidWorks, ANSYS, MATLAB, GD&T (coursework), machining";
    skillSec.appendChild(skillH);
    skillSec.appendChild(skillP);

    bodyEl.appendChild(eduSec);
    if (state.order === "proj-first" && state.rev !== "pump") {
      bodyEl.appendChild(projSec);
      bodyEl.appendChild(expSec);
    } else {
      bodyEl.appendChild(expSec);
      bodyEl.appendChild(projSec);
    }
    bodyEl.appendChild(skillSec);

    const totalShown = exp.length + proj.length;
    countEl.textContent = `${totalShown} of 6 master entries`;
    fitEl.textContent = state.rev === "shorter" ? "1 page (72% filled)" : state.margin === "tight" ? "1 page (78% filled)" : "1 page (88% filled)";
    hashEl.textContent = roleData.hash;
    const revNote = state.rev === "shorter" ? " Shortened to top evidence bullets." : state.rev === "pump" ? " Reordered to lead with the pump project." : "";
    captionEl.textContent = `Tailored from approved master resume for ${roleData.label}.${revNote} Highlighted bullets match the target role.`;
  }

  function bindGroup(containerId, attr, stateKey) {
    const buttons = document.querySelectorAll(`#${containerId} .choice-chip`);
    buttons.forEach((btn) => {
      btn.addEventListener("click", () => {
        state[stateKey] = btn.dataset[attr];
        buttons.forEach((b) => b.classList.toggle("is-selected", b === btn));
        render();
      });
    });
  }

  bindGroup("layout-chips", "layout", "layout");
  bindGroup("margin-chips", "margin", "margin");
  bindGroup("order-chips", "order", "order");
  bindGroup("role-chips", "role", "role");
  bindGroup("rev-chips", "rev", "rev");

  const OS_CMD = {
    unix: "curl -fsSL https://raw.githubusercontent.com/akhan157/Plainhand/main/install.sh | sh",
    win: "irm https://raw.githubusercontent.com/akhan157/Plainhand/main/install.ps1 | iex"
  };

  const osPills = document.querySelectorAll(".os-pill");
  const deskCmd = document.getElementById("desk-cmd");
  const deskCopy = document.getElementById("desk-copy");

  osPills.forEach((pill) => {
    pill.addEventListener("click", () => {
      osPills.forEach((p) => {
        const active = p === pill;
        p.classList.toggle("is-active", active);
        p.setAttribute("aria-selected", String(active));
      });
      deskCmd.textContent = OS_CMD[pill.dataset.os];
      deskCopy.textContent = "Copy command";
    });
  });

  deskCopy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(deskCmd.textContent.trim());
    } catch {}
    deskCopy.textContent = "Copied";
    setTimeout(() => {
      deskCopy.textContent = "Copy command";
    }, 1800);
  });

  render();
})();
