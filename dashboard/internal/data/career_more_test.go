package data

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/santifer/career-ops/dashboard/internal/model"
)

func writeFiles(t *testing.T, root string, files map[string]string) {
	t.Helper()
	for name, content := range files {
		full := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

const header = "| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n"

func byCompany(apps []model.CareerApplication) map[string]model.CareerApplication {
	out := map[string]model.CareerApplication{}
	for _, app := range apps {
		out[app.Company] = app
	}
	return out
}

func TestParseApplicationsMissingTrackerReturnsNil(t *testing.T) {
	if apps := ParseApplications(t.TempDir()); apps != nil {
		t.Fatalf("missing tracker = %v, want nil", apps)
	}
}

func TestParseApplicationsReadsRootTrackerTabRowsAndSkipsShortRows(t *testing.T) {
	root := t.TempDir()
	writeFiles(t, root, map[string]string{
		"applications.md": "# Tracker\n\n" + header +
			"| 1 | 2026-02-01 | Pipe Co | Engineer | 4.2/5 | Applied | ✅ | [1](reports/1.md) | notes here |\n" +
			"| 2\t2026-02-02\tTab Co\tAnalyst\t3.5/5\tEvaluated\t❌\t-\tRemote US\n" +
			"| short | row |\n" +
			"not a table line\n" +
			"| x | 2026-02-03 | No Number Co | Role | n/a | Skip | ❌ | - |\n",
	})
	apps := ParseApplications(root)
	if len(apps) != 3 {
		t.Fatalf("parsed %d rows, want 3: %+v", len(apps), apps)
	}
	got := byCompany(apps)
	if pipe := got["Pipe Co"]; pipe.Score != 4.2 || !pipe.HasPDF || pipe.ReportNumber != "1" || pipe.ReportPath != "reports/1.md" || pipe.Notes != "notes here" {
		t.Fatalf("pipe row = %+v", pipe)
	}
	if tab := got["Tab Co"]; tab.Number != 2 || tab.Score != 3.5 || tab.Status != "Evaluated" || tab.WorkMode != "Remote" {
		t.Fatalf("tab row = %+v", tab)
	}
	// A non-numeric # falls back to the running row count; an unparseable score stays 0.
	if odd := got["No Number Co"]; odd.Number != 3 || odd.Score != 0 || odd.ScoreRaw != "n/a" || odd.Notes != "" {
		t.Fatalf("fallback row = %+v", odd)
	}
}

func TestParseApplicationsEnrichesJobURLsInPriorityOrder(t *testing.T) {
	root := t.TempDir()
	writeFiles(t, root, map[string]string{
		"data/applications.md": header +
			"| 1 | 2026-03-01 | Header Co | Engineer | 4/5 | Applied | ❌ | [001](../reports/001.md) | |\n" +
			"| 2 | 2026-03-02 | Batch Co | Engineer | 4/5 | Applied | ❌ | [002](../reports/002.md) | |\n" +
			"| 3 | 2026-03-03 | State Co | Engineer | 4/5 | Applied | ❌ | [3](../reports/003.md) | |\n" +
			"| 4 | 2026-03-04 | Scan Co Inc. | Data Engineer | 4/5 | Applied | ❌ | [004](../reports/missing.md) | |\n" +
			"| 5 | 2026-03-05 | Multi Scan LLC | Backend Platform Engineer | 4/5 | Applied | ❌ | - | |\n" +
			"| 6 | 2026-03-06 | Fallback Corp | Product Designer | 4/5 | Applied | ❌ | - | |\n" +
			"| 7 | 2026-03-07 | Twin Co | Senior Product Designer | 4/5 | Applied | ❌ | - | |\n" +
			"| 8 | 2026-03-08 | Nowhere Co | Engineer | 4/5 | Applied | ❌ | - | |\n",
		"reports/001.md": "# Header\n\n**URL:** https://jobs.example.test/header\n",
		"reports/002.md": "# Batch\n\n**Batch ID:** 22\n" + strings.Repeat("filler ", 300),
		"reports/003.md": "# State\n\nNo URL here.\n",
		"batch/batch-input.tsv": "id\turl\tsource\tnotes\n" +
			"22\thttps://jj.example.test/22\tjj\tEngineer @ Batch Co | 90% | https://jobs.example.test/batch\n" +
			"33\thttps://jj.example.test/33\tjj\tEngineer @ State Co | 88%\n" +
			"44\tnot-a-url\tjj\tProduct Designer @ Fallback Corp | 70% | https://jobs.example.test/fallback\n" +
			"55\thttps://jj.example.test/55\tjj\tJunior Analyst @ Twin Co | 60% | https://jobs.example.test/twin-analyst\n" +
			"56\thttps://jj.example.test/56\tjj\tSenior Product Designer @ Twin Co | 60% | https://jobs.example.test/twin-designer\n" +
			"66\tnope\tjj\tno url and no company\n" +
			"short\trow\n",
		"batch/batch-state.tsv": "id\turl\tstatus\tstarted\tfinished\treport_num\n" +
			"33\thttps://jj.example.test/33\tcompleted\t-\t-\t3\n" +
			"22\thttps://jj.example.test/22\tfailed\t-\t-\t002\n" +
			"44\thttps://jj.example.test/44\tcompleted\t-\t-\t-\n",
		"scan-history.tsv": "url\tdate\tsource\ttitle\tcompany\n" +
			"https://jobs.example.test/scan\t2026-03-01\tscan\tData Engineer\tScan Co\n" +
			"https://jobs.example.test/multi-frontend\t2026-03-01\tscan\tFrontend Engineer\tMulti Scan\n" +
			"https://jobs.example.test/multi-backend\t2026-03-01\tscan\tBackend Platform Engineer\tMulti Scan\n" +
			"ftp://ignored\t2026-03-01\tscan\tX\tScan Co\n",
	})
	got := byCompany(ParseApplications(root))
	want := map[string]string{
		"Header Co":      "https://jobs.example.test/header",        // 1. **URL:** in the report
		"Batch Co":       "https://jobs.example.test/batch",         // 2. **Batch ID:** -> batch-input
		"State Co":       "https://jj.example.test/33",              // 3. report number -> batch-state (padded 3 -> 003 and raw 3)
		"Scan Co Inc.":   "https://jobs.example.test/scan",          // 4. scan-history, suffix-normalized company
		"Multi Scan LLC": "https://jobs.example.test/multi-backend", // 4. best role match among several
		"Fallback Corp":  "https://jobs.example.test/fallback",      // 5. company fallback from batch-input
		"Twin Co":        "https://jobs.example.test/twin-designer", // 5. best role match among several
		"Nowhere Co":     "",
	}
	for company, url := range want {
		if got[company].JobURL != url {
			t.Errorf("%s JobURL = %q, want %q", company, got[company].JobURL, url)
		}
	}
}

func TestBatchLoadersHandleMissingFiles(t *testing.T) {
	root := t.TempDir()
	if loadBatchInputURLs(root) != nil || loadJobURLs(root) != nil {
		t.Fatal("missing batch-input.tsv must yield nil maps")
	}
	writeFiles(t, root, map[string]string{"batch/batch-input.tsv": "1\thttps://jj.example.test/1\tjj\tRole @ Co\n"})
	if loadJobURLs(root) != nil {
		t.Fatal("missing batch-state.tsv must yield nil")
	}
	if got := loadBatchInputURLs(root); got["1"] != "https://jj.example.test/1" {
		t.Fatalf("JackJill URL fallback = %v", got)
	}
	// No files: the enrichers are no-ops.
	apps := []model.CareerApplication{{Company: "Co"}}
	enrichFromScanHistory(t.TempDir(), apps)
	enrichAppURLsByCompany(t.TempDir(), apps)
	if apps[0].JobURL != "" {
		t.Fatal("enrichers invented a URL")
	}
}

func TestNormalizeCompanyStripsSuffixes(t *testing.T) {
	for in, want := range map[string]string{
		"  Acme Inc. ": "acme", "Acme LLC": "acme", "Acme Technologies": "acme", "Acme Group": "acme",
		"Acme Co.": "acme", "Acme Corporation": "acme", "Acme": "acme",
	} {
		if got := normalizeCompany(in); got != want {
			t.Errorf("normalizeCompany(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestNormalizeStatusAndPriority(t *testing.T) {
	cases := map[string]string{
		"**Applied** 2026-03-12": "applied", "Aplicado": "applied", "enviada": "applied", "sent": "applied",
		"NO APLICAR": "skip", "skip": "skip", "geo blocker": "skip",
		"Apply": "apply", "ready": "apply", "to_apply": "apply",
		"Interview": "interview", "entrevista técnica": "interview",
		"Offer": "offer", "oferta": "offer",
		"Responded": "responded", "respondido": "responded",
		"Rejected": "rejected", "rechazada": "rejected",
		"Discarded": "discarded", "cerrada": "discarded", "duplicado": "discarded", "dup of #3": "discarded",
		"Evaluated": "evaluated", "hold": "evaluated", "monitor": "evaluated", "verificar": "evaluated",
		"Something Else": "something else",
	}
	for raw, want := range cases {
		if got := NormalizeStatus(raw); got != want {
			t.Errorf("NormalizeStatus(%q) = %q, want %q", raw, got, want)
		}
	}
	order := []string{"Interview", "Offer", "Apply", "Responded", "Applied", "Evaluated", "SKIP", "Rejected", "Discarded", "???"}
	for i, status := range order {
		if got := StatusPriority(status); got != i {
			t.Errorf("StatusPriority(%q) = %d, want %d", status, got, i)
		}
	}
}

func TestComputeMetrics(t *testing.T) {
	m := ComputeMetrics([]model.CareerApplication{
		{Status: "Applied", Score: 4.5, HasPDF: true},
		{Status: "Rejected", Score: 3.5},
		{Status: "SKIP"},
		{Status: "Evaluated", Score: 4.0, HasPDF: true},
	})
	if m.Total != 4 || m.WithPDF != 2 || m.Actionable != 2 || m.TopScore != 4.5 || m.AvgScore != 4.0 {
		t.Fatalf("metrics = %+v", m)
	}
	if m.ByStatus["applied"] != 1 || m.ByStatus["skip"] != 1 {
		t.Fatalf("by status = %v", m.ByStatus)
	}
	if empty := ComputeMetrics(nil); empty.Total != 0 || empty.AvgScore != 0 {
		t.Fatalf("empty metrics = %+v", empty)
	}
}

func TestComputeProgressMetrics(t *testing.T) {
	apps := []model.CareerApplication{
		{Status: "Applied", Score: 4.6, Date: "2026-01-05"},
		{Status: "Responded", Score: 4.1, Date: "2026-01-06"},
		{Status: "Interview", Score: 3.6, Date: "2026-01-14"},
		{Status: "Offer", Score: 3.1, Date: "2026-01-21"},
		{Status: "Rejected", Score: 2.0, Date: "not a date"},
		{Status: "Evaluated", Date: ""},
	}
	// Nine more months of 2025 activity so only the last eight weeks are kept.
	for month := 1; month <= 9; month++ {
		apps = append(apps, model.CareerApplication{Status: "SKIP", Date: fmt.Sprintf("2025-%02d-15", month)})
	}
	pm := ComputeProgressMetrics(apps)
	if pm.TotalOffers != 1 || pm.TopScore != 4.6 {
		t.Fatalf("offers/top = %+v", pm)
	}
	if pm.ActiveApps != 5 {
		t.Fatalf("active = %d, want 5", pm.ActiveApps)
	}
	stages := map[string]int{}
	for _, s := range pm.FunnelStages {
		stages[s.Label] = s.Count
	}
	if stages["Evaluated"] != len(apps) || stages["Applied"] != 5 || stages["Responded"] != 3 || stages["Interview"] != 2 || stages["Offer"] != 1 {
		t.Fatalf("funnel = %v", stages)
	}
	if pm.ResponseRate != 60 || pm.InterviewRate != 40 || pm.OfferRate != 20 {
		t.Fatalf("rates = %v %v %v", pm.ResponseRate, pm.InterviewRate, pm.OfferRate)
	}
	buckets := []int{}
	for _, b := range pm.ScoreBuckets {
		buckets = append(buckets, b.Count)
	}
	if len(buckets) != 5 || buckets[0] != 1 || buckets[1] != 1 || buckets[2] != 1 || buckets[3] != 1 || buckets[4] != 1 {
		t.Fatalf("buckets = %v", buckets)
	}
	if len(pm.WeeklyActivity) != 8 || pm.WeeklyActivity[len(pm.WeeklyActivity)-1].Week != "2026-W04" {
		t.Fatalf("weekly = %+v", pm.WeeklyActivity)
	}

	empty := ComputeProgressMetrics(nil)
	if empty.ResponseRate != 0 || empty.FunnelStages[1].Pct != 0 || safePct(1, 0) != 0 || safePct(1, 4) != 25 {
		t.Fatalf("empty progress = %+v", empty)
	}
}

func TestLoadReportSummaryFormats(t *testing.T) {
	root := t.TempDir()
	writeFiles(t, root, map[string]string{
		"reports/table.md": "| **Arquetipo detectado** | Platform |\n| **TL;DR** | Good fit |  |\n| **Remote** | Full |\n| **Comp** | $150K |\n",
		"reports/colon.md": "**Arquetipo:** Data\n**TL;DR:** Colon summary\n",
	})
	a, tl, r, c := LoadReportSummary(root, "reports/table.md")
	if a != "Platform" || tl != "Good fit" || r != "Full" || c != "$150K" {
		t.Fatalf("table summary = %q %q %q %q", a, tl, r, c)
	}
	a, tl, r, c = LoadReportSummary(root, "reports/colon.md")
	if a != "Data" || tl != "Colon summary" || r != "" || c != "" {
		t.Fatalf("colon summary = %q %q %q %q", a, tl, r, c)
	}
	if a, tl, r, c = LoadReportSummary(root, "reports/missing.md"); a+tl+r+c != "" {
		t.Fatal("missing report should return empty fields")
	}
}

// Regression: the TL;DR was cut at byte 117, which split multi-byte characters
// (accented Spanish text) into invalid UTF-8 shown as garbage in the preview.
func TestLoadReportSummaryTruncatesByRune(t *testing.T) {
	root := t.TempDir()
	long := strings.Repeat("é", 200)
	writeFiles(t, root, map[string]string{"r.md": "**TL;DR:** " + long + "\n"})
	_, tldr, _, _ := LoadReportSummary(root, "r.md")
	if !utf8.ValidString(tldr) {
		t.Fatalf("truncated TL;DR is not valid UTF-8: %q", tldr)
	}
	if utf8.RuneCountInString(tldr) != 120 || !strings.HasSuffix(tldr, "...") {
		t.Fatalf("truncated TL;DR has %d runes: %q", utf8.RuneCountInString(tldr), tldr)
	}
}

func TestCleanTableCell(t *testing.T) {
	if got := cleanTableCell("  value | | "); got != "value" {
		t.Fatalf("cleanTableCell = %q", got)
	}
}

// Regression: the status was rewritten with strings.Replace on the whole row,
// so the first occurrence anywhere won — "Applied Materials" in the company
// column became "Interview Materials" while the status stayed "Applied".
func TestUpdateApplicationStatusRewritesOnlyTheStatusColumn(t *testing.T) {
	root := t.TempDir()
	tracker := header +
		"| 1 | 2026-04-01 | Applied Materials | Process Engineer | 4.4/5 | Applied | ✅ | [001](reports/001.md) | Applied via referral |\n" +
		"| 2 | 2026-04-02 | Other Co | Engineer | 4.0/5 | Applied | ❌ | [002](reports/002.md) | |\n"
	writeFiles(t, root, map[string]string{"data/applications.md": tracker})

	app := model.CareerApplication{Number: 1, ReportNumber: "001", Status: "Applied", Company: "Applied Materials"}
	if err := UpdateApplicationStatus(root, app, "Interview"); err != nil {
		t.Fatal(err)
	}
	content, _ := os.ReadFile(filepath.Join(root, "data/applications.md"))
	text := string(content)
	if !strings.Contains(text, "| 1 | 2026-04-01 | Applied Materials | Process Engineer | 4.4/5 | Interview | ✅ | [001](reports/001.md) | Applied via referral |") {
		t.Fatalf("row 1 not updated in the status column only:\n%s", text)
	}
	if !strings.Contains(text, "| Other Co | Engineer | 4.0/5 | Applied |") {
		t.Fatalf("row 2 must be unchanged:\n%s", text)
	}
	parsed := byCompany(ParseApplications(root))
	if parsed["Applied Materials"].Status != "Interview" || parsed["Other Co"].Status != "Applied" {
		t.Fatalf("parsed back: %+v", parsed)
	}
}

func TestUpdateApplicationStatusMatchesReportColumnNumberAndTabRows(t *testing.T) {
	root := t.TempDir()
	tracker := header +
		"| 1 | 2026-04-01 | Notes Co | Engineer | 4/5 | Evaluated | ❌ | - | see [002] in notes |\n" +
		"| 2 | 2026-04-02 | Report Co | Engineer | 4/5 | Evaluated | ❌ | [002](reports/002.md) | |\n" +
		"| 3 | 2026-04-03 | NoReport Co | Engineer | 4/5 |  | ❌ | - | |\n" +
		"| 4\t2026-04-04\tTab Co\tAnalyst\t3.5/5\tEvaluated\t❌\t[004](reports/004.md)\t\n"
	writeFiles(t, root, map[string]string{"applications.md": tracker})

	// The [002] text in row 1 notes is not the report link; row 2 is.
	if err := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "002", Status: "Evaluated"}, "Applied"); err != nil {
		t.Fatal(err)
	}
	// No report: matched by tracker number; an empty status cell gets padded.
	if err := UpdateApplicationStatus(root, model.CareerApplication{Number: 3}, "SKIP"); err != nil {
		t.Fatal(err)
	}
	// Mixed tab format.
	if err := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "004", Status: "Evaluated"}, "Offer"); err != nil {
		t.Fatal(err)
	}
	got := byCompany(ParseApplications(root))
	if got["Notes Co"].Status != "Evaluated" || got["Report Co"].Status != "Applied" || got["NoReport Co"].Status != "SKIP" || got["Tab Co"].Status != "Offer" {
		t.Fatalf("statuses after update: notes=%q report=%q noreport=%q tab=%q", got["Notes Co"].Status, got["Report Co"].Status, got["NoReport Co"].Status, got["Tab Co"].Status)
	}

	if err := UpdateApplicationStatus(root, model.CareerApplication{ReportNumber: "999"}, "Offer"); err == nil || !strings.Contains(err.Error(), "report 999") {
		t.Fatalf("unknown report error = %v", err)
	}
	if err := UpdateApplicationStatus(root, model.CareerApplication{Number: 42}, "Offer"); err == nil || !strings.Contains(err.Error(), "#42") {
		t.Fatalf("unknown number error = %v", err)
	}
	if err := UpdateApplicationStatus(root, model.CareerApplication{}, "Offer"); err == nil {
		t.Fatal("an application with neither report nor number must not match a row")
	}
	if err := UpdateApplicationStatus(t.TempDir(), model.CareerApplication{ReportNumber: "1"}, "Offer"); err == nil {
		t.Fatal("missing tracker must return an error")
	}
}

func TestReplaceStatusInLineRejectsShortRows(t *testing.T) {
	if _, ok := replaceStatusInLine("| a | b |", "X"); ok {
		t.Fatal("short pipe row must not be rewritten")
	}
	if _, ok := replaceStatusInLine("| a\tb", "X"); ok {
		t.Fatal("short tab row must not be rewritten")
	}
	if _, ok := replaceStatusInLine("no pipes", "X"); ok {
		t.Fatal("non-table line must not be rewritten")
	}
	if _, ok := splitTrackerRow("|---|---|"); ok {
		t.Fatal("separator is not a data row")
	}
}
