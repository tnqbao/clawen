package chatstore

import (
	"context"
	"database/sql"
	"encoding/json"
	"math"
	"slices"
	"strings"
)

const (
	ForkContextBytes  = 16 << 10
	maxInheritedTurns = 128
)

type ForkContext struct {
	Transcript string
	Truncated  bool
	HasHistory bool
}

type visibleTurn struct {
	User      string `json:"user"`
	Assistant string `json:"assistant"`
}

type contextMessage struct {
	Message
	Oversized bool
}

// ReadForkContext returns only the bounded recent visible transcript. It
// never loads a conversation's complete history or any tool activity.
func (s *Store) ReadForkContext(ctx context.Context, sessionID string) (ForkContext, error) {
	return readVisibleContext(ctx, s.db, sessionID, math.MaxInt64)
}

func readVisibleContext(ctx context.Context, db rowsQueryer, id string, boundary int64) (ForkContext, error) {
	rows, err := db.QueryContext(ctx, `SELECT turn_id,role,status,sequence,
		CASE WHEN length(CAST(content AS BLOB))<=? THEN content END
		FROM messages WHERE session_id=? AND sequence<=? ORDER BY sequence DESC LIMIT ?`,
		ForkContextBytes, id, boundary, maxInheritedTurns*2)
	if err != nil {
		return ForkContext{}, err
	}
	defer rows.Close()

	messages := make([]contextMessage, 0, maxInheritedTurns*2)
	for rows.Next() {
		var entry contextMessage
		var content sql.NullString
		if err := rows.Scan(&entry.TurnID, &entry.Role, &entry.Status, &entry.Sequence, &content); err != nil {
			return ForkContext{}, err
		}
		entry.Content, entry.Oversized = content.String, !content.Valid
		messages = append(messages, entry)
	}
	if err := rows.Err(); err != nil {
		return ForkContext{}, err
	}

	slices.Reverse(messages)
	priorOmitted := len(messages) > 0 && messages[0].Sequence > 1
	return encodeVisibleContext(messages, priorOmitted), nil
}

func completePair(user, assistant Message) bool {
	return user.Role == RoleUser && assistant.Role == RoleAssistant &&
		user.TurnID == assistant.TurnID && user.Sequence+1 == assistant.Sequence &&
		user.Status == StatusCompleted && assistant.Status == StatusCompleted
}

// Include the most recent contiguous complete turns. Incomplete trailing
// attempts can be omitted after a failed fresh provider launch; omissions are
// always explicit. JSON encoding prevents transcript text breaking structure.
func encodeVisibleContext(messages []contextMessage, priorOmitted bool) ForkContext {
	var encoded []string
	bytesUsed := len("[]")
	last := len(messages)
	for last >= 2 && !completePair(messages[last-2].Message, messages[last-1].Message) {
		last -= 2
	}
	start := last
	for i := last - 2; i >= 0; i -= 2 {
		user, assistant := messages[i], messages[i+1]
		if user.Oversized || assistant.Oversized || !completePair(user.Message, assistant.Message) {
			break
		}

		pair, err := json.Marshal(visibleTurn{user.Content, assistant.Content})
		if err != nil || len(pair)+bytesUsed+1 > ForkContextBytes {
			break
		}
		encoded = append(encoded, string(pair))
		bytesUsed += len(pair) + 1
		start = i
	}

	slices.Reverse(encoded)
	return ForkContext{Transcript: "[" + strings.Join(encoded, ",") + "]",
		Truncated: priorOmitted || start != 0 || last != len(messages), HasHistory: len(messages) > 0}
}
