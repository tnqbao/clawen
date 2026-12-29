package agentcli

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
)

const maxModelCacheBytes = 2 << 20

type ModelChoice struct {
	ID            string   `json:"id"`
	Label         string   `json:"label"`
	Efforts       []string `json:"efforts"`
	DefaultEffort string   `json:"defaultEffort"`
	Availability  string   `json:"availability"`
}

type ModelCapabilities struct {
	Provider      ProviderID    `json:"provider"`
	Source        string        `json:"source"`
	Models        []ModelChoice `json:"models"`
	FastSupported bool          `json:"fastSupported"`
	FastReason    string        `json:"fastReason"`
}

var modelIDPattern = regexp.MustCompile(`^[a-z][a-z0-9.-]{0,79}$`)
var modelLabelPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 .-]{0,79}$`)
var safeEfforts = []string{"low", "medium", "high", "xhigh", "max"}

var ErrModelOptions = fmt.Errorf("%w: model or effort is not listed for this provider", ErrInvalidRequest)

func DefaultModelCapabilities(provider ProviderID) ModelCapabilities {
	return ModelCapabilities{
		Provider: provider, Source: "default-only", Models: []ModelChoice{},
		FastReason: "Fast mode is not verified for this provider's complete chat lifecycle.",
	}
}

// ModelCapabilities never calls a model. The only Codex file read is its
// dedicated model catalog, not settings, identity, tokens or session logs.
func (r *Registry) ModelCapabilities(provider ProviderID) ModelCapabilities {
	result := DefaultModelCapabilities(provider)
	switch provider {
	case Codex:
		result.FastReason = "Codex Fast is not verified on resumed chats; the local CLI exposes the tier on new chats only."
		models := localCodexModels()
		if len(models) > 0 {
			result.Source, result.Models = "local-cache", models
		}
	case Claude:
		// Official CLI/model docs describe family aliases. Account restrictions,
		// older binaries and gateway mappings can change what actually resolves.
		result.Source = "documented"
		for _, alias := range []string{"sonnet", "opus", "haiku"} {
			efforts := []string{}
			if alias != "haiku" {
				efforts = []string{"low", "medium", "high"}
			}
			label := map[string]string{"sonnet": "Sonnet", "opus": "Opus", "haiku": "Haiku"}[alias]
			result.Models = append(result.Models, ModelChoice{
				ID: alias, Label: label, Efforts: efforts, Availability: "unknown",
			})
		}
	}
	return result
}

func localCodexModels() []ModelChoice {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return nil
	}
	dir := filepath.Join(home, ".codex")
	// Do not read arbitrary environment-selected files. If Codex uses a
	// different catalog root, leave model availability unknown.
	if configured, ok := os.LookupEnv("CODEX_HOME"); ok && configured != "" && filepath.Clean(configured) != dir {
		return nil
	}
	if info, err := os.Lstat(dir); err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil
	}
	return readCodexModels(filepath.Join(dir, "models_cache.json"))
}

func readCodexModels(path string) []ModelChoice {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxModelCacheBytes {
		return nil
	}
	file, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) || !opened.Mode().IsRegular() {
		return nil
	}
	data, err := io.ReadAll(io.LimitReader(file, maxModelCacheBytes+1))
	if err != nil || len(data) > maxModelCacheBytes {
		return nil
	}
	return decodeCodexModels(data)
}

func decodeCodexModels(data []byte) []ModelChoice {
	// The unrelated identity and other metadata are ignored by design.
	var catalog struct {
		Models []struct {
			ID            string `json:"slug"`
			Label         string `json:"display_name"`
			Visibility    string `json:"visibility"`
			Supported     bool   `json:"supported_in_api"`
			DefaultEffort string `json:"default_reasoning_level"`
			Levels        []struct {
				Effort string `json:"effort"`
			} `json:"supported_reasoning_levels"`
		} `json:"models"`
	}
	if json.Unmarshal(data, &catalog) != nil {
		return nil
	}

	models := make([]ModelChoice, 0)
	saved := make(map[string]bool)
	for _, entry := range catalog.Models {
		if entry.Visibility != "list" || !entry.Supported || !modelIDPattern.MatchString(entry.ID) || saved[entry.ID] {
			continue
		}

		choice := ModelChoice{ID: entry.ID, Label: entry.ID, Efforts: []string{}, Availability: "catalog-listed"}
		if modelLabelPattern.MatchString(entry.Label) {
			choice.Label = entry.Label
		}
		for _, effort := range safeEfforts {
			if slices.ContainsFunc(entry.Levels, func(level struct {
				Effort string `json:"effort"`
			}) bool { return level.Effort == effort }) {
				choice.Efforts = append(choice.Efforts, effort)
			}
		}
		if slices.Contains(choice.Efforts, entry.DefaultEffort) {
			choice.DefaultEffort = entry.DefaultEffort
		}

		models = append(models, choice)
		saved[entry.ID] = true
		if len(models) >= 64 {
			break
		}
	}
	return models
}

func (c ModelCapabilities) Allows(model, effort string) bool {
	if model == "" {
		return effort == ""
	}
	for _, entry := range c.Models {
		if entry.ID == model {
			return effort == "" || slices.Contains(entry.Efforts, effort)
		}
	}
	return false
}

func appendModelArgs(args []string, req Request) []string {
	if req.Model != "" {
		args = append(args, "--model", req.Model)
	}
	if req.Effort != "" {
		args = append(args, "--effort", req.Effort)
	}
	return args
}
