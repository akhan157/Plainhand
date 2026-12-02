package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/santifer/career-ops/dashboard/internal/model"
	"github.com/santifer/career-ops/dashboard/internal/theme"
	"github.com/santifer/career-ops/dashboard/internal/ui/screens"
)

const trackerFixture = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-01-05 | Fictional Labs | Platform Engineer | 4.5/5 | Applied | ✅ | [001](../reports/001-fictional.md) | Remote US $140-180K (POSTED) |
| 2 | 2026-01-12 | Example Corp | Data Analyst | 3.2/5 | Evaluated | ❌ | [002](../reports/002-example.md) | Austin TX (Hybrid) |
`

func writeWorkspace(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	files := map[string]string{
		"data/applications.md":     trackerFixture,
		"reports/001-fictional.md": "# Fictional Labs\n\n**URL:** https://jobs.example.test/1\n\n| **Arquetipo** | Platform |\n| **TL;DR** | Strong fit |\n| **Remote** | Yes |\n| **Comp** | $150K |\n",
		"reports/002-example.md":   "# Example Corp\n\nNo summary table.\n",
		"data/.keep":               "",
	}
	for name, content := range files {
		full := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

func newTestModel(t *testing.T) (appModel, string) {
	t.Helper()
	root := writeWorkspace(t)
	m, err := newAppModel(root, theme.NewTheme("catppuccin-latte"))
	if err != nil {
		t.Fatal(err)
	}
	return m, root
}

func update(t *testing.T, m appModel, msg tea.Msg) (appModel, tea.Cmd) {
	t.Helper()
	next, cmd := m.Update(msg)
	am, ok := next.(appModel)
	if !ok {
		t.Fatalf("Update returned %T, want appModel", next)
	}
	return am, cmd
}

func TestRunReportsMissingTrackerAndBadFlags(t *testing.T) {
	var stderr bytes.Buffer
	started := false
	code := run([]string{"-path", t.TempDir()}, &stderr, func(tea.Model) error { started = true; return nil })
	if code != 1 || started {
		t.Fatalf("missing tracker: code %d started %v", code, started)
	}
	if !strings.Contains(stderr.String(), "could not find applications.md") {
		t.Fatalf("stderr = %q", stderr.String())
	}

	stderr.Reset()
	if code := run([]string{"-no-such-flag"}, &stderr, func(tea.Model) error { return nil }); code != 2 {
		t.Fatalf("bad flag exit = %d, want 2", code)
	}

	stderr.Reset()
	if code := run([]string{"--help"}, &stderr, func(tea.Model) error { t.Fatal("help started the dashboard"); return nil }); code != 0 || !strings.Contains(stderr.String(), "-path") {
		t.Fatalf("help: code %d stderr %q", code, stderr.String())
	}
}

func TestRunStartsTheProgramWithLoadedData(t *testing.T) {
	root := writeWorkspace(t)
	var got tea.Model
	var stderr bytes.Buffer
	code := run([]string{"-path", root}, &stderr, func(m tea.Model) error { got = m; return nil })
	if code != 0 {
		t.Fatalf("exit %d: %s", code, stderr.String())
	}
	am := got.(appModel)
	if am.Init() != nil {
		t.Fatal("Init should not schedule a command")
	}
	view := am.View()
	for _, want := range []string{"Fictional Labs", "Example Corp", "PLAINHAND PIPELINE"} {
		if !strings.Contains(view, want) {
			t.Errorf("pipeline view lacks %q", want)
		}
	}

	stderr.Reset()
	code = run([]string{"-path", root}, &stderr, func(tea.Model) error { return errors.New("no tty") })
	if code != 1 || !strings.Contains(stderr.String(), "no tty") {
		t.Fatalf("start failure: code %d stderr %q", code, stderr.String())
	}
}

func TestReportSummariesAreBatchLoaded(t *testing.T) {
	m, _ := newTestModel(t)
	// The enriched summary shows in the preview of the selected row.
	view := m.View()
	if !strings.Contains(view, "Strong fit") {
		t.Fatalf("preview lacks the batch-loaded TL;DR:\n%s", view)
	}
}

func TestUpdateRoutesScreensAndState(t *testing.T) {
	m, root := newTestModel(t)

	m, _ = update(t, m, tea.WindowSizeMsg{Width: 100, Height: 30})
	if m.pipeline.Width() != 100 || m.pipeline.Height() != 30 {
		t.Fatalf("pipeline not resized: %dx%d", m.pipeline.Width(), m.pipeline.Height())
	}

	_, cmd := update(t, m, screens.PipelineClosedMsg{})
	if cmd == nil {
		t.Fatal("closing the pipeline must quit")
	}
	if _, ok := cmd().(tea.QuitMsg); !ok {
		t.Fatal("closing the pipeline must return tea.Quit")
	}

	// Open the report viewer, resize it, scroll it, close it.
	m, _ = update(t, m, screens.PipelineOpenReportMsg{Path: filepath.Join(root, "reports/001-fictional.md"), Title: "Fictional Labs — Platform Engineer"})
	if m.state != viewReport || !strings.Contains(m.View(), "Fictional Labs — Platform Engineer") {
		t.Fatalf("report view not shown: state %v", m.state)
	}
	m, _ = update(t, m, tea.WindowSizeMsg{Width: 90, Height: 20})
	m, _ = update(t, m, tea.KeyMsg{Type: tea.KeyDown})
	m, cmd = update(t, m, tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("q")})
	if cmd == nil {
		t.Fatal("q in the viewer should emit ViewerClosedMsg")
	}
	m, _ = update(t, m, cmd())
	if m.state != viewPipeline {
		t.Fatalf("viewer close returned to state %v", m.state)
	}

	// Open progress; it inherits the session theme, then closes.
	m, _ = update(t, m, screens.PipelineOpenProgressMsg{})
	if m.state != viewProgress || !strings.Contains(m.View(), "SEARCH PROGRESS") {
		t.Fatal("progress view not shown")
	}
	m, _ = update(t, m, tea.WindowSizeMsg{Width: 80, Height: 24})
	m, cmd = update(t, m, tea.KeyMsg{Type: tea.KeyEsc})
	if cmd == nil {
		t.Fatal("esc on progress should emit ProgressClosedMsg")
	}
	m, _ = update(t, m, cmd())
	if m.state != viewPipeline {
		t.Fatalf("progress close returned to state %v", m.state)
	}

	// Keys in the pipeline state go to the pipeline.
	m, _ = update(t, m, tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("j")})
	if app, ok := m.pipeline.CurrentApp(); !ok || app.Company == "" {
		t.Fatal("pipeline did not receive the key")
	}
}

func TestProgressUsesTheSessionTheme(t *testing.T) {
	m, _ := newTestModel(t)
	m, _ = update(t, m, screens.PipelineOpenProgressMsg{})
	latte := screens.NewProgressModel(theme.NewTheme("catppuccin-latte"), m.progressMetrics, m.pipeline.Width(), m.pipeline.Height())
	if m.progress.View() != latte.View() {
		t.Fatal("progress screen must render with the session (latte) theme, not a hardcoded dark one")
	}
}

func TestStatusUpdateAndRefreshReloadFromDisk(t *testing.T) {
	m, root := newTestModel(t)
	tracker := filepath.Join(root, "data/applications.md")

	app := model.CareerApplication{Number: 2, ReportNumber: "002", Status: "Evaluated", Company: "Example Corp"}
	m, _ = update(t, m, screens.PipelineUpdateStatusMsg{CareerOpsPath: root, App: app, NewStatus: "Applied"})
	content, _ := os.ReadFile(tracker)
	if !strings.Contains(string(content), "| Data Analyst | 3.2/5 | Applied |") {
		t.Fatalf("status not written:\n%s", content)
	}
	if m.progressMetrics.FunnelStages[1].Count != 2 {
		t.Fatalf("metrics not reloaded: %+v", m.progressMetrics.FunnelStages)
	}

	// A failed update still reloads and does not crash.
	m, _ = update(t, m, screens.PipelineUpdateStatusMsg{CareerOpsPath: root, App: model.CareerApplication{ReportNumber: "999"}, NewStatus: "Offer"})

	// An external edit is picked up by refresh.
	if err := os.WriteFile(tracker, []byte(strings.Replace(string(content), "Example Corp", "Renamed Corp", 1)), 0o644); err != nil {
		t.Fatal(err)
	}
	m, _ = update(t, m, screens.PipelineRefreshMsg{})
	if !strings.Contains(m.View(), "Renamed Corp") {
		t.Fatal("refresh did not reload the tracker")
	}
}

func TestLoadReportMessageEnrichesThePreview(t *testing.T) {
	root := writeWorkspace(t)
	// Start without batch enrichment by building the model directly.
	m, err := newAppModel(root, theme.NewTheme("catppuccin-mocha"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "reports/001-fictional.md"), []byte("| **TL;DR** | Reloaded summary |\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	m, _ = update(t, m, screens.PipelineLoadReportMsg{CareerOpsPath: root, ReportPath: "reports/001-fictional.md"})
	if !strings.Contains(m.View(), "Reloaded summary") {
		t.Fatal("PipelineLoadReportMsg did not refresh the cached summary")
	}
}

func TestOpenURLUsesThePlatformCommandWithoutLaunchingABrowser(t *testing.T) {
	var opened []string
	previous := openURL
	openURL = func(url string) error { opened = append(opened, url); return nil }
	t.Cleanup(func() { openURL = previous })

	m, _ := newTestModel(t)
	_, cmd := update(t, m, screens.PipelineOpenURLMsg{URL: "https://jobs.example.test/1"})
	if cmd == nil {
		t.Fatal("open URL should return a command")
	}
	if msg := cmd(); msg != nil {
		t.Fatalf("open URL command returned %v", msg)
	}
	if len(opened) != 1 || opened[0] != "https://jobs.example.test/1" {
		t.Fatalf("opened %v", opened)
	}

	const jobURL = "https://x.test/?a=one&b=two"
	for goos, want := range map[string][]string{
		"darwin":  {"open", jobURL},
		"linux":   {"xdg-open", jobURL},
		"windows": {"rundll32.exe", "url.dll,FileProtocolHandler", jobURL},
		"plan9":   {"xdg-open", jobURL},
	} {
		cmd, err := urlCommand(goos, jobURL)
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(cmd.Args, want) {
			t.Errorf("%s: args %v, want %v", goos, cmd.Args, want)
		}
	}
}

func TestOpenURLRejectsInvalidURLs(t *testing.T) {
	for _, rawURL := range []string{
		"file:///tmp/example", "javascript:alert(1)", "//example.com", "https:/example.com", "http://",
		"https://example.com/space here", "https://example.com/?q=%ZZ",
		"https://example.com/\r", "https://example.com/\n", "https://example.com/\x00", "https://example.com/\t",
	} {
		if command, err := urlCommand("windows", rawURL); err == nil || command != nil {
			t.Errorf("urlCommand accepted %q", rawURL)
		}
		if err := openURL(rawURL); err == nil {
			t.Errorf("openURL accepted %q", rawURL)
		}
	}
}
