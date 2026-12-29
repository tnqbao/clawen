package main

import "testing"

func TestWindowFramePolicy(t *testing.T) {
	for _, test := range []struct {
		name, platform, session, backend, display string
		want                                      bool
	}{
		{"windows", "windows", "", "", "", true},
		{"wayland-session", "linux", "wayland", "", "wayland-0", true},
		{"xwayland-session", "linux", "wayland", "x11", "", true},
		{"wayland-display", "linux", "", "", "wayland-test", true},
		{"wayland-backend", "linux", "", "wayland,x11", "", true},
		{"x11-session", "linux", "x11", "x11", "", false},
		{"isolated-xvfb", "linux", "", "x11", "", false},
		{"darwin", "darwin", "", "", "", false},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := useSystemWindowChrome(test.platform, test.session, test.backend, test.display); got != test.want {
				t.Fatalf("useSystemWindowChrome = %v, want %v", got, test.want)
			}
		})
	}
}

func TestNativeThemePreference(t *testing.T) {
	for _, test := range []struct {
		mode        string
		dark, valid bool
	}{
		{"light", false, true},
		{"dark", true, true},
		{"dracula", true, true},
		{"", false, false},
		{"system", false, false},
	} {
		dark, valid := nativeThemePreference(test.mode)
		if dark != test.dark || valid != test.valid {
			t.Errorf("nativeThemePreference(%q) = (%t, %t), want (%t, %t)",
				test.mode, dark, valid, test.dark, test.valid)
		}
	}
}
