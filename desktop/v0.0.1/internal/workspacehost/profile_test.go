package workspacehost

import (
	"context"
	"encoding/binary"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"
	"unicode/utf16"
)

func sshProfile() Profile {
	return Profile{Name: "Dev box", Kind: SSH, Host: "devbox.example", User: "dev_user", Port: 2222, ProjectPath: "/work/safe folder"}
}

func TestLocalMigrationAndPersistence(t *testing.T) {
	file := filepath.Join(t.TempDir(), "workspace-hosts.json")
	store, err := Open(file)
	if err != nil {
		t.Fatal(err)
	}
	hosts := store.List()
	if len(hosts) != 1 || hosts[0].ID != LocalID || !hosts[0].CanExecute || hosts[0].CanTest {
		t.Fatal("existing local-only profile not preserved")
	}
	if _, err := os.Stat(file); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("read created profile state")
	}
	saved, err := store.Save(sshProfile())
	if err != nil {
		t.Fatal(err)
	}
	if saved.ID == "" || saved.CanExecute {
		t.Fatal("remote execution incorrectly enabled")
	}
	info, err := os.Stat(file)
	if err != nil || (runtime.GOOS != "windows" && info.Mode().Perm() != 0600) {
		t.Fatal("profile store permissions")
	}
	reopened, err := Open(file)
	if err != nil {
		t.Fatal(err)
	}
	p, err := reopened.Get(saved.ID)
	if err != nil || p != saved.Profile {
		t.Fatal("profile not persisted")
	}
	p.Name = "Renamed"
	if _, err := reopened.Save(p); err != nil {
		t.Fatal(err)
	}
	if err := reopened.Delete(LocalID); !errors.Is(err, ErrLocal) {
		t.Fatal("local can be removed")
	}
	if err := reopened.Delete(saved.ID); err != nil {
		t.Fatal(err)
	}
	again, err := Open(file)
	if err != nil || len(again.List()) != 1 {
		t.Fatal("removed profile persisted")
	}
}

func TestInvalidStoreAndUnknownFields(t *testing.T) {
	for _, raw := range []string{
		`{"version":2,"profiles":[]}`,
		`{"version":1,"profiles":[],"password":"test"}`,
		`{"version":1,"profiles":[]} trailing`,
		`{"version":1,"profiles":[{"id":"local","kind":"local"}]}`,
	} {
		file := filepath.Join(t.TempDir(), "hosts.json")
		if err := os.WriteFile(file, []byte(raw), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := Open(file); !errors.Is(err, ErrStore) {
			t.Fatal("invalid profile file accepted")
		}
	}
}

func TestProfileValidation(t *testing.T) {
	for _, host := range []string{"-oProxyCommand=x", "a b", "a;id", "name@host", "host:22", "host\nnext", "..host"} {
		p := sshProfile()
		p.Host = host
		if _, err := probeArgs(p); !errors.Is(err, ErrProfile) {
			t.Fatal("unsafe host accepted")
		}
	}
	for _, p := range []string{"relative", "/", "/a/../b", "/a//b", "/a/", "/x\ny", "/x\x00y"} {
		profile := sshProfile()
		profile.ProjectPath = p
		if _, err := probeArgs(profile); !errors.Is(err, ErrProfile) {
			t.Fatal("invalid project directory accepted")
		}
	}
	for _, user := range []string{"-root", "u@h", "u x"} {
		p := sshProfile()
		p.User = user
		if _, err := probeArgs(p); !errors.Is(err, ErrProfile) {
			t.Fatal("unsafe user accepted")
		}
	}
}

func TestSSHProbeArgumentSafety(t *testing.T) {
	p := sshProfile()
	p.ProjectPath = "/work/quo'te;$(printf unexpected)"
	args, err := probeArgs(p)
	if err != nil {
		t.Fatal(err)
	}
	stringArgs := strings.Join(args, " ")
	for _, required := range []string{"-F none", "StrictHostKeyChecking=yes", "UpdateHostKeys=no", "BatchMode=yes", "PasswordAuthentication=no", "PreferredAuthentications=publickey", "ClearAllForwardings=yes", "ForwardAgent=no", "ControlPath=none", "ProxyCommand=none", "PermitLocalCommand=no"} {
		if !strings.Contains(stringArgs, required) {
			t.Fatalf("missing safe option %s", required)
		}
	}
	if args[len(args)-2] != p.Host || args[len(args)-3] != "--" {
		t.Fatal("host not after option delimiter")
	}
	if args[len(args)-1] != strings.Join([]string{shellQuote(remoteShell), shellQuote("-c"), shellQuote(remoteWorkspaceGuard), shellQuote("clawen"), shellQuote(p.ProjectPath), shellQuote("ssh")}, " ") {
		t.Fatal("remote command was not a literal quoted path")
	}
	// Real shell runs a synthetic test locally, not over SSH. All characters
	// (quotes, shell operators and substitution) must be interpreted as a path.
	if runtime.GOOS != "windows" {
		folder := filepath.Join(t.TempDir(), "quo'te;$(printf unexpected)")
		if err := os.Mkdir(folder, 0700); err != nil {
			t.Fatal(err)
		}
		p.ProjectPath = folder
		quoted, err := probeArgs(p)
		if err != nil {
			t.Fatal(err)
		}
		if err := exec.Command("sh", "-c", quoted[len(quoted)-1]).Run(); err != nil {
			t.Fatal("literal path handling failed")
		}
	}
}

func TestWSLDiscoveryAndProbe(t *testing.T) {
	fakeLookup := func(kind Kind) (string, error) {
		if kind != WSL {
			return "", errExecutable
		}
		return "fixture-wsl.exe", nil
	}
	units := utf16.Encode([]rune("Ubuntu\r\nDebian Test\r\nUbuntu\r\n"))
	raw := []byte{0xff, 0xfe}
	for _, unit := range units {
		raw = binary.LittleEndian.AppendUint16(raw, unit)
	}
	fakeList := func(ctx context.Context, exe string, args []string) ([]byte, error) {
		if exe != "fixture-wsl.exe" || !reflect.DeepEqual(args, []string{"--list", "--quiet"}) {
			t.Fatal("unsafe discovery arguments")
		}
		if d, ok := ctx.Deadline(); !ok || time.Until(d) > probeTimeout {
			t.Fatal("missing probe deadline")
		}
		return raw, nil
	}
	result := discoverWSL(context.Background(), "windows", fakeLookup, fakeList)
	if !result.Available || result.Status != "available" || !reflect.DeepEqual(result.Distributions, []string{"Debian Test", "Ubuntu"}) {
		t.Fatal("distributions not parsed")
	}
	unsupported := discoverWSL(context.Background(), "linux", fakeLookup, func(context.Context, string, []string) ([]byte, error) {
		t.Fatal("unexpected process")
		return nil, nil
	})
	if unsupported.Supported {
		t.Fatal("WSL unexpectedly supported")
	}
	p := Profile{Name: "Distro", Kind: WSL, Distribution: "Debian Test", ProjectPath: "/work/a ;'$(x)"}
	reached, err := probe(context.Background(), p, fakeLookup, func(_ context.Context, _ string, args []string) ([]byte, error) {
		want := []string{"--distribution", "Debian Test", "--exec", remoteShell, "-c", remoteWorkspaceGuard, "clawen", p.ProjectPath, "wsl"}
		if !reflect.DeepEqual(args, want) {
			t.Fatal("WSL path not a separate literal argument")
		}
		return nil, nil
	})
	if err != nil || !reached.Reachable || reached.CanExecute || reached.Status != "path_reachable" {
		t.Fatal("capability overclaim")
	}
	p.Distribution = "--exec"
	if _, err := probeArgs(p); !errors.Is(err, ErrProfile) {
		t.Fatal("option injection")
	}
}

func TestProbeFailuresAndDeadline(t *testing.T) {
	find := func(Kind) (string, error) { return "fixture", nil }
	failed, err := probe(context.Background(), sshProfile(), find, func(context.Context, string, []string) ([]byte, error) { return nil, errors.New("private diagnostic") })
	if err != nil || failed.Status != "unreachable" || failed.Reachable {
		t.Fatal("failed probe called reachable")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	timed, err := probe(ctx, sshProfile(), find, func(ctx context.Context, _ string, _ []string) ([]byte, error) { return nil, ctx.Err() })
	if err != nil || timed.Status != "timeout" || timed.Reachable {
		t.Fatal("cancelled probe called reachable")
	}
}

func TestListChecksEachHelperOnce(t *testing.T) {
	store := &Store{profiles: map[string]Profile{
		"first":  {ID: "first", Kind: SSH, Name: "Alpha"},
		"second": {ID: "second", Kind: SSH, Name: "Beta"},
		"third":  {ID: "third", Kind: WSL, Name: "Gamma"},
		"fourth": {ID: "fourth", Kind: WSL, Name: "Omega"},
	}}

	checks := map[Kind]int{}
	hosts := store.list(func(kind Kind) bool {
		checks[kind]++
		return kind == SSH
	})

	if len(hosts) != 5 || checks[SSH] != 1 || checks[WSL] != 1 || checks[Local] != 0 {
		t.Fatal("expected one helper check per remote kind")
	}
	if !hosts[0].CanExecute || !hosts[1].CanTest || !hosts[2].CanTest || hosts[3].CanTest || hosts[4].CanTest {
		t.Fatal("incorrect cached host capabilities")
	}
}

func TestDistributionEncodingBoundaries(t *testing.T) {
	tests := []struct {
		name  string
		input []byte
		want  []string
	}{
		{"UTF8", []byte("\ufeffUbuntu\r\nDebian\r\nUbuntu\n"), []string{"Debian", "Ubuntu"}},
		{"UTF16 no BOM", []byte{'U', 0, 'b', 0}, []string{"Ub"}},
		{"empty", nil, []string{}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got, err := parseDistributions(test.input)
			if err != nil || !reflect.DeepEqual(got, test.want) {
				t.Fatalf("got %v, err %v; want %v", got, err, test.want)
			}
		})
	}

	for _, invalid := range [][]byte{{0xff}, {0xff, 0xfe, 'U'}, []byte("--exec\n"), make([]byte, maxProbeOutput+1)} {
		if _, err := parseDistributions(invalid); err == nil {
			t.Fatal("accepted invalid distribution output")
		}
	}
}
