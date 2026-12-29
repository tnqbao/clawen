package main

import (
	"context"
	"embed"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	goruntime "runtime"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/linux"
)

//go:embed all:frontend
var frontend embed.FS

//go:embed frontend/icon.png
var appIcon []byte

// Preview exposes local UI readiness and raster diagnostics.
type Preview struct {
	systemWindowChrome bool
}

// SystemWindowChrome keeps the WebView controls in sync with the actual
// native frame, including compositors which require native decorations.
func (p *Preview) SystemWindowChrome() bool {
	return p.systemWindowChrome
}

// SetWindowTheme updates process-local native decorations without changing
// desktop-wide settings or replacing the compositor-owned drag surface.
func (p *Preview) SetWindowTheme(mode string) {
	if p.systemWindowChrome {
		setNativeWindowTheme(mode)
	}
}

func (p *Preview) Ready(part string) {
	switch part {
	case "workspace", "office":
		log.Printf("CLAWEN_UI_READY %s", part)
	}
}

func (p *Preview) Raster(cssW, cssH, width, height, dpr float64) {
	if cssW > 0 && cssH > 0 && width > 0 && height > 0 {
		log.Printf("CLAWEN_RASTER css=%.0fx%.0f backing=%.0fx%.0f dpr=%.2f ratio=%.2f", cssW, cssH, width, height, dpr, width/cssW)
	}
}

const appVersion = "0.0.5"

func main() {
	assets, err := fs.Sub(frontend, "frontend")
	if err != nil {
		log.Fatal(err)
	}
	if len(os.Args) == 2 && os.Args[1] == officeChildArg {
		if err := runOfficeWindow(assets); err != nil {
			log.Fatal(err)
		}
		return
	}

	// Review builds can use a separate profile without migrating existing user history.
	if len(os.Args) == 3 && os.Args[1] == "--review-profile" {
		if !filepath.IsAbs(os.Args[2]) {
			log.Fatal("review profile path must be absolute")
		}
		if err := os.Setenv("CLAWEN_DATA_HOME", os.Args[2]); err != nil {
			log.Fatal("could not set review profile")
		}
	}
	systemChrome := useSystemWindowChrome(goruntime.GOOS, os.Getenv("XDG_SESSION_TYPE"), os.Getenv("GDK_BACKEND"), os.Getenv("WAYLAND_DISPLAY"))
	preview := &Preview{systemWindowChrome: systemChrome}
	runtime := &Runtime{}
	office := &OfficeWindow{}
	app := &options.App{
		Title: "Clawen",
		// Wayland and Windows own moving, snapping and restoring. On X11
		// the compact in-app chrome remains usable without a second bar.
		Frameless: !systemChrome,
		Width:     1440, Height: 850, MinWidth: 940, MinHeight: 640,
		BackgroundColour: options.NewRGB(248, 249, 250),
		AssetServer:      &assetserver.Options{Assets: assets},
		OnStartup: func(ctx context.Context) {
			runtime.startup(ctx)
			office.startup(ctx)
		},
		OnShutdown: func(ctx context.Context) {
			office.shutdown()
			runtime.shutdown(ctx)
		},
		OnDomReady: func(_ context.Context) { log.Printf("Clawen %s desktop UI loaded", appVersion) },
		Bind:       []interface{}{preview, runtime, office},
		SingleInstanceLock: &options.SingleInstanceLock{
			UniqueId:               "com.gauas.clawen",
			OnSecondInstanceLaunch: func(_ options.SecondInstanceData) { runtime.restoreWindow() },
		},
		Linux: &linux.Options{ProgramName: "clawen", Icon: appIcon, WebviewGpuPolicy: linux.WebviewGpuPolicyOnDemand},
	}
	configureNativeQA(app, runtime)
	if err = wails.Run(app); err != nil {
		log.Fatal(fmt.Errorf("launch Clawen: %w", err))
	}
}
