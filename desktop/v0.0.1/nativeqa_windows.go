//go:build nativeqa && windows

package main

import (
	"log"
	"os"
	"path/filepath"
	"strings"

	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
)

// Enable parallel native-window QA only in a test-tagged binary with an
// explicitly isolated, marked profile. Never share the installed app's lock
// or WebView state.
func configureNativeQA(app *options.App, _ *Runtime) {
	root := os.Getenv("CLAWEN_FRAME_QA_ROOT")
	temp := filepath.Clean(os.TempDir())

	if !filepath.IsAbs(root) ||
		!strings.EqualFold(filepath.Dir(root), temp) ||
		!strings.HasPrefix(filepath.Base(root), "clawen-frame-qa-") ||
		!strings.EqualFold(os.Getenv("CLAWEN_DATA_HOME"), filepath.Join(root, "profile")) {
		log.Fatal("Windows frame QA requires isolated fixture directories")
	}

	if _, err := os.Stat(filepath.Join(root, ".clawen-frame-qa")); err != nil {
		log.Fatal("Windows frame QA marker missing")
	}

	app.Title = "Clawen | Native Frame QA"
	app.SingleInstanceLock = nil
	app.Windows = &windows.Options{WebviewUserDataPath: filepath.Join(root, "webview")}
}
