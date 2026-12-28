package main

import (
	"context"
	"embed"
	"fmt"
	"io/fs"
	"log"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/linux"
)

//go:embed all:frontend
var frontend embed.FS

//go:embed frontend/icon.png
var appIcon []byte

// Preview exposes only local UI readiness. There is no agent engine,
// shell access, API key storage, or network service in version 0.0.1.
type Preview struct{}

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

func main() {
	assets, err := fs.Sub(frontend, "frontend")
	if err != nil {
		log.Fatal(err)
	}
	preview := &Preview{}
	if err = wails.Run(&options.App{
		Title: "Clawen",
		Width: 1440, Height: 850, MinWidth: 940, MinHeight: 640,
		BackgroundColour: options.NewRGB(248, 249, 250),
		AssetServer:      &assetserver.Options{Assets: assets},
		OnDomReady:       func(_ context.Context) { log.Print("Clawen 0.0.1 desktop UI loaded") },
		Bind:             []interface{}{preview},
		Linux:            &linux.Options{ProgramName: "clawen", Icon: appIcon, WebviewGpuPolicy: linux.WebviewGpuPolicyOnDemand},
	}); err != nil {
		log.Fatal(fmt.Errorf("launch Clawen: %w", err))
	}
}
