package agentcli

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"

	"gauas.local/clawen/internal/modeloptions"
)

const (
	maxModelCacheBytes  = 2 << 20
	maxModelChoices     = 64
	visibleCatalogEntry = "list"

	SourceDefaultOnly ModelCatalogSource = "default-only"
	SourceLocalCache  ModelCatalogSource = "local-cache"
	SourceDocumented  ModelCatalogSource = "documented"

	AvailabilityCatalogListed ModelAvailability = "catalog-listed"
	AvailabilityUnknown       ModelAvailability = "unknown"
)

type ModelCatalogSource string
type ModelAvailability string

type ModelChoice struct {
	ID            string            `json:"id"`
	Label         string            `json:"label"`
	Efforts       []string          `json:"efforts"`
	DefaultEffort string            `json:"defaultEffort"`
	Availability  ModelAvailability `json:"availability"`
}

type ModelCapabilities struct {
	Provider      ProviderID         `json:"provider"`
	Source        ModelCatalogSource `json:"source"`
	Models        []ModelChoice      `json:"models"`
	FastSupported bool               `json:"fastSupported"`
	FastReason    string             `json:"fastReason"`
}

var modelLabelPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9 .-]{0,79}$`)

var ErrModelOptions = fmt.Errorf("%w: model or effort is not listed for this provider", ErrInvalidRequest)

func DefaultModelCapabilities(provider ProviderID) ModelCapabilities {
	return ModelCapabilities{
		Provider: provider, Source: SourceDefaultOnly, Models: []ModelChoice{},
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
			result.Source, result.Models = SourceLocalCache, models
		}
	case Claude:
		// Official CLI/model docs describe family aliases. Account restrictions,
		// older binaries and gateway mappings can change what actually resolves.
		result.Source = SourceDocumented
		result.Models = documentedClaudeModels()
	}
	return result
}

func documentedClaudeModels() []ModelChoice {
	efforts := func() []string {
		return []string{modeloptions.EffortLow, modeloptions.EffortMedium, modeloptions.EffortHigh}
	}

	return []ModelChoice{
		{ID: "sonnet", Label: "Sonnet", Efforts: efforts(), Availability: AvailabilityUnknown},
		{ID: "opus", Label: "Opus", Efforts: efforts(), Availability: AvailabilityUnknown},
		{ID: "haiku", Label: "Haiku", Efforts: []string{}, Availability: AvailabilityUnknown},
	}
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

type codexCatalog struct {
	Models []codexCatalogModel `json:"models"`
}

type codexCatalogModel struct {
	ID            string        `json:"slug"`
	Label         string        `json:"display_name"`
	Visibility    string        `json:"visibility"`
	Supported     bool          `json:"supported_in_api"`
	DefaultEffort string        `json:"default_reasoning_level"`
	Levels        []codexEffort `json:"supported_reasoning_levels"`
}

type codexEffort struct {
	Effort string `json:"effort"`
}

func (entry codexCatalogModel) visible() bool {
	return entry.Visibility == visibleCatalogEntry && entry.Supported && modeloptions.ValidModelID(entry.ID)
}

func (entry codexCatalogModel) choice() ModelChoice {
	label := entry.ID
	if modelLabelPattern.MatchString(entry.Label) {
		label = entry.Label
	}

	available := make([]string, 0, len(entry.Levels))
	for _, level := range entry.Levels {
		available = append(available, level.Effort)
	}

	efforts := modeloptions.OrderedEfforts(available)
	choice := ModelChoice{ID: entry.ID, Label: label, Efforts: efforts, Availability: AvailabilityCatalogListed}
	if slices.Contains(efforts, entry.DefaultEffort) {
		choice.DefaultEffort = entry.DefaultEffort
	}

	return choice
}

func decodeCodexModels(data []byte) []ModelChoice {
	// Only the typed model metadata is decoded; all other fields are ignored.
	var catalog codexCatalog
	if json.Unmarshal(data, &catalog) != nil {
		return nil
	}

	models := make([]ModelChoice, 0, min(len(catalog.Models), maxModelChoices))
	seen := make(map[string]struct{})

	for _, entry := range catalog.Models {
		if !entry.visible() {
			continue
		}

		if _, exists := seen[entry.ID]; exists {
			continue
		}

		models = append(models, entry.choice())
		seen[entry.ID] = struct{}{}

		if len(models) == maxModelChoices {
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
