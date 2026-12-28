package main

import (
	"image/png"
	"log"
	"os"

	"github.com/tc-hib/winres"
	"github.com/tc-hib/winres/version"
)

func main() {
	if len(os.Args) != 5 {
		log.Fatal("usage: winres <icon.png> <icon.ico> <windows_amd64.syso> <product-version>")
	}
	f, err := os.Open(os.Args[1])
	if err != nil {
		log.Fatal(err)
	}
	img, err := png.Decode(f)
	f.Close()
	if err != nil {
		log.Fatal(err)
	}
	icon, err := winres.NewIconFromResizedImage(img, []int{16, 24, 32, 48, 64, 128, 256})
	if err != nil {
		log.Fatal(err)
	}
	ico, err := os.Create(os.Args[2])
	if err != nil {
		log.Fatal(err)
	}
	if err = icon.SaveICO(ico); err != nil {
		ico.Close()
		log.Fatal(err)
	}
	if err = ico.Close(); err != nil {
		log.Fatal(err)
	}
	var rs winres.ResourceSet
	// Wails loads its window icon via the RT_ICON (3) group resource ID.
	if err = rs.SetIcon(winres.RT_ICON, icon); err != nil {
		log.Fatal(err)
	}
	info := version.Info{}
	for key, value := range map[string]string{
		version.CompanyName:      "Gauas",
		version.ProductName:      "Clawen",
		version.FileDescription:  "Clawen local AI agent workspace",
		version.OriginalFilename: "Clawen.exe",
	} {
		if err := info.Set(version.LangDefault, key, value); err != nil {
			log.Fatal(err)
		}
	}

	info.SetFileVersion(os.Args[4])
	info.SetProductVersion(os.Args[4])
	rs.SetVersionInfo(info)

	out, err := os.Create(os.Args[3])
	if err != nil {
		log.Fatal(err)
	}
	if err = rs.WriteObject(out, winres.ArchAMD64); err != nil {
		out.Close()
		log.Fatal(err)
	}
	if err = out.Close(); err != nil {
		log.Fatal(err)
	}
}
