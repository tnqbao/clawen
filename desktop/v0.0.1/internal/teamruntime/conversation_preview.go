package teamruntime

import (
	"encoding/json"
	"strconv"
	"strings"
	"unicode/utf8"

	"gauas.local/clawen/internal/chatstore"
)

// Only the canonical prefix proves that this is intended to be a direct
// answer. An incomplete answer is a provisional preview, never an executable
// decision or a persisted source turn. Full validation still gates collection.
func conversationAnswerPreview(raw string) string {
	if len(raw) > maxPlanBytes || !utf8.ValidString(raw) {
		return ""
	}
	decoder := json.NewDecoder(strings.NewReader(raw))
	for _, expected := range []any{json.Delim('{'), "version", float64(3), "tasks", json.Delim('['), json.Delim(']'), "answer"} {
		got, err := decoder.Token()
		if err != nil || got != expected {
			return ""
		}
	}

	value := strings.TrimLeft(raw[decoder.InputOffset():], " \t\r\n")
	if !strings.HasPrefix(value, ":") {
		return ""
	}
	value = strings.TrimLeft(value[1:], " \t\r\n")
	if !strings.HasPrefix(value, "\"") {
		return ""
	}
	return partialJSONString(value[1:])
}

// Decode only complete JSON character sequences. A split escape or surrogate
// pair is withheld until the following actual provider chunk arrives.
func partialJSONString(value string) string {
	end := 0
	for end < len(value) {
		switch value[end] {
		case '"':
			if tail := strings.TrimSpace(value[end+1:]); tail != "" && tail != "}" {
				return ""
			}
			return decodeAnswerPrefix(value[:end])
		case '\\':
			size, valid := jsonEscapeSize(value[end:])
			if !valid {
				return ""
			}
			if size == 0 {
				return decodeAnswerPrefix(value[:end])
			}
			end += size
		default:
			if value[end] < 0x20 {
				return ""
			}
			end++
		}
	}
	return decodeAnswerPrefix(value[:end])
}

func jsonEscapeSize(value string) (int, bool) {
	if len(value) < 2 {
		return 0, true
	}
	if strings.ContainsRune("\"\\/bfnrt", rune(value[1])) {
		return 2, true
	}
	if value[1] != 'u' {
		return 0, false
	}
	if len(value) < 6 {
		return 0, true
	}
	first, err := strconv.ParseUint(value[2:6], 16, 16)
	if err != nil || first >= 0xdc00 && first <= 0xdfff {
		return 0, false
	}
	if first < 0xd800 || first > 0xdbff {
		return 6, true
	}
	if len(value) < 12 {
		return 0, true
	}
	if value[6:8] != "\\u" {
		return 0, false
	}
	second, err := strconv.ParseUint(value[8:12], 16, 16)
	return 12, err == nil && second >= 0xdc00 && second <= 0xdfff
}

func decodeAnswerPrefix(prefix string) string {
	var decoded string
	if err := json.Unmarshal([]byte("\""+prefix+"\""), &decoded); err != nil || len(decoded) > chatstore.MaxCoordinatorReplyBytes {
		return ""
	}
	return decoded
}
