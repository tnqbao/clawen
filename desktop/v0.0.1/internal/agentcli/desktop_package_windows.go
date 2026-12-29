package agentcli

import (
	"context"
	"encoding/json"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/windows"
)

const (
	codexPackageFamily = "OpenAI.Codex_2p2nqsd0c76g0"
	codexPublisherID   = "2p2nqsd0c76g0"
	codexPackageQuery  = `$ErrorActionPreference = 'Stop'; $packages = @(Get-AppxPackage -Name 'OpenAI.Codex' -PackageTypeFilter Main | Sort-Object Version -Descending | ForEach-Object { [pscustomobject]@{Name=[string]$_.Name;Family=[string]$_.PackageFamilyName;PublisherID=[string]$_.PublisherId;FullName=[string]$_.PackageFullName;Location=[string]$_.InstallLocation;Signature=[string]$_.SignatureKind;Status=[string]$_.Status} }); ConvertTo-Json -InputObject $packages -Compress`
)

var codexFullPackageName = regexp.MustCompile(`(?i)^OpenAI\.Codex_[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+_(x64|arm64|x86)__(2p2nqsd0c76g0)$`)

type registeredPackage struct {
	Name        string
	Family      string
	PublisherID string
	FullName    string
	Location    string
	Signature   string
	Status      string
}

var codexPackageCache struct {
	sync.Mutex
	path    string
	expires time.Time
}

func lookupPackagedProvider(id ProviderID) (string, error) {
	if id != Codex {
		return "", exec.ErrNotFound
	}

	codexPackageCache.Lock()
	defer codexPackageCache.Unlock()

	if time.Now().Before(codexPackageCache.expires) {
		if codexPackageCache.path == "" {
			return "", exec.ErrNotFound
		}

		if validPackagedBinary(codexPackageCache.path) {
			return codexPackageCache.path, nil
		}
	}

	path, err := queryPackagedCodex()
	// A minor cache avoids spawning PowerShell on every chat/status refresh.
	// The selected file is still revalidated; package upgrades expire naturally.
	ttl := time.Minute
	if err != nil {
		path = ""
		ttl = 10 * time.Second
	}

	codexPackageCache.path = path
	codexPackageCache.expires = time.Now().Add(ttl)
	return path, err
}

func queryPackagedCodex() (string, error) {
	systemDir, err := windows.GetSystemDirectory()
	if err != nil || !filepath.IsAbs(systemDir) {
		return "", exec.ErrNotFound
	}

	powershell := filepath.Join(systemDir, "WindowsPowerShell", "v1.0", "powershell.exe")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// Do not use PATH, profile scripts, user arguments, or arbitrary commands.
	cmd := exec.CommandContext(ctx, powershell, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", codexPackageQuery)
	cmd.Dir = systemDir
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	cmd.WaitDelay = processWaitDelay
	var stdout, stderr authOutput
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil || stdout.truncated || stderr.truncated {
		return "", exec.ErrNotFound
	}

	var packages []registeredPackage
	if err := json.Unmarshal(stdout.Bytes(), &packages); err != nil {
		return "", exec.ErrNotFound
	}

	for _, pkg := range packages {
		path := registeredCodexPath(pkg)
		if path != "" && validPackagedBinary(path) {
			return path, nil
		}
	}

	return "", exec.ErrNotFound
}

func registeredCodexPath(pkg registeredPackage) string {
	if !strings.EqualFold(pkg.Name, "OpenAI.Codex") ||
		!strings.EqualFold(pkg.Family, codexPackageFamily) ||
		!strings.EqualFold(pkg.PublisherID, codexPublisherID) ||
		!strings.EqualFold(pkg.Signature, "Store") ||
		!strings.EqualFold(pkg.Status, "Ok") ||
		!codexFullPackageName.MatchString(pkg.FullName) ||
		!filepath.IsAbs(pkg.Location) ||
		!strings.EqualFold(filepath.Base(filepath.Clean(pkg.Location)), pkg.FullName) {
		return ""
	}

	// app/Codex.exe is the GUI. Only the bundled CLI is appropriate here.
	return filepath.Join(pkg.Location, "app", "resources", "codex.exe")
}

func validPackagedBinary(path string) bool {
	canonical, err := validateExecutable(codexAdapter{}.provider(), path)
	return err == nil && strings.EqualFold(canonical, filepath.Clean(path))
}
