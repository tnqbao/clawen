package agentcli

import (
	"context"
	"os/exec"
	"strings"
	"time"
)

const processWaitDelay = 2 * time.Second

func runProcess(ctx context.Context, executable string, args []string, req Request, parser eventParser, state *streamState) error {
	if err := ctx.Err(); err != nil {
		return err
	}

	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	cmd := exec.CommandContext(runCtx, executable, args...)
	cmd.Dir = req.WorkingDirectory
	cmd.Stdin = strings.NewReader(req.Prompt)
	diagnostics := &diagnosticBuffer{}
	cmd.Stderr = diagnostics
	cmd.WaitDelay = processWaitDelay
	configureProcess(cmd)

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return ErrRunFailed
	}

	if err := cmd.Start(); err != nil {
		stdout.Close()

		if ctx.Err() != nil {
			return ctx.Err()
		}

		return ErrCLIStart
	}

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
