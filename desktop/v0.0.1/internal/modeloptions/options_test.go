package modeloptions

import (
	"slices"
	"testing"
)

func TestOptionsValidation(t *testing.T) {
	for _, tc := range []struct {
		options Options
		valid   bool
	}{
		{Options{}, true},
		{Options{Model: "gpt-test"}, true},
		{Options{Model: "gpt-test", Effort: EffortHigh}, true},
		{Options{Effort: EffortHigh}, false},
		{Options{Model: "--config", Effort: EffortHigh}, false},
		{Options{Model: "gpt-test", Effort: "ultra"}, false},
		{Options{Model: "gpt-test", Effort: "persistent"}, false},
	} {
		if tc.options.Valid() != tc.valid {
			t.Fatalf("unexpected validation for %+v", tc.options)
		}
	}
}

func TestOrderedEffortsFiltersAndOwnsOutput(t *testing.T) {
	input := []string{EffortHigh, "ultra", EffortLow, EffortHigh, "persistent"}
	got := OrderedEfforts(input)

	if !slices.Equal(got, []string{EffortLow, EffortHigh}) {
		t.Fatalf("unexpected choices %v", got)
	}

	got[0] = "tampered"
	if !slices.Equal(OrderedEfforts(input), []string{EffortLow, EffortHigh}) {
		t.Fatal("caller mutated shared catalog")
	}
}
