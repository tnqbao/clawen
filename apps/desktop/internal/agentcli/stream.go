package agentcli

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"strings"

	"gauas.local/clawen/internal/tokenusage"
)

const (
	maxEventBytes = 8 << 20
	maxRunBytes   = 32 << 20
	maxTextBytes  = 2 << 20
)

type streamState struct {
	emit              func(Event)
	expectedSessionID string
	sessionID         string
	textBytes         int
	complete          bool
	rejected          bool
	diagnostic        error
	tools             map[string]*toolRecord
	toolOrder         []*toolRecord
	usage             *tokenusage.Totals
}

func (s *streamState) send(e Event) {
	if s.emit != nil {
		s.emit(e)
	}
}

func (s *streamState) start(id string) error {
	if !sessionIDPattern.MatchString(id) {
		return ErrInvalidStream
	}

	if s.expectedSessionID != "" && !strings.EqualFold(id, s.expectedSessionID) {
		return ErrInvalidStream
	}

	if s.sessionID != "" {
		if strings.EqualFold(s.sessionID, id) {
			return nil
		}

		return ErrInvalidStream
	}

	s.sessionID = id
	s.send(Event{Kind: SessionStarted, SessionID: id})

	return nil
}

func (s *streamState) text(delta string) error {
	if delta == "" {
		return nil
	}

	if s.sessionID == "" || s.complete || s.rejected {
		return ErrInvalidStream
	}

	if len(delta) > maxTextBytes-s.textBytes {
		return ErrOutputLimit
	}

	s.textBytes += len(delta)
	s.send(Event{Kind: TextDelta, Text: delta, SessionID: s.sessionID})

	return nil
}

func consumeOutput(r io.Reader, parser eventParser, state *streamState) error {
	limited := &io.LimitedReader{R: r, N: maxRunBytes + 1}
	scanner := bufio.NewScanner(limited)
	scanner.Buffer(make([]byte, 64<<10), maxEventBytes)

	for scanner.Scan() {
		line := scanner.Bytes()
		if len(bytes.TrimSpace(line)) == 0 {
			continue
		}

		if err := parser.parse(line, state); err != nil {
			return err
		}
	}

	if limited.N == 0 || errors.Is(scanner.Err(), bufio.ErrTooLong) {
		return ErrOutputLimit
	}

	if scanner.Err() != nil {
		return ErrInvalidStream
	}

	return nil
}

func decodeEvent(line []byte, event any) error {
	if err := json.Unmarshal(line, event); err != nil {
		// Provider output can contain prompts, tokens or paths. Never expose
		// the raw malformed payload in an application error.
		return ErrInvalidStream
	}

	return nil
}
