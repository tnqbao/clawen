// Package tokenusage describes exact, optional provider-reported turn counts.
package tokenusage

// MaxCount fits exactly into both SQLite integers and JSON clients using IEEE-754.
const MaxCount int64 = 1<<53 - 1

// Totals records the provider's terminal usage summary, never an estimate.
// A nil count is unknown, while an explicit zero is a measured zero.
// Codex input includes its cache reads. Claude reports uncached input separately.
type Totals struct {
	InputTokens           *int64 `json:"inputTokens,omitempty"`
	OutputTokens          *int64 `json:"outputTokens,omitempty"`
	CacheReadInputTokens  *int64 `json:"cacheReadInputTokens,omitempty"`
	CacheWriteInputTokens *int64 `json:"cacheWriteInputTokens,omitempty"`
	InputIncludesCache    bool   `json:"inputIncludesCache"`
}

func (u *Totals) Valid() bool {
	if u == nil {
		return false
	}

	var reported bool
	for _, count := range []*int64{u.InputTokens, u.OutputTokens, u.CacheReadInputTokens, u.CacheWriteInputTokens} {
		if count == nil {
			continue
		}
		if *count < 0 || *count > MaxCount {
			return false
		}
		reported = true
	}

	if u.InputIncludesCache && u.InputTokens != nil && u.CacheReadInputTokens != nil && *u.CacheReadInputTokens > *u.InputTokens {
		return false
	}

	return reported && (!u.InputIncludesCache || u.CacheWriteInputTokens == nil)
}
