(() => {
  const buttons = document.querySelectorAll('.filter-btn');
  buttons.forEach(b => b.addEventListener('click', () => {
    buttons.forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    const f = b.dataset.filter;
    document.querySelectorAll('.card').forEach(c => { c.hidden = f !== 'all' && c.dataset.tone !== f; });
  }));
})();
