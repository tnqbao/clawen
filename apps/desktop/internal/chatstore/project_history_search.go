package chatstore

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

const (
	HistorySearchQueryRunes   = 128
	historySearchCandidates   = 1000
	historySearchBodyBytes    = 32 << 10
	historySearchResults      = 20
	historySearchExcerptRunes = 240
)

type HistorySearchInput struct {
	ProjectID string `json:"projectId"`
	Query     string `json:"query"`
}

type HistorySearchHit struct {
	SessionID string `json:"sessionId"`
	MessageID string `json:"messageId"`
	Title     string `json:"title"`
	Role      string `json:"role"`
	Excerpt   string `json:"excerpt"`
	Revision  string `json:"revision"`
}

type HistorySearchResult struct {
	Hits    []HistorySearchHit `json:"hits"`
	Limited bool               `json:"limited"`
}

const projectHistoryScope = `FROM workspaces w JOIN sessions s ON s.workspace_id=w.id
		JOIN messages m ON m.session_id=s.id
		JOIN messages pair ON pair.turn_id=m.turn_id AND pair.session_id=m.session_id
		AND ((m.role='user' AND pair.role='assistant' AND pair.sequence=m.sequence+1)
		OR (m.role='assistant' AND pair.role='user' AND pair.sequence=m.sequence-1))
		WHERE w.project_id=? AND s.personal=0 AND s.team_managed=0
		AND NOT EXISTS (SELECT 1 FROM remote_sessions r WHERE r.session_id=s.id)
		AND m.status='completed' AND pair.status='completed'`

// SearchProjectHistory reads current, complete visible turns from a single
// registered local project. Nothing is indexed, cached or sent to a provider.
// Explicit limits bound memory and latency even for very large transcripts.
func (s *Store) SearchProjectHistory(ctx context.Context, input HistorySearchInput) (HistorySearchResult, error) {
	query := strings.TrimSpace(input.Query)
	if input.ProjectID == "" || query == "" || !utf8.ValidString(query) || utf8.RuneCountInString(query) > HistorySearchQueryRunes {
		return HistorySearchResult{}, ErrInvalid
	}

	needle := foldHistoryText(strings.Join(strings.Fields(query), " "))
	if strings.TrimSpace(needle) == "" {
		return HistorySearchResult{}, ErrInvalid
	}
	if _, err := s.GetProject(ctx, input.ProjectID); err != nil {
		return HistorySearchResult{}, err
	}

	rows, err := s.db.QueryContext(ctx, `SELECT m.session_id,m.id,s.title,m.role,
		CASE WHEN length(CAST(m.content AS BLOB))<=? THEN m.content END
		`+projectHistoryScope+`
		ORDER BY m.updated_at DESC,m.id LIMIT ?`, historySearchBodyBytes, input.ProjectID, historySearchCandidates+1)
	if err != nil {
		return HistorySearchResult{}, err
	}
	defer rows.Close()

	result := HistorySearchResult{Hits: []HistorySearchHit{}}
	for count := 0; rows.Next(); count++ {
		if count == historySearchCandidates {
			result.Limited = true
			break
		}
		var hit HistorySearchHit
		var body sql.NullString
		if err := rows.Scan(&hit.SessionID, &hit.MessageID, &hit.Title, &hit.Role, &body); err != nil {
			return HistorySearchResult{}, err
		}
		if !body.Valid {
			result.Limited = true
			continue
		}
		excerpt, found := historyExcerpt(body.String, needle)
		if !found {
			continue
		}
		if len(result.Hits) == historySearchResults {
			result.Limited = true
			break
		}
		hit.Excerpt = excerpt
		hit.Revision = historyRevision(hit.Title, hit.Role, body.String)
		result.Hits = append(result.Hits, hit)
	}
	return result, rows.Err()
}

// Fold accents and Đ/đ for literal Vietnamese and English searches. Return
// original text for display; never modify stored chat history.
func foldHistoryText(value string) string {
	var out strings.Builder
	for _, r := range norm.NFD.String(value) {
		if unicode.Is(unicode.Mn, r) {
			continue
		}
		r = unicode.ToLower(r)
		if r == 'đ' {
			r = 'd'
		}
		out.WriteRune(r)
	}
	return out.String()
}

func historyExcerpt(body, needle string) (string, bool) {
	normalized := norm.NFC.String(strings.Join(strings.Fields(body), " "))
	if !strings.Contains(foldHistoryText(normalized), needle) {
		return "", false
	}
	original := []rune(normalized)
	var folded strings.Builder
	positions := make([]int, 0, len(original))
	for i, r := range original {
		part := foldHistoryText(string(r))
		folded.WriteString(part)
		for j := 0; j < len(part); j++ {
			positions = append(positions, i)
		}
	}
	at := strings.Index(folded.String(), needle)
	if at < 0 {
		return "", false
	}
	start := max(0, positions[at]-60)
	end := min(len(original), max(start+historySearchExcerptRunes, positions[at+len(needle)-1]+1))
	start = max(start, end-historySearchExcerptRunes)
	excerpt := string(original[start:end])
	if start > 0 {
		excerpt = "…" + excerpt
	}
	if end < len(original) {
		excerpt += "…"
	}
	return excerpt, true
}

func historyRevision(title, role, body string) string {
	data, _ := json.Marshal([]string{title, role, body})
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func readHistorySource(ctx context.Context, db queryer, projectID, messageID string) (HistorySearchHit, string, error) {
	var hit HistorySearchHit
	var body sql.NullString
	err := db.QueryRowContext(ctx, `SELECT m.session_id,m.id,s.title,m.role,
 CASE WHEN length(CAST(m.content AS BLOB))<=? THEN m.content END `+projectHistoryScope+` AND m.id=?`, historySearchBodyBytes, projectID, messageID).Scan(&hit.SessionID, &hit.MessageID, &hit.Title, &hit.Role, &body)
	if err != nil {
		return HistorySearchHit{}, "", scanError(err)
	}
	if !body.Valid {
		return HistorySearchHit{}, "", ErrInvalid
	}
	hit.Revision = historyRevision(hit.Title, hit.Role, body.String)
	return hit, body.String, nil
}
