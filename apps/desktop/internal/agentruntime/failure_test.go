package agentruntime

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"gauas.local/clawen/internal/agentcli"
	"gauas.local/clawen/internal/chatstore"
)

func TestKnownFailureMessagesAreFixed(t *testing.T) {
	for _, failure := range []error{agentcli.ErrCLIStart, agentcli.ErrCLIAuth, agentcli.ErrCLIArguments, agentcli.ErrCLITrust, agentcli.ErrCLIQuota, agentcli.ErrCLINetwork} {
		status, msg := finalStatus(context.Background(), "", fmt.Errorf("secret-token: %w", failure))
		if status != chatstore.StatusFailed || msg != failure.Error() || strings.Contains(msg, "secret-token") {
			t.Fatal("provider failure was not safely categorized")
		}
	}
}
