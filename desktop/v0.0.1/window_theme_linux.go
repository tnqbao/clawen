//go:build linux && cgo

package main

/*
#cgo pkg-config: gtk+-3.0
#include <gtk/gtk.h>

static gboolean apply_clawen_gtk_theme(gpointer data) {
	GtkSettings *settings = gtk_settings_get_default();
	if (settings != NULL) {
		g_object_set(settings, "gtk-application-prefer-dark-theme",
			GPOINTER_TO_INT(data) != 0, NULL);
	}
	return G_SOURCE_REMOVE;
}

static void queue_clawen_gtk_theme(int dark) {
	// Wails binding and pipe reader callbacks run off the GTK thread.
	g_idle_add(apply_clawen_gtk_theme, GINT_TO_POINTER(dark));
}
*/
import "C"

func applyNativeThemePreference(dark bool) {
	var preferDark C.int
	if dark {
		preferDark = 1
	}
	C.queue_clawen_gtk_theme(preferDark)
}
