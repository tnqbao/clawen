package main

import "strings"

// A Wayland session needs a compositor-owned titlebar. Wails' frameless
// drag dispatch is asynchronous through the WebView; it cannot reliably
// acquire a compositor pointer grab for this window.
func useSystemWindowChrome(platform, session, backend, waylandDisplay string) bool {
	if platform == "windows" {
		return true
	}
	if platform != "linux" {
		return false
	}
	if strings.EqualFold(session, "wayland") || waylandDisplay != "" {
		return true
	}
	for _, entry := range strings.Split(backend, ",") {
		if strings.EqualFold(strings.TrimSpace(entry), "wayland") {
			return true
		}
	}
	return false
}
