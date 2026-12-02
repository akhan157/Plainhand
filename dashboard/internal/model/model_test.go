package model

import "testing"

// The model package holds plain data types. These checks pin the zero values
// the screens rely on: an empty metrics struct must be safe to render.
func TestZeroValuesAreUsable(t *testing.T) {
	var app CareerApplication
	if app.Score != 0 || app.HasPDF || app.JobURL != "" || app.PayMax != 0 {
		t.Fatalf("zero application carries data: %+v", app)
	}

	var metrics PipelineMetrics
	if metrics.ByStatus["applied"] != 0 {
		t.Fatal("reading a nil ByStatus map must return zero")
	}

	var progress ProgressMetrics
	if len(progress.FunnelStages) != 0 || len(progress.ScoreBuckets) != 0 || len(progress.WeeklyActivity) != 0 {
		t.Fatalf("zero progress metrics carry rows: %+v", progress)
	}
}

func TestProgressMetricsHoldOrderedRows(t *testing.T) {
	progress := ProgressMetrics{
		FunnelStages:   []FunnelStage{{Label: "Evaluated", Count: 4, Pct: 100}, {Label: "Applied", Count: 2, Pct: 50}},
		ScoreBuckets:   []ScoreBucket{{Label: "4.5-5.0", Count: 1}},
		WeeklyActivity: []WeekActivity{{Week: "2026-W01", Count: 3}},
		ResponseRate:   50,
	}
	if progress.FunnelStages[1].Pct != 50 || progress.ScoreBuckets[0].Count != 1 || progress.WeeklyActivity[0].Week != "2026-W01" {
		t.Fatalf("unexpected rows: %+v", progress)
	}
}
