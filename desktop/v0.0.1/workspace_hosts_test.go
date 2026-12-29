package main

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"gauas.local/clawen/internal/appdata"
	"gauas.local/clawen/internal/workspacehost"
)

func TestWorkspaceHostBindingsPreserveLocalAndSaveWithoutProbe(t *testing.T) {
	t.Setenv("CLAWEN_DATA_HOME", t.TempDir())
	data, err := appdata.Open()
	if err != nil {
		t.Fatal(err)
	}
	defer data.Close()
	r := &Runtime{data: data}
	list, err := r.ListWorkspaceHosts()
	if err != nil || len(list) != 1 || list[0].ID != "local" || !list[0].CanExecute {
		t.Fatal("local default missing")
	}
	p := workspacehost.Profile{Name: "Fixture", Kind: workspacehost.SSH, Host: "fixture.invalid", Port: 22, ProjectPath: "/work/fixture"}
	sentinel := filepath.Join(t.TempDir(), "probe-called")
	if runtime.GOOS != "windows" {
		bin := t.TempDir()
		t.Setenv("PATH", bin)
		t.Setenv("CLAWEN_QA_PROBE_SENTINEL", sentinel)
		contents := []byte("#!/bin/sh\nset -eu\nprintf called > \"$CLAWEN_QA_PROBE_SENTINEL\"\n")
		if err := os.WriteFile(filepath.Join(bin, "ssh"), contents, 0700); err != nil {
			t.Fatal(err)
		}
	}
	saved, err := r.SaveWorkspaceHost(p)
	if err != nil || saved.CanExecute {
		t.Fatal("host save failed or remote execution enabled")
	}
	if _, err := os.Stat(sentinel); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("saving profile triggered connection")
	}
	list, err = r.ListWorkspaceHosts()
	if err != nil || len(list) != 2 || list[1].ID != saved.ID {
		t.Fatal("saved host not visible through fresh store")
	}
	if runtime.GOOS != "windows" {
		result, err := r.TestWorkspaceHost(saved.ID)
		if err != nil || !result.Reachable || result.CanExecute {
			t.Fatal("explicit fixture probe failed")
		}
		if _, err := os.Stat(sentinel); err != nil {
			t.Fatal("fixture helper not called")
		}
	}
	if err := r.DeleteWorkspaceHost(saved.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := r.TestWorkspaceHost(saved.ID); !errors.Is(err, workspacehost.ErrNotFound) {
		t.Fatal("deleted host remained callable")
	}
	if _, err := os.Stat(data.DatabasePath); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("host configuration wrote chat database")
	}
}
