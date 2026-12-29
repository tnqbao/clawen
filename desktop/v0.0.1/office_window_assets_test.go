package main

import (
	"errors"
	"io/fs"
	"testing"
	"testing/fstest"
)

func TestOfficeAssetsExposeOnlyPresentationAndTheme(t *testing.T) {
	assets := officeAssets{fstest.MapFS{
		"office-window.html": {Data: []byte("office")},
		"theme.css":          {Data: []byte("theme")},
		"shell.js":           {Data: []byte("private shell")},
	}}

	for path, want := range map[string]string{"index.html": "office", "theme.css": "theme"} {
		got, err := fs.ReadFile(assets, path)
		if err != nil || string(got) != want {
			t.Fatalf("%s: got %q, %v", path, got, err)
		}
	}

	if _, err := assets.Open("shell.js"); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("main shell exposed to Office: %v", err)
	}
}
