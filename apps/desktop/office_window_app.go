package main

import (
	"errors"
	"io/fs"
	"os"
	"runtime"
	"strings"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/linux"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
)

type officeAssets struct{ fs.FS }

func (s officeAssets) Open(name string) (fs.File, error) {
	if !fs.ValidPath(name) {
		return nil, fs.ErrNotExist
	}

	switch {
	case name == ".":
	case name == "index.html":
		name = "office-window.html"
	case name == "office-window.js", name == "office-window.css", name == "i18n.js", name == "theme.css",
		name == "team-office-state.js", name == "office-header.js",
		name == "translations.js", name == "locales/generated.js":
	case strings.HasPrefix(name, "office/"):
	default:
		return nil, fs.ErrNotExist
	}

	return s.FS.Open(name)
}

func runOfficeWindow(assets fs.FS) error {
	if !officeWindowHasPipe(os.Stdin) || !officeWindowHasPipe(os.Stdout) {
		return errors.New("office window must be opened from Clawen")
	}

	view := newOfficeView()
	app := &options.App{
		Title: "Clawen — Office", Width: 920, Height: 780, MinWidth: 420, MinHeight: 340,
		BackgroundColour: options.NewRGB(247, 247, 247),
		AssetServer:      &assetserver.Options{Assets: officeAssets{assets}},
		OnStartup:        view.startup,
		Bind:             []interface{}{view},
		Linux:            &linux.Options{ProgramName: "clawen-office", Icon: appIcon, WebviewGpuPolicy: linux.WebviewGpuPolicyOnDemand},
	}
	if runtime.GOOS == "windows" {
		profile, err := os.MkdirTemp("", "clawen-office-webview-")
		if err != nil {
			return errors.New("could not create a temporary office browser profile")
		}
		defer os.RemoveAll(profile)

		app.Windows = &windows.Options{WebviewUserDataPath: profile, DisableWindowIcon: false}
	}

	return wails.Run(app)
}
