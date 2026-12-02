package theme

import (
	"reflect"
	"testing"

	"github.com/charmbracelet/lipgloss"
)

func colors(t Theme) []lipgloss.Color {
	return []lipgloss.Color{t.Base, t.Surface, t.Overlay, t.Text, t.Subtext, t.Blue, t.Mauve, t.Green, t.Yellow, t.Sky, t.Peach, t.Red, t.Pink}
}

func TestNamedThemesUseTheirPalettes(t *testing.T) {
	mocha := NewTheme("catppuccin-mocha")
	latte := NewTheme("catppuccin-latte")

	if mocha.Base != lipgloss.Color("#1e1e2e") {
		t.Fatalf("mocha base = %q, want the Catppuccin Mocha base", mocha.Base)
	}
	if latte.Base == mocha.Base || latte.Text == mocha.Text {
		t.Fatalf("latte must differ from mocha: base %q text %q", latte.Base, latte.Text)
	}
	for name, theme := range map[string]Theme{"mocha": mocha, "latte": latte} {
		for i, c := range colors(theme) {
			if len(c) != 7 || c[0] != '#' {
				t.Errorf("%s color %d = %q, want #rrggbb", name, i, c)
			}
		}
	}
}

func TestUnknownThemeFallsBackToMocha(t *testing.T) {
	if got := NewTheme("solarized"); !reflect.DeepEqual(got, NewTheme("catppuccin-mocha")) {
		t.Fatalf("unknown theme = %+v, want mocha", got)
	}
}

func TestAutoThemePicksOneOfTheBuiltInPalettes(t *testing.T) {
	mocha, latte := NewTheme("catppuccin-mocha"), NewTheme("catppuccin-latte")
	for _, name := range []string{"auto", ""} {
		got := NewTheme(name)
		if !reflect.DeepEqual(got, mocha) && !reflect.DeepEqual(got, latte) {
			t.Fatalf("NewTheme(%q) = %+v, want mocha or latte", name, got)
		}
	}
}
