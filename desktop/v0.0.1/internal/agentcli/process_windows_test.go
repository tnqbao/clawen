package agentcli

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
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
	if err := runCommand(cmd); err != nil {
		t.Fatalf("hidden fixture failed: %v", err)
	}
	if cmd.SysProcAttr.CreationFlags&windows.CREATE_NO_WINDOW == 0 || !cmd.SysProcAttr.HideWindow {
		t.Fatal("provider console creation was not disabled")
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
	if err := runCommand(cmd); err == nil || ctx.Err() != context.DeadlineExceeded {
		t.Fatalf("expected hidden child cancellation: err=%v context=%v", err, ctx.Err())
	}
}

// The exact process handles prove that cancellation stops the original child
// and the descendant, not merely a PID lookup or an ended stdout stream.
func TestWindowsManagedProcessCancellation(t *testing.T) {
	switch os.Getenv(consoleFixtureEnv) {
	case "descendant":
		time.Sleep(30 * time.Second)
		os.Exit(0)
	case "spawn-descendant":
		exe, err := os.Executable()
		if err != nil {
			os.Exit(2)
		}
		child := exec.Command(exe, "-test.run=^TestWindowsManagedProcessCancellation$")
		child.Env = append(os.Environ(), consoleFixtureEnv+"=descendant")
		child.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
		if err := child.Start(); err != nil {
			os.Exit(3)
		}
		fmt.Fprintln(os.Stdout, child.Process.Pid)
		time.Sleep(30 * time.Second)
		os.Exit(0)
	}

	for _, useTimeout := range []bool{false, true} {
		name := "stop"
		if useTimeout {
			name = "timeout"
		}
		t.Run(name, func(t *testing.T) {
			exe, err := os.Executable()
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()

			cmd := exec.CommandContext(ctx, exe, "-test.run=^TestWindowsManagedProcessCancellation$")
			cmd.Env = append(os.Environ(), consoleFixtureEnv+"=spawn-descendant")
			cmd.WaitDelay = processWaitDelay
			stdout, err := cmd.StdoutPipe()
			if err != nil {
				t.Fatal(err)
			}
			cleanup, err := startCommand(cmd)
			if err != nil {
				t.Fatal(err)
			}
			waited := false
			defer func() {
				cleanup()
				if !waited {
					_ = cmd.Wait()
				}
			}()

			line, err := bufio.NewReader(stdout).ReadString('\n')
			if err != nil {
				t.Fatal(err)
			}
			descendant, err := strconv.ParseUint(strings.TrimSpace(line), 10, 32)
			if err != nil || descendant == 0 {
				t.Fatalf("invalid fixture descendant: %q", line)
			}

			for _, pid := range []uint32{uint32(cmd.Process.Pid), uint32(descendant)} {
				handle, err := windows.OpenProcess(windows.SYNCHRONIZE, false, pid)
				if err != nil {
					t.Fatal(err)
				}
				defer windows.CloseHandle(handle)
				status, err := windows.WaitForSingleObject(handle, 0)
				if err != nil || status != uint32(windows.WAIT_TIMEOUT) {
					t.Fatalf("fixture process %d not alive before cancellation: %d %v", pid, status, err)
				}
				// Both processes must be gone by the time the run completes.
				defer func() {
					status, err := windows.WaitForSingleObject(handle, 3000)
					if err != nil || status != windows.WAIT_OBJECT_0 {
						t.Errorf("process %d survived cancellation: %d %v", pid, status, err)
					}
				}()
			}

			if !useTimeout {
				cancel()
			}
			<-ctx.Done()
			err = cmd.Wait()
			waited = true
			if err == nil {
				t.Fatal("cancelled process returned success")
			}
			expected := context.Canceled
			if useTimeout {
				expected = context.DeadlineExceeded
			}
			if ctx.Err() != expected {
				t.Fatalf("unexpected cancellation: %v", ctx.Err())
			}
		})
	}
}
