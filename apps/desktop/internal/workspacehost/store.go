package workspacehost

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sort"
)

const (
	storeVersion  = 1
	maxStoreBytes = 128 << 10
	maxProfiles   = 64
)

type document struct {
	Version  int       `json:"version"`
	Profiles []Profile `json:"profiles"`
}

// Store is used under the surrounding app's exclusive data-directory lock.
// The caller serializes its short read/write operations.
type Store struct {
	path     string
	profiles map[string]Profile
}

func Open(path string) (*Store, error) {
	if !filepath.IsAbs(path) {
		return nil, ErrStore
	}
	s := &Store{path: path, profiles: make(map[string]Profile)}
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxStoreBytes ||
		(runtime.GOOS != "windows" && info.Mode().Perm() != 0600) {
		return nil, ErrStore
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, ErrStore
	}
	defer f.Close()
	decoder := json.NewDecoder(io.LimitReader(f, maxStoreBytes+1))
	decoder.DisallowUnknownFields()
	var state document
	if err := decoder.Decode(&state); err != nil || state.Version != storeVersion || len(state.Profiles) > maxProfiles {
		return nil, ErrStore
	}
	var tail any
	if decoder.Decode(&tail) != io.EOF {
		return nil, ErrStore
	}
	for _, p := range state.Profiles {
		if p.ID == "" || validate(p) != nil {
			return nil, ErrStore
		}
		if _, exists := s.profiles[p.ID]; exists {
			return nil, ErrStore
		}
		s.profiles[p.ID] = p
	}
	return s, nil
}

func (s *Store) List() []Host {
	return s.list(executableAvailable)
}

func (s *Store) list(isAvailable func(Kind) bool) []Host {
	hosts := []Host{builtIn()}
	available := make(map[Kind]bool)

	for _, profile := range s.sorted() {
		canTest, checked := available[profile.Kind]
		if !checked {
			canTest = isAvailable(profile.Kind)
			available[profile.Kind] = canTest
		}

		hosts = append(hosts, Host{Profile: profile, CanTest: canTest})
	}
	return hosts
}

func (s *Store) Get(id string) (Profile, error) {
	p, exists := s.profiles[id]
	if !exists {
		return Profile{}, ErrNotFound
	}
	return p, nil
}

func (s *Store) Save(p Profile) (Host, error) {
	if p.ID == LocalID {
		return Host{}, ErrLocal
	}
	if !safeRemoteProfilePath(p) {
		return Host{}, ErrProfile
	}
	if err := validate(p); err != nil {
		return Host{}, err
	}
	if p.ID == "" {
		if len(s.profiles) >= maxProfiles {
			return Host{}, ErrLimit
		}
		var b [16]byte
		if _, err := rand.Read(b[:]); err != nil {
			return Host{}, ErrStore
		}
		p.ID = hex.EncodeToString(b[:])
		if _, exists := s.profiles[p.ID]; exists {
			return Host{}, ErrStore
		}
	} else if _, exists := s.profiles[p.ID]; !exists {
		return Host{}, ErrNotFound
	}
	previous, existed := s.profiles[p.ID]
	s.profiles[p.ID] = p
	if err := s.persist(); err != nil {
		if existed {
			s.profiles[p.ID] = previous
		} else {
			delete(s.profiles, p.ID)
		}
		return Host{}, err
	}
	return Host{Profile: p, CanTest: executableAvailable(p.Kind)}, nil
}

func (s *Store) Delete(id string) error {
	if id == LocalID {
		return ErrLocal
	}
	previous, err := s.Get(id)
	if err != nil {
		return err
	}
	delete(s.profiles, id)
	if err := s.persist(); err != nil {
		s.profiles[id] = previous
		return err
	}
	return nil
}

func (s *Store) sorted() []Profile {
	profiles := make([]Profile, 0, len(s.profiles))
	for _, p := range s.profiles {
		profiles = append(profiles, p)
	}
	sort.Slice(profiles, func(i, j int) bool {
		if profiles[i].Name == profiles[j].Name {
			return profiles[i].ID < profiles[j].ID
		}
		return profiles[i].Name < profiles[j].Name
	})
	return profiles
}

func (s *Store) persist() error {
	data, err := json.MarshalIndent(document{Version: storeVersion, Profiles: s.sorted()}, "", "  ")
	if err != nil || len(data) > maxStoreBytes {
		return ErrStore
	}
	file, err := os.CreateTemp(filepath.Dir(s.path), ".workspace-hosts-*")
	if err != nil {
		return ErrStore
	}
	defer os.Remove(file.Name())
	if err := file.Chmod(0600); err != nil {
		file.Close()
		return ErrStore
	}
	_, writeErr := file.Write(data)
	syncErr := file.Sync()
	closeErr := file.Close()
	if writeErr != nil || syncErr != nil || closeErr != nil {
		return ErrStore
	}
	if err := os.Rename(file.Name(), s.path); err != nil {
		return ErrStore
	}
	return nil
}
