package agentcli

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRegisteredCodexPackageMetadata(t *testing.T) {
	fullName := "OpenAI.Codex_26.1218.6710.0_x64__2p2nqsd0c76g0"
	pkg := registeredPackage{
		Name: "OpenAI.Codex", Family: codexPackageFamily, PublisherID: codexPublisherID,
		FullName: fullName, Location: filepath.Join(t.TempDir(), fullName), Signature: "Store", Status: "Ok",
	}

	want := filepath.Join(pkg.Location, "app", "resources", "codex.exe")
	if got := registeredCodexPath(pkg); got != want {
		t.Fatalf("expected bundled CLI, not GUI launcher: %q", got)
	}

	cases := map[string]func(*registeredPackage){
		"wrong family":           func(p *registeredPackage) { p.Family = "OtherPackage_2p2nqsd0c76g0" },
		"wrong publisher":        func(p *registeredPackage) { p.PublisherID = "unknown" },
		"untrusted signature":    func(p *registeredPackage) { p.Signature = "Developer" },
		"broken package":         func(p *registeredPackage) { p.Status = "Modified" },
		"relative path":          func(p *registeredPackage) { p.Location = fullName },
		"wrong location":         func(p *registeredPackage) { p.Location += "_other" },
		"wrong package identity": func(p *registeredPackage) { p.FullName = "OpenAI.Codex_malicious" },
	}

	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			bad := pkg
			mutate(&bad)
			if path := registeredCodexPath(bad); path != "" {
				t.Fatalf("invalid package accepted: %q", path)
			}
		})
	}

	if validPackagedBinary(want) {
		t.Fatal("missing bundled CLI treated as installed")
	}

	if err := os.MkdirAll(filepath.Dir(want), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(want, []byte("not a PE"), 0600); err != nil {
		t.Fatal(err)
	}
	if validPackagedBinary(want) {
		t.Fatal("invalid bundled CLI treated as installed")
	}
}

// Only enabled by an explicit manual, local Windows probe. No login or model
// execution; detect official installed package metadata and executable header.
func TestInstalledWindowsCodexPackage(t *testing.T) {
	if os.Getenv("CLAWEN_QA_INSTALLED_CODEX") != "1" {
		t.Skip("set CLAWEN_QA_INSTALLED_CODEX=1 to check local package registration")
	}

	path, err := lookupPackagedProvider(Codex)
	if err != nil || !strings.HasSuffix(strings.ToLower(filepath.ToSlash(path)), "/app/resources/codex.exe") {
		t.Fatalf("installed package CLI not found: %q, %v", path, err)
	}

	before := codexPackageCache.expires
	if !before.After(time.Now()) {
		t.Fatal("package detection was not cached")
	}
	again, err := lookupPackagedProvider(Codex)
	if err != nil || again != path || codexPackageCache.expires != before {
		t.Fatal("repeat lookup should reuse validated cache")
	}

	t.Logf("Detected official packaged CLI (%s); auth not checked", filepath.Base(path))
}
