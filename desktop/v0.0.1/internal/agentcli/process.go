package agentcli

import (
	"context"
	"os/exec"
	"strings"
	"time"
)

const processWaitDelay = 2 * time.Second

func runProcess(ctx context.Context, executable string, args []string, req Request, parser eventParser, state *streamState) error {
	return runProcessIn(ctx, executable, args, req.WorkingDirectory, req.Prompt, parser, state)
}

func runProcessIn(ctx context.Context, executable string, args []string, workingDirectory, prompt string, parser eventParser, state *streamState) error {
	if err := ctx.Err(); err != nil {
		return err
	}

	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	cmd := exec.CommandContext(runCtx, executable, args...)
	cmd.Dir = workingDirectory
	cmd.Stdin = strings.NewReader(prompt)
	diagnostics := &diagnosticBuffer{}
	cmd.Stderr = diagnostics
	cmd.WaitDelay = processWaitDelay

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return ErrRunFailed
	}

	cleanup, err := startCommand(cmd)
	if err != nil {
		stdout.Close()

		if ctx.Err() != nil {
			return ctx.Err()
		}

		return ErrCLIStart
	}

	defer cleanup()

	stopClose := context.AfterFunc(runCtx, func() { stdout.Close() })
	defer stopClose()

	readErr := consumeOutput(stdout, parser, state)
	if readErr != nil {
		cancel()
		stdout.Close()
	}

	waitErr := cmd.Wait()
	knownFailure := diagnostics.classify()
	if ctx.Err() != nil {
		return ctx.Err()
	}

	failed := waitErr != nil || readErr != nil || state.rejected
	if failed && state.diagnostic != nil {
		return state.diagnostic
	}
	if failed && knownFailure != nil {
		return knownFailure
	}

	if readErr != nil {
		return readErr
	}

	if waitErr != nil || state.rejected {
		return ErrRunFailed
	}

	if !state.complete || state.sessionID == "" {
		return ErrInvalidStream
	}

	return nil
}

// runCommand manages short non-inference provider probes with the same
// process lifecycle as streamed runs.
func runCommand(cmd *exec.Cmd) error {
	cleanup, err := startCommand(cmd)
	if err != nil {
		return err
	}

	defer cleanup()
	return cmd.Wait()
}
