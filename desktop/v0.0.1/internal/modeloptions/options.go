package modeloptions

import (
	"regexp"
	"slices"
)

// Options are requested overrides, not evidence of the provider's resolved model.
type Options struct {
	Model  string
	Effort string
}

const (
	EffortLow       = "low"
	EffortMedium    = "medium"
	EffortHigh      = "high"
	EffortExtraHigh = "xhigh"
	EffortMax       = "max"
)

var (
	identifier  = regexp.MustCompile(`^[a-z][a-z0-9.-]{0,79}$`)
	effortOrder = [...]string{EffortLow, EffortMedium, EffortHigh, EffortExtraHigh, EffortMax}
)

func ValidModelID(value string) bool {
	return identifier.MatchString(value)
}

func (o Options) Valid() bool {
	if o.Model == "" {
		return o.Effort == ""
	}

	return ValidModelID(o.Model) && (o.Effort == "" || slices.Contains(effortOrder[:], o.Effort))
}

// OrderedEfforts filters unknown options, removes duplicates and returns them in
// canonical order without exposing mutable package state.
func OrderedEfforts(available []string) []string {
	result := make([]string, 0, len(effortOrder))

	for _, effort := range effortOrder {
		if slices.Contains(available, effort) {
			result = append(result, effort)
		}
	}

	return result
}
