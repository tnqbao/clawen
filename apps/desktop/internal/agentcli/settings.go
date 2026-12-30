package agentcli

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
)

const (
	settingsVersion  = 1
	maxSettingsBytes = 64 << 10
)

type ProviderSource string

const (
	SourcePath       ProviderSource = "path"
	SourceCustom     ProviderSource = "custom"
	SourceDesktopApp ProviderSource = "desktop-app"
)

var (
	ErrProviderDisabled = errors.New("agent provider is disabled")
	ErrProviderSettings = errors.New("could not read or save local provider settings")
	ErrExecutable       = errors.New("choose the supported provider executable")
)

type ProviderConfig struct {
	ID             ProviderID `json:"id"`
	Enabled        bool       `json:"enabled"`
	ExecutablePath string     `json:"executablePath"`
}

type ProviderSetting struct {
	ProviderConfig
	Name       string         `json:"name"`
	Installed  bool           `json:"installed"`
	Source     ProviderSource `json:"source"`
	AuthStatus AuthStatus     `json:"authStatus"`
}

type settingsFile struct {
	Version   int              `json:"version"`
	Providers []ProviderConfig `json:"providers"`
}

// OpenRegistry retains the normal PATH defaults for providers that have
// never been configured. The caller holds the application's data-directory lock.
func OpenRegistry(path string) (*Registry, error) {
	if !filepath.IsAbs(path) {
		return nil, ErrProviderSettings
	}

	r := NewRegistry()
	r.settingsPath = path

	if err := r.load(); err != nil {
		return nil, err
	}

	return r, nil
}

func (r *Registry) load() error {
	info, err := os.Lstat(r.settingsPath)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}

	if err != nil || !info.Mode().IsRegular() || info.Size() > maxSettingsBytes {
		return ErrProviderSettings
	}

	if runtime.GOOS != "windows" && info.Mode().Perm() != 0600 {
		return ErrProviderSettings
	}

	file, err := os.Open(r.settingsPath)
	if err != nil {
		return ErrProviderSettings
	}
	defer file.Close()

	decoder := json.NewDecoder(io.LimitReader(file, maxSettingsBytes+1))
	decoder.DisallowUnknownFields()

	var saved settingsFile
	if err := decoder.Decode(&saved); err != nil || saved.Version != settingsVersion {
		return ErrProviderSettings
	}

	var tail any
	if decoder.Decode(&tail) != io.EOF {
		return ErrProviderSettings
	}

	for _, config := range saved.Providers {
		if _, err := r.find(config.ID); err != nil {
			return ErrProviderSettings
		}

		if _, exists := r.settings[config.ID]; exists {
			return ErrProviderSettings
		}

		if config.ExecutablePath != "" && !filepath.IsAbs(config.ExecutablePath) {
			return ErrProviderSettings
		}

		// A removed installation is still a valid saved preference. Its
		// file type, name and executable permissions are rechecked on use.
		r.settings[config.ID] = config
	}

	return nil
}

func (r *Registry) config(id ProviderID) ProviderConfig {
	config, exists := r.settings[id]
	if !exists {
		return ProviderConfig{ID: id, Enabled: true}
	}

	return config
}

func (r *Registry) resolve(a adapter, config ProviderConfig) (launchSpec, error) {
	if config.ExecutablePath != "" {
		path, err := validateExecutable(a.provider(), config.ExecutablePath)
		if err != nil || path != config.ExecutablePath {
			return launchSpec{}, ErrProviderNotInstalled
		}

		spec, err := resolveLauncher(a.provider(), path)
		spec.source = SourceCustom
		return spec, err
	}

	path, err := r.lookPath(a.provider().Executable)
	if err == nil && filepath.IsAbs(path) {
		// Preserve the existing PATH launcher mechanism, including npm.
		spec, err := resolveLauncher(a.provider(), filepath.Clean(path))
		if err == nil {
			spec.source = SourcePath
			return spec, nil
		}
	}

	// An explicitly chosen path remains authoritative, even when broken.
	// Only automatic discovery falls back to an official installed desktop CLI.
	path, err = r.lookupPackage(a.provider().ID)
	if err != nil || !filepath.IsAbs(path) {
		return launchSpec{}, ErrProviderNotInstalled
	}

	spec, err := resolveLauncher(a.provider(), path)
	spec.source = SourceDesktopApp
	return spec, err
}

func (r *Registry) setting(a adapter, config ProviderConfig) ProviderSetting {
	result := ProviderSetting{
		ProviderConfig: config,
		Name:           a.provider().Name,
		Source:         SourceCustom,
	}

	if config.ExecutablePath == "" {
		result.Source = SourcePath
	}

	launcher, err := r.resolve(a, config)
	result.Installed = err == nil
	result.AuthStatus = r.authStatus(config, launcher, result.Installed)

	if config.ExecutablePath == "" {
		result.ExecutablePath = launcher.path
		if result.Installed {
			result.Source = launcher.source
		}
	}

	return result
}

func (r *Registry) ListSettings() []ProviderSetting {
	r.mu.RLock()
	defer r.mu.RUnlock()

	result := make([]ProviderSetting, 0, len(r.adapters))
	for _, a := range r.adapters {
		result = append(result, r.setting(a, r.config(a.provider().ID)))
	}

	return result
}

func (r *Registry) ConfiguredPath(id ProviderID) (string, error) {
	if _, err := r.find(id); err != nil {
		return "", err
	}

	r.mu.RLock()
	defer r.mu.RUnlock()

	return r.config(id).ExecutablePath, nil
}

func (r *Registry) ValidateExecutable(id ProviderID, path string) (string, error) {
	a, err := r.find(id)
	if err != nil {
		return "", err
	}

	return validateExecutable(a.provider(), path)
}

func (r *Registry) Configure(config ProviderConfig) (ProviderSetting, error) {
	a, err := r.find(config.ID)
	if err != nil {
		return ProviderSetting{}, err
	}

	r.mu.Lock()
	defer r.mu.Unlock()

	// Allow the user to disable or reset a saved installation even after
	// the executable has been removed; new selections must be valid.
	current := r.config(config.ID)
	if config.ExecutablePath != "" && config.ExecutablePath != current.ExecutablePath {
		canonical, err := validateExecutable(a.provider(), config.ExecutablePath)
		if err != nil {
			return ProviderSetting{}, err
		}

		config.ExecutablePath = canonical
	}

	if err := r.save(config); err != nil {
		return ProviderSetting{}, err
	}

	r.settings[config.ID] = config
	if config != current {
		r.authChecks[config.ID]++
		delete(r.auth, config.ID)
	}

	return r.setting(a, config), nil
}

func (r *Registry) save(updated ProviderConfig) error {
	if r.settingsPath == "" {
		return nil
	}

	saved := settingsFile{Version: settingsVersion, Providers: make([]ProviderConfig, 0, len(r.adapters))}
	for _, a := range r.adapters {
		id := a.provider().ID

		if id == updated.ID {
			saved.Providers = append(saved.Providers, updated)
			continue
		}

		if config, exists := r.settings[id]; exists {
			saved.Providers = append(saved.Providers, config)
		}
	}

	info, err := os.Lstat(r.settingsPath)
	if err == nil && !info.Mode().IsRegular() {
		return ErrProviderSettings
	}

	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return ErrProviderSettings
	}

	if err := writeSettings(r.settingsPath, saved); err != nil {
		return ErrProviderSettings
	}

	return nil
}

func writeSettings(path string, saved settingsFile) error {
	file, err := os.CreateTemp(filepath.Dir(path), ".providers-*")
	if err != nil {
		return err
	}

	defer os.Remove(file.Name())
	defer file.Close()

	encoder := json.NewEncoder(file)
	encoder.SetIndent("", "  ")

	if err := encoder.Encode(saved); err != nil {
		return err
	}

	if err := file.Sync(); err != nil {
		return err
	}

	if err := file.Close(); err != nil {
		return err
	}

	return os.Rename(file.Name(), path)
}
