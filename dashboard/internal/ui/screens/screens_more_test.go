package screens

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/x/ansi"

	"github.com/santifer/career-ops/dashboard/internal/data"
	"github.com/santifer/career-ops/dashboard/internal/model"
	"github.com/santifer/career-ops/dashboard/internal/theme"
)

var testTheme = theme.NewTheme("catppuccin-mocha")

func key(s string) tea.KeyMsg {
	switch s {
	case "esc":
		return tea.KeyMsg{Type: tea.KeyEsc}
	case "enter":
		return tea.KeyMsg{Type: tea.KeyEnter}
	case "down":
		return tea.KeyMsg{Type: tea.KeyDown}
	case "up":
		return tea.KeyMsg{Type: tea.KeyUp}
	case "left":
		return tea.KeyMsg{Type: tea.KeyLeft}
	case "right":
		return tea.KeyMsg{Type: tea.KeyRight}
	case "pgdown":
		return tea.KeyMsg{Type: tea.KeyPgDown}
	case "pgup":
		return tea.KeyMsg{Type: tea.KeyPgUp}
	case "ctrl+d":
		return tea.KeyMsg{Type: tea.KeyCtrlD}
	case "ctrl+u":
		return tea.KeyMsg{Type: tea.KeyCtrlU}
	case "home":
		return tea.KeyMsg{Type: tea.KeyHome}
	case "end":
		return tea.KeyMsg{Type: tea.KeyEnd}
	}
	return tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(s)}
}

func sampleApps() []model.CareerApplication {
	return []model.CareerApplication{
		{Number: 1, Company: "Alpha", Role: "Platform Engineer", Status: "Applied", Score: 4.5, Date: "2026-01-03", ReportPath: "reports/001.md", JobURL: "https://jobs.example.test/1", WorkMode: "Remote", PayRange: "$150-190K", PaySource: "POSTED", LastContact: "2026-01-10", Notes: "Remote US"},
		{Number: 2, Company: "Beta", Role: "Data Analyst", Status: "Evaluated", Score: 3.9, Date: "2026-01-04", ReportPath: "reports/002.md", WorkMode: "Hybrid", Location: "Austin, TX", Notes: "Austin TX (Hybrid)"},
		{Number: 3, Company: "Gamma", Role: "Designer", Status: "Interview", Score: 4.2, Date: "2026-01-05", WorkMode: "Full", Location: "Boston, MA", PayRange: "$120K", PaySource: "est", LastContact: "2026-01-05"},
		{Number: 4, Company: "Delta", Role: "Analyst", Status: "SKIP", Score: 2.5, Date: "2026-01-06", Location: "Denver, CO"},
		{Number: 0, Company: "Epsilon", Role: "Engineer", Status: "Rejected", Score: 3.2},
		{Number: 6, Company: "Zeta", Role: "Engineer", Status: "Offer", Score: 4.8, Date: "2026-01-07", ReportPath: "reports/006.md"},
	}
}

func newPipeline(t *testing.T, width, height int) PipelineModel {
	t.Helper()
	apps := sampleApps()
	return NewPipelineModel(testTheme, apps, data.ComputeMetrics(apps), "/workspace", width, height)
}

func press(t *testing.T, m PipelineModel, keys ...string) (PipelineModel, tea.Cmd) {
	t.Helper()
	var cmd tea.Cmd
	for _, k := range keys {
		m, cmd = m.Update(key(k))
	}
	return m, cmd
}

func TestPipelineBasicsAndResize(t *testing.T) {
	m := newPipeline(t, 120, 40)
	if m.Init() != nil {
		t.Fatal("Init should not schedule work")
	}
	m.Resize(90, 30)
	if m.Width() != 90 || m.Height() != 30 {
		t.Fatalf("resize = %dx%d", m.Width(), m.Height())
	}
	m, cmd := m.Update(tea.WindowSizeMsg{Width: 140, Height: 50})
	if cmd != nil || m.Width() != 140 || m.Height() != 50 {
		t.Fatal("window size message not applied")
	}
	if _, cmd := m.Update("not a key"); cmd != nil {
		t.Fatal("unknown messages are ignored")
	}
}

func TestPipelineNavigationKeys(t *testing.T) {
	m := newPipeline(t, 120, 12)
	m.viewMode = "flat"
	m.applyFilterAndSort()

	m, cmd := press(t, m, "j")
	if m.cursor != 1 || cmd == nil {
		t.Fatalf("j: cursor %d cmd %v", m.cursor, cmd)
	}
	if msg, ok := cmd().(PipelineLoadReportMsg); !ok || msg.CareerOpsPath != "/workspace" {
		t.Fatalf("j should lazy-load the next report, got %#v", cmd())
	}
	m, _ = press(t, m, "down", "down", "down", "down", "down", "down")
	if m.cursor != len(m.filtered)-1 {
		t.Fatalf("down clamps at the end: %d", m.cursor)
	}
	m, _ = press(t, m, "k", "up", "up", "up", "up", "up", "up", "up")
	if m.cursor != 0 {
		t.Fatalf("up clamps at the start: %d", m.cursor)
	}
	m, _ = press(t, m, "G")
	if m.cursor != len(m.filtered)-1 {
		t.Fatalf("G: %d", m.cursor)
	}
	m, _ = press(t, m, "g")
	if m.cursor != 0 || m.scrollOffset != 0 {
		t.Fatalf("g: %d/%d", m.cursor, m.scrollOffset)
	}
	m, _ = press(t, m, "pgdown", "ctrl+d")
	if m.cursor != len(m.filtered)-1 {
		t.Fatalf("pgdown: %d", m.cursor)
	}
	m, _ = press(t, m, "pgup", "ctrl+u")
	if m.cursor != 0 {
		t.Fatalf("pgup: %d", m.cursor)
	}

	// A height of zero still moves at least one row per page.
	m.height = 0
	m, _ = press(t, m, "pgdown")
	if m.cursor != 1 {
		t.Fatalf("pgdown with zero height: %d", m.cursor)
	}
	m, _ = press(t, m, "pgup")
	if m.cursor != 0 {
		t.Fatalf("pgup with zero height: %d", m.cursor)
	}
}

func TestPipelineTabsSortAndCommands(t *testing.T) {
	m := newPipeline(t, 120, 40)

	m, _ = press(t, m, "left")
	if m.activeTab != len(pipelineTabs)-1 {
		t.Fatalf("left wraps to the last tab: %d", m.activeTab)
	}
	m, _ = press(t, m, "right")
	if m.activeTab != 0 {
		t.Fatalf("right wraps to the first tab: %d", m.activeTab)
	}
	m, _ = press(t, m, "f", "l", "h")
	if m.activeTab != 1 {
		t.Fatalf("f,l,h: %d", m.activeTab)
	}
	m.activeTab = tabIndexForFilter(t, filterTop)
	m.applyFilterAndSort()
	for _, app := range m.filtered {
		if app.Score < 4.0 || data.NormalizeStatus(app.Status) == "skip" {
			t.Fatalf("TOP tab includes %+v", app)
		}
	}
	m, _ = press(t, m, "f", "f", "f", "f")
	if m.activeTab != 0 {
		t.Fatalf("f wraps: %d", m.activeTab)
	}

	for i := range sortCycle {
		m, _ = press(t, m, "s")
		if m.sortMode != sortCycle[(i+1)%len(sortCycle)] {
			t.Fatalf("sort step %d = %s", i, m.sortMode)
		}
	}

	if _, cmd := press(t, m, "q"); cmd == nil {
		t.Fatal("q should close")
	} else if _, ok := cmd().(PipelineClosedMsg); !ok {
		t.Fatal("q should emit PipelineClosedMsg")
	}
	if _, cmd := press(t, m, "p"); cmd == nil {
		t.Fatal("p should open progress")
	} else if _, ok := cmd().(PipelineOpenProgressMsg); !ok {
		t.Fatal("p should emit PipelineOpenProgressMsg")
	}
	if _, cmd := press(t, m, "r"); cmd == nil {
		t.Fatal("r should refresh")
	} else if _, ok := cmd().(PipelineRefreshMsg); !ok {
		t.Fatal("r should emit PipelineRefreshMsg")
	}

	// enter / o on the first row (Zeta in grouped view: offer comes after interview).
	m.viewMode = "flat"
	m.sortMode = sortScore
	m.applyFilterAndSort()
	m.cursor = 1 // Alpha: report and URL
	_, cmd := press(t, m, "enter")
	open, ok := cmd().(PipelineOpenReportMsg)
	if !ok || open.Path != filepath.Join("/workspace", "reports/001.md") || open.Title != "Alpha — Platform Engineer" || open.JobURL != "https://jobs.example.test/1" {
		t.Fatalf("enter = %#v", cmd())
	}
	_, cmd = press(t, m, "o")
	if url, ok := cmd().(PipelineOpenURLMsg); !ok || url.URL != "https://jobs.example.test/1" {
		t.Fatalf("o = %#v", cmd())
	}
	m.cursor = 2 // Gamma: no report, no URL
	if _, cmd := press(t, m, "enter"); cmd != nil {
		t.Fatal("enter without a report does nothing")
	}
	if _, cmd := press(t, m, "o"); cmd != nil {
		t.Fatal("o without a URL does nothing")
	}
}

// Regression: toggling the view did not re-sort, so flat view kept the grouped
// status order and grouped view repeated group headers.
func TestViewToggleResortsAndKeepsSelection(t *testing.T) {
	m := newPipeline(t, 120, 40)
	m.sortMode = sortCompany
	m.applyFilterAndSort()
	// Select Beta (evaluated) in grouped view.
	for i, app := range m.filtered {
		if app.Company == "Beta" {
			m.cursor = i
		}
	}
	m, _ = press(t, m, "v")
	if m.viewMode != "flat" {
		t.Fatal("v switches to flat")
	}
	var companies []string
	for _, app := range m.filtered {
		companies = append(companies, app.Company)
	}
	if strings.Join(companies, ",") != "Alpha,Beta,Delta,Epsilon,Gamma,Zeta" {
		t.Fatalf("flat view must be in company order, got %v", companies)
	}
	if app, _ := m.CurrentApp(); app.Company != "Beta" {
		t.Fatalf("selection lost: %s", app.Company)
	}

	m, _ = press(t, m, "v")
	if m.viewMode != "grouped" {
		t.Fatal("v switches back to grouped")
	}
	headers := 0
	for _, line := range strings.Split(ansi.Strip(m.renderBody()), "\n") {
		if strings.HasPrefix(strings.TrimSpace(line), "── ") {
			headers++
		}
	}
	if headers != 6 {
		t.Fatalf("grouped view should show one header per status (6), got %d", headers)
	}
	if app, _ := m.CurrentApp(); app.Company != "Beta" {
		t.Fatalf("selection lost after regrouping: %s", app.Company)
	}

	empty := NewPipelineModel(testTheme, nil, model.PipelineMetrics{}, "/w", 80, 20)
	empty, _ = press(t, empty, "v")
	if empty.viewMode != "flat" {
		t.Fatal("v works with no rows")
	}
}

func TestStatusPicker(t *testing.T) {
	m := newPipeline(t, 120, 40)
	m, _ = press(t, m, "c")
	if !m.statusPicker {
		t.Fatal("c opens the picker")
	}
	view := ansi.Strip(m.View())
	if !strings.Contains(view, "Change status:") || !strings.Contains(view, "> Apply") || !strings.Contains(view, "Enter confirm") {
		t.Fatalf("picker not rendered:\n%s", view)
	}
	m, _ = press(t, m, "up", "j", "down", "k", "down")
	if m.statusCursor != 2 {
		t.Fatalf("picker cursor = %d", m.statusCursor)
	}
	for range statusOptions {
		m, _ = press(t, m, "j")
	}
	if m.statusCursor != len(statusOptions)-1 {
		t.Fatalf("picker clamps at the end: %d", m.statusCursor)
	}
	selected, _ := m.CurrentApp()
	m, cmd := press(t, m, "enter")
	if m.statusPicker {
		t.Fatal("enter closes the picker")
	}
	update, ok := cmd().(PipelineUpdateStatusMsg)
	if !ok || update.NewStatus != "SKIP" || update.App.Company != selected.Company || update.CareerOpsPath != "/workspace" {
		t.Fatalf("enter = %#v", cmd())
	}

	m, _ = press(t, m, "c", "esc")
	if m.statusPicker {
		t.Fatal("esc closes the picker")
	}
	m, _ = press(t, m, "c", "q")
	if m.statusPicker {
		t.Fatal("q closes the picker")
	}

	empty := NewPipelineModel(testTheme, nil, model.PipelineMetrics{}, "/w", 80, 20)
	empty, _ = press(t, empty, "c")
	if empty.statusPicker {
		t.Fatal("no picker without rows")
	}
	empty.statusPicker = true
	if _, cmd := press(t, empty, "enter"); cmd != nil {
		t.Fatal("enter with no selection sends nothing")
	}
}

func TestSearchInputEditing(t *testing.T) {
	m := newPipeline(t, 120, 40)
	m, _ = press(t, m, "/", "a", "l", "p")
	if m.searchQuery != "alp" || len(m.filtered) != 1 {
		t.Fatalf("query %q matched %d", m.searchQuery, len(m.filtered))
	}
	bar := ansi.Strip(m.renderSearchBar())
	if !strings.Contains(bar, "1/6 matching") || !strings.Contains(bar, "Enter: keep") {
		t.Fatalf("input bar = %q", bar)
	}
	if !strings.Contains(ansi.Strip(m.renderHelp()), "filter live") {
		t.Fatal("help shows search keys while typing")
	}
	m, _ = press(t, m, "backspace")
	if m.searchQuery != "al" {
		t.Fatalf("backspace = %q", m.searchQuery)
	}
	m, _ = m.Update(tea.KeyMsg{Type: tea.KeyBackspace})
	m, _ = m.Update(tea.KeyMsg{Type: tea.KeyBackspace})
	m, _ = m.Update(tea.KeyMsg{Type: tea.KeyBackspace})
	if m.searchQuery != "" {
		t.Fatalf("backspace on empty query = %q", m.searchQuery)
	}
	m, _ = press(t, m, "z", "ctrl+u")
	if m.searchQuery != "" || !m.searchInput {
		t.Fatal("ctrl+u clears but stays in search")
	}
	m, _ = m.Update(tea.KeyMsg{Type: tea.KeyTab})
	if m.searchQuery != "" {
		t.Fatal("special keys are not typed")
	}
	m, _ = press(t, m, "b", "enter")
	if m.searchInput || m.searchQuery != "b" {
		t.Fatal("enter commits")
	}
	if !strings.Contains(ansi.Strip(m.renderSearchBar()), "Esc: clear") {
		t.Fatal("committed bar shows the clear hint")
	}
}

func TestPipelineViewRendersAllRegions(t *testing.T) {
	m := newPipeline(t, 140, 40)
	m.EnrichReport("reports/006.md", "Platform", "Great fit", "Remote", "$200K")
	other := newPipeline(t, 140, 40)
	other.EnrichReport("reports/001.md", "", "", "", "$170K")
	m.CopyReportCache(&other)

	view := ansi.Strip(m.View())
	for _, want := range []string{
		"PLAINHAND PIPELINE", "6 offers | Avg 3.9/5",
		"ALL (6)", "EVALUATED (1)", "APPLIED (1)", "INTERVIEW (1)", "TOP ≥4 (3)", "SKIP (1)", "REJECTED (1)", "DISCARDED (0)",
		"Interview:1", "Offer:1", "Applied:1",
		"[Sort: score]", "[View: grouped]", "6 shown",
		"#", "FIT", "APPLIED", "COMPANY", "ROLE", "STATUS", "LOCATION", "PAY", "LAST",
		"── INTERVIEW (1)", "Remote", "Hybrid · Austin, TX", "Full · Boston, MA", "Denver, CO",
		"$150-190K", "$120K", "#—",
		"nav", "quit", "Plainhand",
	} {
		if !strings.Contains(view, want) {
			t.Errorf("view lacks %q", want)
		}
	}

	// The selected row (Gamma: interview first in grouped view) previews its facts.
	preview := ansi.Strip(m.renderPreview())
	if !strings.Contains(preview, "Loc: Full · Boston, MA") || !strings.Contains(preview, "Pay: $120K (est)") || !strings.Contains(preview, "Last contact: 2026-01-05") {
		t.Fatalf("preview = %q", preview)
	}
	if !strings.Contains(preview, "Loading preview...") {
		t.Fatalf("a row without notes or cache says it is loading: %q", preview)
	}

	m.cursor = 1 // Zeta: cached summary
	preview = ansi.Strip(m.renderPreview())
	for _, want := range []string{"Arquetipo: Platform", "TL;DR: Great fit", "Comp: $200K", "Remote: Remote"} {
		if !strings.Contains(preview, want) {
			t.Errorf("cached preview lacks %q: %q", want, preview)
		}
	}
	// Alpha has no comp column value except the cache fallback.
	for i, app := range m.filtered {
		if app.Company == "Beta" {
			m.cursor = i
		}
	}
	if preview = ansi.Strip(m.renderPreview()); !strings.Contains(preview, "Austin TX (Hybrid)") {
		t.Fatalf("notes fallback preview = %q", preview)
	}

	// Narrow terminals drop the adaptive columns.
	narrow := newPipeline(t, 90, 30)
	header := ansi.Strip(narrow.renderColumnHeader())
	if strings.Contains(header, "LOCATION") || strings.Contains(header, "LAST") {
		t.Fatalf("narrow header = %q", header)
	}

	// Pay column falls back to the cached comp estimate.
	if cell := ansi.Strip(m.renderPayCell(model.CareerApplication{ReportPath: "reports/001.md"}, 16)); !strings.Contains(cell, "$170K") {
		t.Fatalf("pay fallback = %q", cell)
	}
	if cell := m.renderPayCell(model.CareerApplication{}, 16); strings.TrimSpace(ansi.Strip(cell)) != "" {
		t.Fatalf("unknown pay renders blank, got %q", cell)
	}
}

func TestPipelineEmptyAndScrolledViews(t *testing.T) {
	empty := NewPipelineModel(testTheme, nil, model.PipelineMetrics{}, "/w", 80, 20)
	view := ansi.Strip(empty.View())
	if !strings.Contains(view, "No offers match this filter") {
		t.Fatalf("empty view = %q", view)
	}
	if empty.renderPreview() != "" {
		t.Fatal("no preview without a selection")
	}
	if _, cmd := press(t, empty, "j"); cmd != nil {
		t.Fatal("moving in an empty list does nothing")
	}
	for _, k := range []string{"k", "g", "G", "pgdown", "pgup"} {
		if _, cmd := press(t, empty, k); cmd != nil {
			t.Fatalf("%s in an empty list does nothing", k)
		}
	}

	// Many rows in a short window: the body scrolls with the cursor.
	var apps []model.CareerApplication
	for i := 0; i < 40; i++ {
		apps = append(apps, model.CareerApplication{Number: i + 1, Company: "Company" + string(rune('A'+i%26)), Role: "Role", Status: "Applied", Score: 3})
	}
	m := NewPipelineModel(testTheme, apps, data.ComputeMetrics(apps), "/w", 120, 20)
	m, _ = press(t, m, "G")
	if m.scrollOffset == 0 {
		t.Fatal("jumping to the end scrolls the body")
	}
	if !strings.Contains(ansi.Strip(m.View()), "#40") {
		t.Fatal("the last row is visible after G")
	}
	m.viewMode = "flat"
	if m.cursorLineEstimate() != m.cursor {
		t.Fatal("flat view lines equal the cursor")
	}
}

// Regression: a terminal narrower than 10 columns panicked in renderPreview
// (negative strings.Repeat count and a negative rune slice in truncateRunes).
func TestNarrowTerminalDoesNotPanic(t *testing.T) {
	for _, width := range []int{0, 2, 5, 9} {
		m := newPipeline(t, width, 10)
		for i, app := range m.filtered {
			if app.Notes != "" {
				m.cursor = i
			}
		}
		_ = m.View()
		m.statusPicker = true
		_ = m.View()
		m.statusPicker = false
		m.searchInput = true
		_ = m.View()
	}
	if got := truncateRunes("abcdef", -4); got != "" {
		t.Fatalf("negative budget = %q", got)
	}
	if got := truncateRunes("abcdef", 2); got != "ab" {
		t.Fatalf("tiny budget = %q", got)
	}
}

func TestScoreStatusAndLocationStyling(t *testing.T) {
	m := newPipeline(t, 120, 40)
	for _, score := range []float64{4.5, 4.0, 3.2, 1.0} {
		_ = m.scoreStyle(score).Render("x")
	}
	if m.scoreStyle(4.5).GetForeground() == m.scoreStyle(1.0).GetForeground() {
		t.Fatal("high and low scores use different colors")
	}
	for _, norm := range []string{"interview", "offer", "apply", "responded", "applied", "evaluated", "skip", "rejected", "discarded"} {
		if statusLabel(norm) == norm {
			t.Errorf("statusLabel(%q) has no label", norm)
		}
	}
	if statusLabel("custom") != "custom" {
		t.Fatal("unknown statuses keep their text")
	}
	if cell := ansi.Strip(m.renderLocCell(model.CareerApplication{}, 10)); !strings.Contains(cell, "—") {
		t.Fatalf("empty location = %q", cell)
	}
	if m.countByNormStatus("applied") != 1 || m.countForFilter(filterSkip) != 1 {
		t.Fatal("counts by status")
	}
}

func TestProgressModel(t *testing.T) {
	apps := sampleApps()
	metrics := data.ComputeProgressMetrics(apps)
	p := NewProgressModel(testTheme, metrics, 100, 12)
	if p.Init() != nil {
		t.Fatal("Init should not schedule work")
	}
	view := ansi.Strip(p.View())
	for _, want := range []string{"SEARCH PROGRESS", "6 evaluated", "Pipeline Funnel", "Esc back", "Plainhand"} {
		if !strings.Contains(view, want) {
			t.Errorf("progress view lacks %q", want)
		}
	}
	full := ansi.Strip(strings.Join(p.renderBodyLines(), "\n"))
	for _, want := range []string{"Score Distribution", "Conversion Rates", "Response Rate:", "Weekly Activity", "W01", "active applications"} {
		if !strings.Contains(full, want) {
			t.Errorf("progress body lacks %q", want)
		}
	}

	if _, cmd := p.Update(key("q")); cmd == nil {
		t.Fatal("q closes progress")
	} else if _, ok := cmd().(ProgressClosedMsg); !ok {
		t.Fatal("q emits ProgressClosedMsg")
	}

	// Regression: scrolling down past the end used to grow the offset without
	// bound, so as many presses up were needed before the screen moved again.
	maxScroll := len(p.renderBodyLines()) - p.bodyHeight()
	for i := 0; i < 50; i++ {
		p, _ = p.Update(key("j"))
	}
	if p.scrollOffset != maxScroll {
		t.Fatalf("down clamps at %d, got %d", maxScroll, p.scrollOffset)
	}
	p, _ = p.Update(key("k"))
	if p.scrollOffset != maxScroll-1 {
		t.Fatalf("one press up moves one row: %d", p.scrollOffset)
	}
	p, _ = p.Update(key("pgdown"))
	p, _ = p.Update(key("ctrl+d"))
	if p.scrollOffset != maxScroll {
		t.Fatalf("pgdown clamps: %d", p.scrollOffset)
	}
	if !strings.Contains(ansi.Strip(p.View()), "W0") {
		t.Fatal("scrolled view shows the bottom of the body")
	}
	p, _ = p.Update(key("pgup"))
	p, _ = p.Update(key("ctrl+u"))
	p, _ = p.Update(key("up"))
	if p.scrollOffset != 0 {
		t.Fatalf("pgup clamps at 0: %d", p.scrollOffset)
	}
	p, _ = p.Update(tea.WindowSizeMsg{Width: 60, Height: 200})
	if p.width != 60 || p.height != 200 || p.scrollOffset != 0 {
		t.Fatal("window size applied")
	}
	p.Resize(40, 2)
	_ = p.View()

	for rate, want := range map[float64]string{40: string(testTheme.Green), 20: string(testTheme.Yellow), 6: string(testTheme.Peach), 1: string(testTheme.Red)} {
		if got := string(p.rateColor(rate)); got != want {
			t.Errorf("rateColor(%v) = %s, want %s", rate, got, want)
		}
	}

	empty := NewProgressModel(testTheme, model.ProgressMetrics{}, 80, 30)
	if strings.Count(ansi.Strip(empty.View()), "No data") != 3 {
		t.Fatalf("empty progress view:\n%s", ansi.Strip(empty.View()))
	}
	// More stages than colors, zero counts, offsets beyond the body.
	odd := NewProgressModel(testTheme, model.ProgressMetrics{
		FunnelStages:   []model.FunnelStage{{Label: "A"}, {Label: "B"}, {Label: "C"}, {Label: "D"}, {Label: "E"}, {Label: "F", Count: 1}},
		ScoreBuckets:   []model.ScoreBucket{{Label: "a"}, {Label: "b"}, {Label: "c"}, {Label: "d"}, {Label: "e"}, {Label: "f", Count: 1}},
		WeeklyActivity: []model.WeekActivity{{Week: "W1"}, {Week: "2026-W02", Count: 3}},
	}, 20, 10)
	odd.scrollOffset = 1000
	_ = odd.View()
}

func writeReport(t *testing.T, content string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "report.md")
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestViewerNavigationAndHeader(t *testing.T) {
	var b strings.Builder
	for i := 0; i < 60; i++ {
		b.WriteString("Line number " + strings.Repeat("x", i%5) + "\n\n")
	}
	v := NewViewerModel(testTheme, writeReport(t, b.String()), "Report Title", 80, 20)
	if v.Init() != nil {
		t.Fatal("Init should not schedule work")
	}
	if !strings.Contains(ansi.Strip(v.View()), "Top") || !strings.Contains(ansi.Strip(v.View()), "Report Title") {
		t.Fatal("header shows the title and Top")
	}
	v, _ = v.Update(key("j"))
	v, _ = v.Update(key("down"))
	if v.scrollOffset != 2 {
		t.Fatalf("down: %d", v.scrollOffset)
	}
	if !strings.HasSuffix(strings.TrimSpace(ansi.Strip(v.renderHeader())), "%") {
		t.Fatalf("mid-scroll header shows a percentage: %q", ansi.Strip(v.renderHeader()))
	}
	v, _ = v.Update(key("k"))
	v, _ = v.Update(key("up"))
	v, _ = v.Update(key("up"))
	if v.scrollOffset != 0 {
		t.Fatalf("up clamps: %d", v.scrollOffset)
	}
	v, _ = v.Update(key("pgdown"))
	v, _ = v.Update(key("ctrl+d"))
	if v.scrollOffset != 2*(v.bodyHeight()/2) {
		t.Fatalf("pgdown: %d", v.scrollOffset)
	}
	v, _ = v.Update(key("G"))
	maxScroll := len(v.renderedLines) - v.bodyHeight()
	if v.scrollOffset != maxScroll || !strings.Contains(ansi.Strip(v.renderHeader()), "End") {
		t.Fatalf("G: %d of %d", v.scrollOffset, maxScroll)
	}
	v, _ = v.Update(key("j"))
	v, _ = v.Update(key("pgdown"))
	if v.scrollOffset != maxScroll {
		t.Fatal("scrolling past the end clamps")
	}
	v, _ = v.Update(key("pgup"))
	v, _ = v.Update(key("ctrl+u"))
	v, _ = v.Update(key("home"))
	if v.scrollOffset != 0 {
		t.Fatal("home goes to the top")
	}
	v, _ = v.Update(key("end"))
	v, _ = v.Update(key("g"))
	if v.scrollOffset != 0 {
		t.Fatal("g goes to the top")
	}
	v, _ = v.Update(tea.WindowSizeMsg{Width: 60, Height: 15})
	v.Resize(70, 25)
	if v.width != 70 || v.height != 25 {
		t.Fatal("resize applied")
	}
	if _, cmd := v.Update(key("esc")); cmd == nil {
		t.Fatal("esc closes the viewer")
	} else if _, ok := cmd().(ViewerClosedMsg); !ok {
		t.Fatal("esc emits ViewerClosedMsg")
	}
	if !strings.Contains(ansi.Strip(v.renderFooter()), "g/G") {
		t.Fatal("footer lists keys")
	}

	// Short files never scroll; tiny heights keep a minimum body.
	short := NewViewerModel(testTheme, writeReport(t, "one line"), "t", 80, 2)
	short, _ = short.Update(key("j"))
	short, _ = short.Update(key("G"))
	short, _ = short.Update(key("pgdown"))
	if short.scrollOffset != 0 || short.bodyHeight() != 3 {
		t.Fatalf("short file scroll %d body %d", short.scrollOffset, short.bodyHeight())
	}

	missing := NewViewerModel(testTheme, filepath.Join(t.TempDir(), "missing.md"), "t", 80, 20)
	if !strings.Contains(ansi.Strip(missing.View()), "Error reading file") {
		t.Fatal("missing file shows an error")
	}
}

func TestViewerMarkdownBlocks(t *testing.T) {
	report := strings.Join([]string{
		"# Heading One",
		"## Heading Two",
		"### Heading Three",
		"#### Heading Four",
		"##### Heading Five",
		"###### Heading Six",
		"---",
		"> A quoted line",
		"**Score:** 4.5/5",
		"- bullet item",
		"* star item",
		"1. numbered item",
		"",
		"| Left | Center | Right |",
		"|:-----|:------:|------:|",
		"| a | **b** | c |",
		"| d | e | f |",
		"",
		"| only | separator |",
		"",
		"|---|---|",
		"",
		"```",
		"code line",
		"```",
		"Paragraph with `code` and [a link](https://example.test) and https://example.test/bare.",
	}, "\n")
	v := NewViewerModel(testTheme, writeReport(t, report), "Blocks", 100, 200)
	text := ansi.Strip(strings.Join(v.renderedLines, "\n"))
	for _, want := range []string{
		"Heading One", "Heading Two", "Heading Three", "Heading Four", "Heading Five", "Heading Six",
		"────", "▎ A quoted line", "Score: 4.5/5", "• bullet item", "• star item", "1. numbered item",
		"Left", "Center", "Right", "code line", "a link", "https://example.test/bare",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("rendered report lacks %q", want)
		}
	}
	if strings.Contains(text, "|:-----|") {
		t.Fatal("table separators are not printed raw")
	}
	if !isTableSeparator("| --- | :-: |") || isTableSeparator("| a | b |") || isTableSeparator("no pipe") {
		t.Fatal("isTableSeparator")
	}
	if detectAlignment(":-:") != 0.5 || detectAlignment("--:") != 1 || detectAlignment("---") != 0 {
		t.Fatal("detectAlignment")
	}
	if cells := parseTableCells("| a | b |"); len(cells) != 2 || cells[1] != "b" {
		t.Fatalf("parseTableCells = %v", cells)
	}
	if v.renderTableBlock(nil) != nil {
		t.Fatal("empty table block renders nothing")
	}
	// A block made only of separators has no header and falls back to plain lines.
	if lines := v.renderTableBlock([]string{"|---|---|"}); len(lines) != 1 {
		t.Fatalf("separator-only block = %v", lines)
	}
	if got := v.wrapParagraph("abc", 0); len(got) != 1 || got[0] != "abc" {
		t.Fatalf("wrap with no width = %v", got)
	}
	// Long list items wrap under their marker; narrow widths keep a minimum.
	narrow := NewViewerModel(testTheme, writeReport(t, "- "+strings.Repeat("word ", 40)+"\n> "+strings.Repeat("quote ", 40)), "n", 12, 20)
	if len(narrow.renderedLines) < 4 {
		t.Fatalf("narrow wrapping produced %d lines", len(narrow.renderedLines))
	}
}
