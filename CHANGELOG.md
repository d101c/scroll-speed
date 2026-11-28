# Changelog

## 0.4

Changes asked by the extensions.gnome.org review.

- The Python helper is no longer shipped inside the extension. It is a
  package of its own, `scroll-speed-helper`, installed from PyPI
  (`pipx install scroll-speed-helper && scroll-speed-helper setup`).
- The extension and the helper talk over D-Bus (`io.github.d101c.ScrollSpeed`,
  started on demand by the session bus). The extension and its preferences no
  longer spawn any process.
- The udev authorization is installed by the helper (`Authorize` over D-Bus,
  or `scroll-speed-helper authorize`), not by the preferences.
- The preferences show how to install the helper while it is missing.

## 0.3

Changes made for the extensions.gnome.org review.

- The description now states plainly what the udev rule opens: `/dev/uinput`
  (virtual input devices) and mice, touchpads and pointing sticks, with
  physical keyboards excluded from capture; the rule stays installed until
  "Remove…" is clicked, even after uninstalling the extension.
- The helper's lock file lives only in `$XDG_RUNTIME_DIR` (opened with
  `O_NOFOLLOW`, mode 0600); the `/tmp` fallback is gone and the helper exits
  with status 4 and a message when the variable is missing.
- `GLib.Source.remove` replaces the deprecated `GLib.source_remove`.
- The LICENSE file is shipped inside the zip.
- Trimmed comments and leftover markers; `--device` and `--kind` are listed
  as development options in `--help`.

## 0.2

First published version: mouse wheel, touchpad and pointing stick speed, the
udev rule installed from the preferences.
