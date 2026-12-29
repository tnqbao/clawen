package workspacehost

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"
)

const (
	probeTimeout   = 8 * time.Second
	maxProbeOutput = 64 << 10
)

type Discovery struct {
	Supported     bool     `json:"supported"`
	Available     bool     `json:"available"`
	Distributions []string `json:"distributions"`
	Status        string   `json:"status"`
}

type ProbeResult struct {
	Status     string `json:"status"`
	Reachable  bool   `json:"reachable"`
	CanExecute bool   `json:"canExecute"`
}

type commandRunner func(context.Context, string, []string) ([]byte, error)
type executableFinder func(Kind) (string, error)

var errExecutable = errors.New("host helper unavailable")

func executableAvailable(kind Kind) bool {
	_, err := findExecutable(kind)
	return err == nil
}

func findExecutable(kind Kind) (string, error) {
	if runtime.GOOS == "windows" {
		return nativeWindowsHelper(kind)
	}
	if kind != SSH {
		return "", errExecutable
	}
	exe, err := exec.LookPath("ssh")
	if err != nil || !filepath.IsAbs(exe) {
		return "", errExecutable
	}
	return exe, nil
}

// DiscoverWSL is invoked by a user action only. It lists installed distros;
// it neither starts them nor detects a provider inside them.
func DiscoverWSL(ctx context.Context) Discovery {
	return discoverWSL(ctx, runtime.GOOS, findExecutable, runCommand)
}

func discoverWSL(ctx context.Context, goos string, find executableFinder, run commandRunner) Discovery {
	d := Discovery{Supported: goos == "windows", Distributions: []string{}, Status: "unsupported"}
	if !d.Supported {
		return d
	}
	exe, err := find(WSL)
	if err != nil {
		d.Status = "missing"
		return d
	}
	d.Available = true
	bounded, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	output, err := run(bounded, exe, []string{"--list", "--quiet"})
	if err != nil {
		d.Status = "unavailable"
		return d
	}
	distros, err := parseDistributions(output)
	if err != nil {
		d.Status = "unavailable"
		return d
	}
	d.Distributions = distros
	d.Status = "available"
	return d
}

func parseDistributionText(output []byte) (string, error) {
	if len(output) > maxProbeOutput {
		return "", errExecutable
	}

	bom := bytes.HasPrefix(output, []byte{0xff, 0xfe})
	isUTF16 := bom || bytes.IndexByte(output, 0) >= 0
	if !isUTF16 {
		if !utf8.Valid(output) {
			return "", errExecutable
		}
		return strings.TrimPrefix(string(output), "\ufeff"), nil
	}

	if bom {
		output = output[2:]
	}
	if len(output)%2 != 0 {
		return "", errExecutable
	}

	units := make([]uint16, len(output)/2)
	for index := range units {
		units[index] = binary.LittleEndian.Uint16(output[index*2:])
	}
	return string(utf16.Decode(units)), nil
}

func parseDistributions(output []byte) ([]string, error) {
	text, err := parseDistributionText(output)
	if err != nil {
		return nil, err
	}

	found := make(map[string]struct{})
	for _, line := range strings.Split(text, "\n") {
		distro := strings.TrimSpace(line)
		if distro == "" {
			continue
		}
		if !validDistribution(distro) {
			return nil, errExecutable
		}
		found[distro] = struct{}{}
	}
	distros := make([]string, 0, len(found))
	for distro := range found {
		distros = append(distros, distro)
	}
	sort.Strings(distros)
	return distros, nil
}

// Probe tests only the explicitly saved absolute directory with a fixed
// command. It doesn't run providers, a terminal, or arbitrary remote commands.
func Probe(ctx context.Context, profile Profile) (ProbeResult, error) {
	return probe(ctx, profile, findExecutable, runCommand)
}

func probe(ctx context.Context, profile Profile, find executableFinder, run commandRunner) (ProbeResult, error) {
	args, err := probeArgs(profile)
	if err != nil {
		return ProbeResult{}, err
	}
	exe, err := find(profile.Kind)
	if err != nil {
		return ProbeResult{Status: "helper_missing"}, nil
	}
	bounded, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	if _, err := run(bounded, exe, args); err != nil {
		if bounded.Err() != nil {
			return ProbeResult{Status: "timeout"}, nil
		}
		return ProbeResult{Status: "unreachable"}, nil
	}
	return ProbeResult{Status: "path_reachable", Reachable: true}, nil
}

func probeArgs(profile Profile) ([]string, error) {
	if err := validate(profile); err != nil {
		return nil, err
	}
	if profile.Kind == WSL {
		return []string{"--distribution", profile.Distribution, "--exec", "/usr/bin/test", "-d", profile.ProjectPath}, nil
	}
	// Avoid user SSH config hooks, port forwarding, agent forwarding, interactive
	// passwords, trust-on-first-use and reused sessions. Only known hosts succeed.
	return append(sshArgs(profile, true), "--", profile.Host, "test -d "+shellQuote(profile.ProjectPath)), nil
}

func sshArgs(profile Profile, discardInput bool) []string {
	args := []string{
		"-F", "none", "-T",
		"-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
		"-o", "UpdateHostKeys=no", "-o", "PreferredAuthentications=publickey",
		"-o", "PasswordAuthentication=no", "-o", "KbdInteractiveAuthentication=no",
		"-o", "ConnectTimeout=5", "-o", "ConnectionAttempts=1",
		"-o", "PermitLocalCommand=no", "-o", "ClearAllForwardings=yes",
		"-o", "ForwardAgent=no", "-o", "ForwardX11=no",
		"-o", "ControlMaster=no", "-o", "ControlPath=none",
		"-o", "ProxyCommand=none", "-o", "ProxyJump=none",
		"-p", strconv.Itoa(profile.Port),
	}
	if profile.User != "" {
		args = append(args, "-l", profile.User)
	}
	if discardInput {
		args = append(args, "-n")
	}
	return args
}

func shellQuote(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "'\"'\"'") + "'"
}

type limitedBuffer struct {
	bytes.Buffer
	overflow bool
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	remaining := maxProbeOutput - b.Len()
	if len(p) > remaining {
		b.overflow = true
		_, _ = b.Buffer.Write(p[:remaining])
		return len(p), nil
	}
	return b.Buffer.Write(p)
}

func runCommand(ctx context.Context, exe string, args []string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, exe, args...)
	cmd.WaitDelay = time.Second
	configureProcess(cmd)
	var output limitedBuffer
	cmd.Stdout = &output
	// Never relay stderr, which may contain paths, usernames or auth diagnostics.
	if err := cmd.Run(); err != nil || output.overflow {
		return nil, errExecutable
	}
	return output.Bytes(), nil
}
