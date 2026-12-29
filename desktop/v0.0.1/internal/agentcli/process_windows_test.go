package agentcli

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

const consoleFixtureEnv = "CLAWEN_TEST_HIDDEN_PROVIDER_CHILD"

func TestWindowsHiddenProviderProcess(t *testing.T) {
	if os.Getenv(consoleFixtureEnv) == "1" {
		// This fixture is itself a Windows console executable launched without
		// a console. Confirm actual process behavior, not just flag assignment.
		getConsoleWindow := windows.NewLazySystemDLL("kernel32.dll").NewProc("GetConsoleWindow")
		hwnd, _, _ := getConsoleWindow.Call()
		data, _ := io.ReadAll(os.Stdin)
		fmt.Fprintf(os.Stdout, "console=%d stdin=%s", hwnd, data)
		fmt.Fprint(os.Stderr, "fixture-stderr")
		os.Exit(0)
	}

	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestWindowsHiddenProviderProcess$")
	cmd.Env = append(os.Environ(), consoleFixtureEnv+"=1")
	cmd.Stdin = strings.NewReader("fixture-input")
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	cmd.WaitDelay = processWaitDelay
	configureProcess(cmd)

	if cmd.SysProcAttr.CreationFlags&windows.CREATE_NO_WINDOW == 0 || !cmd.SysProcAttr.HideWindow {
		t.Fatal("provider console creation was not disabled")
	}
	if err := cmd.Run(); err != nil {
		t.Fatalf("hidden fixture failed: %v", err)
	}
	if stdout.String() != "console=0 stdin=fixture-input" || stderr.String() != "fixture-stderr" {
		t.Fatalf("expected no console and intact pipes; stdout=%q stderr=%q", stdout.String(), stderr.String())
	}
}

func TestWindowsHiddenProviderCancellation(t *testing.T) {
	if os.Getenv(consoleFixtureEnv) == "wait" {
		time.Sleep(30 * time.Second)
		os.Exit(0)
	}

	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestWindowsHiddenProviderCancellation$")
	cmd.Env = append(os.Environ(), consoleFixtureEnv+"=wait")
	cmd.WaitDelay = processWaitDelay
	configureProcess(cmd)

	if err := cmd.Run(); err == nil || ctx.Err() != context.DeadlineExceeded {
		t.Fatalf("expected hidden child cancellation: err=%v context=%v", err, ctx.Err())
	}
}
