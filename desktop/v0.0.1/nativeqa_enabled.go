//go:build nativeqa && linux

package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"strings"

	"github.com/wailsapp/wails/v2/pkg/logger"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/runtime"
)

//go:embed qa/native-probe.js
var nativeProbe string

//go:embed qa/native-shortcut-probe.js
var nativeShortcutProbe string

func configureNativeQA(app *options.App, native *Runtime) {
	root := os.Getenv("CLAWEN_NATIVE_QA_ROOT")
	if !filepath.IsAbs(root) || filepath.Dir(root) != "/tmp" ||
		!strings.HasPrefix(filepath.Base(root), "clawen-nativeqa-") ||
		!strings.HasPrefix(os.Getenv("PATH"), filepath.Join(root, "bin")+string(os.PathListSeparator)) ||
		os.Getenv("HOME") != filepath.Join(root, "home") ||
		os.Getenv("XDG_DATA_HOME") != filepath.Join(root, "data") ||
		os.Getenv("XDG_CONFIG_HOME") != filepath.Join(root, "config") ||
		os.Getenv("XDG_CACHE_HOME") != filepath.Join(root, "cache") {
		log.Fatal("native QA requires isolated fixture directories")
	}

	phase := os.Getenv("CLAWEN_NATIVE_QA_PHASE")
	if phase != "first" && phase != "restart" && phase != "terminal-input" && phase != "team-first" && phase != "team-restart" && phase != "shortcut" {
		log.Fatal("native QA requires a known test phase")
	}

	workspace := filepath.Join(root, "workspace")
	if _, err := os.Stat(filepath.Join(workspace, ".clawen-native-qa")); err != nil {
		log.Fatal("native QA fixture workspace marker missing")
	}

	realPicker := os.Getenv("CLAWEN_NATIVE_QA_REAL_PICKER") == "1"
	fixture, err := json.Marshal(map[string]any{
		"root": root, "workspace": workspace, "phase": phase, "realPicker": realPicker,
	})
	if err != nil {
		log.Fatal(err)
	}

	priorStartup := app.OnStartup
	app.OnStartup = func(ctx context.Context) {
		priorStartup(ctx)
		if !realPicker {
			native.mu.Lock()
			if native.pickedWorkspaces == nil {
				native.mu.Unlock()
				log.Fatal("native QA runtime startup failed")
			}
			native.pickedWorkspaces[workspace] = struct{}{}
			native.mu.Unlock()
		}
	}

	prior := app.OnDomReady
	app.Title = "Clawen | Native QA fixture"
	app.Linux.ProgramName = "clawen-nativeqa"
	app.SingleInstanceLock = nil // appdata still takes its private SQLite lock
	app.LogLevelProduction = logger.INFO
	app.OnDomReady = func(ctx context.Context) {
		if prior != nil {
			prior(ctx)
		}

		probe := nativeProbe
		if phase == "shortcut" {
			probe = nativeShortcutProbe
		}
		runtime.WindowExecJS(ctx, "window.__clawenNativeQA = "+string(fixture)+";\n"+probe)
	}
}
