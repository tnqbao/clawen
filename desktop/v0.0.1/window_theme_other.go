//go:build !linux || !cgo

package main

// Keep the existing platform decoration on non-GTK systems.
func applyNativeThemePreference(bool) {}
