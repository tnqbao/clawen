package main

import (
	"context"
	"errors"
	"time"

	"gauas.local/clawen/internal/teamedit"
	"gauas.local/clawen/internal/workspaceedit"
)

type reviewedEditCall func(context.Context, *teamedit.Service) (teamedit.Detail, error)

func (r *Runtime) TeamEditCapability() bool {
	if !workspaceedit.Supported() {
		return false
	}
	_, teamErr := r.readyTeam()
	_, storeErr := r.readyTeamStore()
	return teamErr == nil && storeErr == nil
}

func callTeamEdit(r *Runtime, runID string, mutation bool, call reviewedEditCall) (teamedit.Detail, error) {
	if !workspaceedit.Supported() {
		return teamedit.Detail{}, workspaceedit.ErrUnsupported
	}
	team, err := r.readyTeam()
	if err != nil {
		return teamedit.Detail{}, err
	}
	store, err := r.readyTeamStore()
	if err != nil {
		return teamedit.Detail{}, err
	}
	service := teamedit.New(store)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	// Serialize approval mutations, apply and cancel/dispatch under the same
	// team lock. The callback does bounded local storage/filesystem work only,
	// never provider IO. Committed events drive the UI even on partial failure.
	var result teamedit.Detail
	if mutation {
		err = team.WithCommittedEvents(ctx, runID, func() error {
			var changeErr error
			result, changeErr = call(ctx, service)
			return changeErr
		})
	} else {
		result, err = call(ctx, service)
	}
	return result, safeTeamEditError(err)
}

func safeTeamEditError(err error) error {
	if err == nil {
		return nil
	}
	// Recovery errors contain only the randomly named relative backup slot.
	// This information is needed to inspect the project before continuing.
	if errors.Is(err, workspaceedit.ErrRecoveryRequired) {
		return err
	}
	for _, safe := range []error{
		workspaceedit.ErrUnsupported, workspaceedit.ErrScope, workspaceedit.ErrPath,
		workspaceedit.ErrText, workspaceedit.ErrNoChange, workspaceedit.ErrConflict, workspaceedit.ErrBatch,
		workspaceedit.ErrApproval, teamedit.ErrSelection, teamedit.ErrApproval,
		teamedit.ErrFinalize, context.Canceled, context.DeadlineExceeded,
	} {
		if errors.Is(err, safe) {
			return safe
		}
	}
	return safeTeamError(err)
}

func (r *Runtime) RequestTeamEdit(input teamedit.Request) (teamedit.Detail, error) {
	return callTeamEdit(r, input.RunID, true, func(ctx context.Context, s *teamedit.Service) (teamedit.Detail, error) {
		return s.Request(ctx, input)
	})
}

func (r *Runtime) GetTeamEdit(input teamedit.Lookup) (teamedit.Detail, error) {
	return callTeamEdit(r, input.RunID, false, func(ctx context.Context, s *teamedit.Service) (teamedit.Detail, error) {
		return s.Get(ctx, input)
	})
}

func (r *Runtime) DecideTeamEdit(input teamedit.Decision) (teamedit.Detail, error) {
	return callTeamEdit(r, input.RunID, true, func(ctx context.Context, s *teamedit.Service) (teamedit.Detail, error) {
		return s.Decide(ctx, input)
	})
}

func (r *Runtime) ApplyTeamEdit(input teamedit.ApplyRequest) (teamedit.Detail, error) {
	return callTeamEdit(r, input.RunID, true, func(ctx context.Context, s *teamedit.Service) (teamedit.Detail, error) {
		return s.Apply(ctx, input)
	})
}

func (r *Runtime) RevokeTeamEdit(input teamedit.RevokeRequest) (teamedit.Detail, error) {
	return callTeamEdit(r, input.RunID, true, func(ctx context.Context, s *teamedit.Service) (teamedit.Detail, error) {
		return s.Revoke(ctx, input)
	})
}
