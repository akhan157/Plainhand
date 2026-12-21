(() => {
  const chips = document.querySelectorAll(".filter-chip");
  const cards = document.querySelectorAll(".ed-card");
  const countNote = document.getElementById("count-note");

  function applyFilter(filter) {
    let shown = 0;
    cards.forEach((card) => {
      const tags = (card.dataset.tags || "").split(/\s+/);
      const match = filter === "all" || tags.includes(filter);
      card.classList.toggle("is-hidden", !match);
      if (match) shown += 1;
    });
    countNote.textContent = `Showing ${shown} of ${cards.length} editions.`;
    chips.forEach((c) => {
      const active = c.dataset.filter === filter;
      c.classList.toggle("is-active", active);
      c.setAttribute("aria-selected", String(active));
    });
  }

  chips.forEach((chip) => {
    chip.addEventListener("click", () => applyFilter(chip.dataset.filter));
  });
})();
