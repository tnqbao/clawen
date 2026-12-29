package agentcli

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

const syntheticCatalog = `{
  "identity":{"ignored":"opaque"},
  "models":[
    {"slug":"gpt-test","display_name":"GPT Test","visibility":"list","supported_in_api":true,"default_reasoning_level":"high","supported_reasoning_levels":[{"effort":"high"},{"effort":"ultra"},{"effort":"persistent"},{"effort":"low"},{"effort":"high"},{"effort":"--bad"}]},
    {"slug":"gpt-test","display_name":"duplicate","visibility":"list","supported_in_api":true},
    {"slug":"hidden","visibility":"hide","supported_in_api":true},
    {"slug":"unsupported","visibility":"list","supported_in_api":false},
    {"slug":"--config","visibility":"list","supported_in_api":true},
    {"slug":"bad name","visibility":"list","supported_in_api":true}
  ]}`

func TestModelCacheFiltersUntrustedMetadata(t *testing.T) {
	choices := decodeCodexModels([]byte(syntheticCatalog))
	if len(choices) != 1 {
		t.Fatalf("unexpected choices: %+v", choices)
	}
	choice := choices[0]
	if choice.ID != "gpt-test" || choice.Label != "GPT Test" || choice.Availability != "catalog-listed" ||
		choice.DefaultEffort != "high" || !slices.Equal(choice.Efforts, []string{"low", "high"}) {
		t.Fatalf("unexpected normalized choice: %+v", choice)
	}
	caps := ModelCapabilities{Models: choices}
	for _, pair := range [][2]string{{"", ""}, {"gpt-test", ""}, {"gpt-test", "low"}, {"gpt-test", "high"}} {
		if !caps.Allows(pair[0], pair[1]) {
			t.Fatalf("expected allowed: %v", pair)
		}
	}
	for _, pair := range [][2]string{{"", "high"}, {"gpt-test", "ultra"}, {"gpt-test", "persistent"}, {"gpt-test", "medium"}, {"--config", "high"}, {"hidden", ""}} {
		if caps.Allows(pair[0], pair[1]) {
			t.Fatalf("unexpected allowed: %v", pair)
		}
	}
}

func TestModelCacheBoundedAndRegular(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "models.json")
	if err := os.WriteFile(path, []byte(syntheticCatalog), 0600); err != nil {
		t.Fatal(err)
	}
	if len(readCodexModels(path)) != 1 {
		t.Fatal("valid fixture rejected")
	}
	for _, input := range []string{dir, filepath.Join(dir, "missing")} {
		if len(readCodexModels(input)) != 0 {
			t.Fatal("unexpected catalog from non-file")
		}
	}
	alias := filepath.Join(dir, "alias")
	if err := os.Symlink(path, alias); err == nil && len(readCodexModels(alias)) != 0 {
		t.Fatal("symlink read")
	}
	if err := os.Truncate(path, maxModelCacheBytes+1); err != nil {
		t.Fatal(err)
	}
	if len(readCodexModels(path)) != 0 {
		t.Fatal("oversize catalog read")
	}
}

func TestClaudeModelAliasesAreDocumentedNotVerified(t *testing.T) {
	caps := newTestRegistry().ModelCapabilities(Claude)
	if caps.Source != "documented" || caps.FastSupported || len(caps.Models) != 3 {
		t.Fatalf("unexpected capability definition: %+v", caps)
	}
	for _, choice := range caps.Models {
		if choice.Availability != "unknown" || choice.DefaultEffort != "" {
			t.Fatalf("invented availability or default: %+v", choice)
		}
	}
	if caps.Allows("haiku", "high") || caps.Allows("opus", "ultra") || !caps.Allows("sonnet", "medium") {
		t.Fatal("unsafe or missing documented option")
	}
}

func TestModelFlagsPreserveReadOnlyAndResumeOrder(t *testing.T) {
	session := "550e8400-e29b-41d4-a716-446655440000"
	for _, sid := range []string{"", session} {
		codex := (codexAdapter{}).args(Request{Model: "gpt-test", Effort: "high", SessionID: sid})
		model, effort := slices.Index(codex, "--model"), slices.Index(codex, "--effort")
		if model < 0 || effort < 0 || codex[model+1] != "gpt-test" || codex[effort+1] != "high" ||
			!slices.Contains(codex, "read-only") || slices.Contains(codex, "--service-tier") {
			t.Fatalf("unexpected codex args: %v", codex)
		}
		if sid != "" && (slices.Index(codex, "resume") > model || codex[len(codex)-2] != sid) {
			t.Fatalf("resume ordering changed: %v", codex)
		}
		claude := (claudeAdapter{}).args(Request{Model: "sonnet", Effort: "medium", SessionID: sid})
		if !slices.Contains(claude, "--restricted") || !slices.Contains(claude, "Read,Grep,Glob") ||
			!slices.Contains(claude, "sonnet") || !slices.Contains(claude, "medium") {
			t.Fatalf("unexpected claude args: %v", claude)
		}
	}
	for _, args := range [][]string{(codexAdapter{}).args(Request{}), (claudeAdapter{}).args(Request{})} {
		if slices.Contains(args, "--model") || slices.Contains(args, "--effort") {
			t.Fatal("provider default must not emit options")
		}
	}
}
