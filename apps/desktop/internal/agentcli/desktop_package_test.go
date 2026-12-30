package agentcli

import (
	"os"
	"os/exec"
	"testing"
)

func TestAutomaticProviderPackageFallback(t *testing.T) {
	registry := newTestRegistry()
	packaged := nativeFixture(t, Codex)
	onPath := nativeFixture(t, Codex)
	custom := nativeFixture(t, Codex)

	registry.lookPath = func(string) (string, error) { return "", exec.ErrNotFound }
	var packageLookups int
	registry.lookupPackage = func(id ProviderID) (string, error) {
		if id != Codex {
			return "", exec.ErrNotFound
		}

		packageLookups++
		return packaged, nil
	}

	codex, _ := registry.find(Codex)
	config := ProviderConfig{ID: Codex, Enabled: true}
	setting := registry.setting(codex, config)
	if !setting.Installed || setting.Source != SourceDesktopApp || setting.ExecutablePath != packaged || setting.AuthStatus != AuthNotChecked {
		t.Fatalf("unexpected packaged setting: %+v", setting)
	}

	registry.lookPath = func(string) (string, error) { return onPath, nil }
	setting = registry.setting(codex, config)
	if !setting.Installed || setting.Source != SourcePath || setting.ExecutablePath != onPath || packageLookups != 1 {
		t.Fatalf("PATH did not win: %+v", setting)
	}

	config.ExecutablePath = custom
	setting = registry.setting(codex, config)
	if !setting.Installed || setting.Source != SourceCustom || setting.ExecutablePath != custom || packageLookups != 1 {
		t.Fatalf("explicit selection did not win: %+v", setting)
	}

	if err := os.Remove(custom); err != nil {
		t.Fatal(err)
	}

	setting = registry.setting(codex, config)
	if setting.Installed || setting.Source != SourceCustom || packageLookups != 1 {
		t.Fatalf("missing explicit selection must not silently fall back: %+v", setting)
	}
}
