package agentcli

import (
	"errors"
	"strings"
	"testing"
)

func TestDiagnosticTailBound(t *testing.T) {
	d := &diagnosticBuffer{}
	for _, chunk := range []string{strings.Repeat("a", maxDiagnosticBytes*2), strings.Repeat("b", maxDiagnosticBytes/2), "unknown option: secret-token"} {
		n, err := d.Write([]byte(chunk))
		if n != len(chunk) || err != nil || len(d.tail) > maxDiagnosticBytes {
			t.Fatal("diagnostic buffer overflow or short write")
		}
	}

	if err := d.classify(); !errors.Is(err, ErrCLIArguments) || strings.Contains(err.Error(), "secret-token") {
		t.Fatal("diagnostic classification did not redact")
	}
	for _, c := range d.tail {
		if c != 0 {
			t.Fatal("diagnostic not cleared")
		}
	}
}
