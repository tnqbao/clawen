package teamedit

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"time"

	"gauas.local/clawen/internal/chatstore"
	"gauas.local/clawen/internal/teamdomain"
	"gauas.local/clawen/internal/workspaceedit"
)

const (
	approvalLifetime   = 15 * time.Minute
	finalizeTimeout    = 5 * time.Second
	maxReviewJSONBytes = 512 * 1024
)

var (
	ErrSelection = errors.New("select a completed team attempt in a registered project")
	ErrApproval  = errors.New("edit approval does not match selected team review")
	ErrFinalize  = errors.New("approval consumed; apply outcome could not be recorded, inspect the project before continuing")
)

type Store interface {
	TeamSnapshotForEdit(context.Context, string) (teamdomain.Snapshot, error)
	GetWorkspace(context.Context, string) (chatstore.Workspace, error)
	CreateTeamApproval(context.Context, teamdomain.ApprovalRequest) (teamdomain.Approval, error)
	DecideTeamApproval(context.Context, teamdomain.ApprovalDecision) (teamdomain.Approval, error)
	RevokeTeamApproval(context.Context, teamdomain.ApprovalCommand) (teamdomain.Approval, error)
	ConsumeTeamApproval(context.Context, teamdomain.ApprovalConsume) (teamdomain.Approval, error)
	FinalizeTeamApproval(context.Context, teamdomain.ApprovalFinalize) (teamdomain.Approval, error)
}

type Service struct{ store Store }

func New(store Store) *Service { return &Service{store: store} }

func (s *Service) Supported() bool { return s != nil && s.store != nil && workspaceedit.Supported() }

// Request is an explicit UI operation on an actual worker attempt. It creates
// a proposal only; it cannot approve or apply the proposed edit.
func (s *Service) Request(ctx context.Context, input Request) (Detail, error) {
	if !s.Supported() {
		return Detail{}, workspaceedit.ErrUnsupported
	}
	snapshot, err := s.store.TeamSnapshotForEdit(ctx, input.RunID)
	if err != nil {
		return Detail{}, err
	}
	if snapshot.Run.ID != input.RunID {
		return Detail{}, ErrSelection
	}
	scope, err := s.scope(ctx, snapshot, input.TaskID, input.AttemptID)
	if err != nil {
		return Detail{}, err
	}
	proposals, err := requestProposals(input)
	if err != nil {
		return Detail{}, err
	}
	review, err := workspaceedit.PrepareBatch(ctx, scope, proposals)
	if err != nil {
		return Detail{}, err
	}
	encoded, err := json.Marshal(review)
	if err != nil || len(encoded) > maxReviewJSONBytes {
		return Detail{}, ErrApproval
	}

	// An exact still-active review is idempotent and never extends expiry.
	for _, existing := range snapshot.Approvals {
		if existing.AttemptID == input.AttemptID && existing.ChangeHash == review.ChangeHash &&
			existing.ReviewJSON == string(encoded) && time.Now().Before(existing.ExpiresAt) &&
			(existing.Status == teamdomain.ApprovalProposed || existing.Status == teamdomain.ApprovalApproved) {
			return verifiedDetail(scope, existing, review)
		}
	}

	approval, err := s.store.CreateTeamApproval(ctx, teamdomain.ApprovalRequest{
		AttemptID: scope.AttemptID, CanonicalRoot: scope.RootPath,
		ChangeHash: review.ChangeHash, ReviewJSON: string(encoded),
		Key: input.Key, ExpiresAt: time.Now().Add(approvalLifetime),
	})
	if err != nil {
		return Detail{}, err
	}
	return verifiedDetail(scope, approval, review)
}

func (s *Service) Get(ctx context.Context, input Lookup) (Detail, error) {
	approval, review, scope, err := s.load(ctx, input)
	if err != nil {
		return Detail{}, err
	}
	return verifiedDetail(scope, approval, review)
}

func (s *Service) Decide(ctx context.Context, input Decision) (Detail, error) {
	approval, review, scope, err := s.load(ctx, input.Lookup)
	if err != nil {
		return Detail{}, err
	}
	if input.ChangeHash != approval.ChangeHash {
		return Detail{}, ErrApproval
	}
	decided, err := s.store.DecideTeamApproval(ctx, teamdomain.ApprovalDecision{
		ApprovalID: approval.ID, Approve: input.Approve, Key: input.Key,
	})
	if err != nil {
		return Detail{}, err
	}
	return verifiedDetail(scope, decided, review)
}

// Revoke cancels an unconsumed grant. It cannot interrupt an applied or in-progress batch.
func (s *Service) Revoke(ctx context.Context, input RevokeRequest) (Detail, error) {
	approval, review, scope, err := s.load(ctx, input.Lookup)
	if err != nil {
		return Detail{}, err
	}
	if input.ChangeHash != approval.ChangeHash {
		return Detail{}, ErrApproval
	}
	revoked, err := s.store.RevokeTeamApproval(ctx, teamdomain.ApprovalCommand{ApprovalID: approval.ID, Key: input.Key})
	if err != nil {
		return Detail{}, err
	}
	return verifiedDetail(scope, revoked, review)
}

// Apply requires a separate explicit UI action after approval. The persistent
// consume transaction also guards cancellation until Apply finalizes.
func (s *Service) Apply(ctx context.Context, input ApplyRequest) (Detail, error) {
	approval, review, scope, err := s.load(ctx, input.Lookup)
	if err != nil {
		return Detail{}, err
	}
	if input.ChangeHash != approval.ChangeHash || approval.Status != teamdomain.ApprovalApproved {
		return Detail{}, ErrApproval
	}
	grant := workspaceedit.Grant{
		ID: approval.ID, WorkspaceID: approval.WorkspaceID, AgentID: approval.AgentID,
		TaskID: approval.TaskID, AttemptID: approval.AttemptID, CanonicalRoot: approval.CanonicalRoot,
		ChangeHash: approval.ChangeHash, ExpiresAt: approval.ExpiresAt,
	}
	consumed := false
	applyErr := workspaceedit.ApplyBatch(ctx, scope, review, grant, func(ctx context.Context, g workspaceedit.Grant) error {
		_, err := s.store.ConsumeTeamApproval(ctx, teamdomain.ApprovalConsume{
			ApprovalID: g.ID, WorkspaceID: g.WorkspaceID, AgentID: g.AgentID,
			TaskID: g.TaskID, AttemptID: g.AttemptID, CanonicalRoot: g.CanonicalRoot,
			ChangeHash: g.ChangeHash,
		})
		consumed = err == nil
		return err
	})
	if !consumed {
		if applyErr == nil {
			return Detail{}, ErrApproval
		}
		return Detail{}, applyErr
	}

	// A consumed approval must reach a durable terminal outcome even if the
	// UI request context closes. If storage is unavailable, leave consumed;
	// restart recovery explicitly marks its disk outcome uncertain.
	finalCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), finalizeTimeout)
	defer cancel()
	final, err := s.store.FinalizeTeamApproval(finalCtx, teamdomain.ApprovalFinalize{
		ApprovalID: approval.ID, Applied: applyErr == nil,
		RecoveryRequired: errors.Is(applyErr, workspaceedit.ErrRecoveryRequired),
	})
	if err != nil {
		return Detail{}, fmt.Errorf("%w: %v", ErrFinalize, err)
	}
	if applyErr != nil {
		return Detail{}, applyErr
	}
	return verifiedDetail(scope, final, review)
}

func (s *Service) load(ctx context.Context, input Lookup) (teamdomain.Approval, workspaceedit.BatchReview, workspaceedit.Scope, error) {
	if !s.Supported() {
		return teamdomain.Approval{}, workspaceedit.BatchReview{}, workspaceedit.Scope{}, workspaceedit.ErrUnsupported
	}
	snapshot, err := s.store.TeamSnapshotForEdit(ctx, input.RunID)
	if err != nil {
		return teamdomain.Approval{}, workspaceedit.BatchReview{}, workspaceedit.Scope{}, err
	}
	if snapshot.Run.ID != input.RunID {
		return teamdomain.Approval{}, workspaceedit.BatchReview{}, workspaceedit.Scope{}, ErrSelection
	}
	for _, approval := range snapshot.Approvals {
		if approval.ID != input.ApprovalID || approval.RunID != snapshot.Run.ID {
			continue
		}
		scope, err := s.scope(ctx, snapshot, approval.TaskID, approval.AttemptID)
		if err != nil {
			return teamdomain.Approval{}, workspaceedit.BatchReview{}, workspaceedit.Scope{}, err
		}
		review, err := decodeReview(approval.ReviewJSON)
		if err != nil {
			return teamdomain.Approval{}, workspaceedit.BatchReview{}, workspaceedit.Scope{}, err
		}
		if _, err := verifiedDetail(scope, approval, review); err != nil {
			return teamdomain.Approval{}, workspaceedit.BatchReview{}, workspaceedit.Scope{}, err
		}
		return approval, review, scope, nil
	}
	return teamdomain.Approval{}, workspaceedit.BatchReview{}, workspaceedit.Scope{}, ErrApproval
}

func (s *Service) scope(ctx context.Context, snapshot teamdomain.Snapshot, taskID, attemptID string) (workspaceedit.Scope, error) {
	if snapshot.Run.ID == "" || snapshot.Run.WorkspaceID == "" || snapshot.Run.Status == teamdomain.Cancelled || snapshot.Run.Status == teamdomain.Rejected {
		return workspaceedit.Scope{}, ErrSelection
	}

	var task teamdomain.Task
	for _, candidate := range snapshot.Tasks {
		if candidate.ID == taskID && candidate.RunID == snapshot.Run.ID {
			task = candidate
			break
		}
	}
	if task.ID == "" || (task.Status != teamdomain.Completed && task.Status != teamdomain.WaitingApproval) {
		return workspaceedit.Scope{}, ErrSelection
	}

	var attempt teamdomain.Attempt
	for _, candidate := range snapshot.Attempts {
		if candidate.TaskID == task.ID && candidate.RunID == snapshot.Run.ID && candidate.Number > attempt.Number {
			attempt = candidate
		}
	}
	if attempt.ID == "" || attempt.ID != attemptID || attempt.AgentID != task.WorkerAgentID ||
		attempt.SessionID == "" || attempt.TurnID == "" ||
		(attempt.Status != teamdomain.Completed && attempt.Status != teamdomain.WaitingApproval) {
		return workspaceedit.Scope{}, ErrSelection
	}

	workspace, err := s.store.GetWorkspace(ctx, snapshot.Run.WorkspaceID)
	if err != nil {
		return workspaceedit.Scope{}, err
	}
	if workspace.Legacy || workspace.ProjectID == "" || workspace.ID != snapshot.Run.WorkspaceID {
		return workspaceedit.Scope{}, ErrSelection
	}

	return workspaceedit.Scope{
		WorkspaceID: workspace.ID, AgentID: task.WorkerAgentID,
		TaskID: task.ID, AttemptID: attempt.ID, RootPath: workspace.Path,
	}, nil
}

func requestProposals(input Request) ([]workspaceedit.Proposal, error) {
	if input.Files == nil {
		return []workspaceedit.Proposal{{Path: input.Path, Replacement: input.Replacement}}, nil
	}
	if input.Path != "" || input.Replacement != "" || len(input.Files) == 0 || len(input.Files) > workspaceedit.MaxFiles {
		return nil, workspaceedit.ErrBatch
	}
	proposals := make([]workspaceedit.Proposal, 0, len(input.Files))
	for _, file := range input.Files {
		proposals = append(proposals, workspaceedit.Proposal{Path: file.Path, Replacement: file.Replacement})
	}
	return proposals, nil
}

func decodeReview(value string) (workspaceedit.BatchReview, error) {
	if len(value) == 0 || len(value) > maxReviewJSONBytes {
		return workspaceedit.BatchReview{}, ErrApproval
	}

	// Decode exact versioned batch format first, or the original exact
	// single review shape; the old hash is never rewritten.
	var review workspaceedit.BatchReview
	if strictReviewJSON(value, &review) == nil && review.Version != 0 {
		return review, nil
	}
	var old workspaceedit.Review
	if strictReviewJSON(value, &old) != nil {
		return workspaceedit.BatchReview{}, ErrApproval
	}
	return workspaceedit.LegacyBatch(old), nil
}

func strictReviewJSON(value string, output any) error {
	decoder := json.NewDecoder(bytes.NewBufferString(value))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(output); err != nil {
		return ErrApproval
	}
	var extra any
	if err := decoder.Decode(&extra); !errors.Is(err, io.EOF) {
		return ErrApproval
	}
	return nil
}

func verifiedDetail(scope workspaceedit.Scope, approval teamdomain.Approval, review workspaceedit.BatchReview) (Detail, error) {
	if approval.ID == "" || approval.RunID == "" || approval.WorkspaceID != scope.WorkspaceID ||
		approval.AgentID != scope.AgentID || approval.TaskID != scope.TaskID || approval.AttemptID != scope.AttemptID ||
		approval.CanonicalRoot != scope.RootPath || approval.ChangeHash != review.ChangeHash ||
		approval.Mode != teamdomain.PermissionReviewedEdit {
		return Detail{}, ErrApproval
	}
	if err := workspaceedit.ValidateBatch(scope, review); err != nil {
		return Detail{}, err
	}
	files := make([]FileReview, 0, len(review.Files))
	for _, file := range review.Files {
		files = append(files, FileReview{Path: file.Path, Before: file.Before, After: file.After,
			BeforeSHA256: file.BeforeSHA256, AfterSHA256: workspaceedit.SHA256(file.After)})
	}
	return Detail{
		ApprovalID: approval.ID, RunID: approval.RunID, WorkspaceID: approval.WorkspaceID,
		AgentID: approval.AgentID, TaskID: approval.TaskID, AttemptID: approval.AttemptID,
		ChangeHash: approval.ChangeHash, Status: string(approval.Status), ExpiresAt: approval.ExpiresAt,
		Files: files,
	}, nil
}
