# Panel Customizer

A Cinnamon extension that customizes each panel individually: image
segments (left/center/right, plus decorative top/bottom borders),
floating mode, dynamic length that shrinks the panel around its
content, two/three-piece styles following the panel zones, corner
rounding, opacity, background blur and app frame scaling.

Themes can ship their own scheme: when the active theme provides
`cinnamon/panel-customizer.json` (with images in
`cinnamon/panel-customizer-assets/`), the extension applies it
automatically, falling back to the theme CSS otherwise. Saving your
settings "to the theme" writes that scheme, so the look follows the
theme.

## Requirements

- Cinnamon 6.0–6.8 (X11 and Wayland)

## Installation

### Script

```sh
./install.sh
```

This copies `panel-customizer@VictorVoltzz/` to
`~/.local/share/cinnamon/extensions/`. Then enable **Panel
Customizer** in *System Settings → Extensions*.

To remove it:

```sh
./uninstall.sh
```

### Manual

Copy the `panel-customizer@VictorVoltzz` folder to
`~/.local/share/cinnamon/extensions/` and enable the extension in
*System Settings → Extensions*.

## Usage

Open the extension settings (gear icon in *System Settings →
Extensions*, or right-click a panel). There is one tab per panel,
with editable left/center/right segments: pick an image per segment
(file picker or drag-and-drop), toggle tiling ("Repeat"), decorative
borders, floating mode (optionally only when no window is maximized),
dynamic length, piece style (normal / two pieces / three pieces),
corner radius, opacity and blur.

- **Use theme settings** (on by default): applies the scheme shipped
  by the active theme, if any.
- **Enable customization on this panel**: a per-user switch that
  applies immediately and overrides the theme scheme.
- **Save to theme**: writes the current scheme into the active
  theme's `cinnamon/panel-customizer.json`, with images copied to
  `cinnamon/panel-customizer-assets/`, and refreshes immediately.

Images are pre-scaled with a cache to avoid aliasing, since the
Cinnamon shell toolkit scales without mipmaps.

## Theme scheme

A theme can bundle a scheme at:

```
<theme>/cinnamon/panel-customizer.json
<theme>/cinnamon/panel-customizer-assets/   (images referenced by the scheme)
```

When such a theme becomes active, the extension applies the scheme
automatically. User settings are kept separate from the theme scheme:
turning off "use theme settings" returns to your own configuration.

## Languages

The settings UI is translated into 12 languages (German, English,
Spanish, French, Italian, Japanese, Dutch, Polish, Brazilian
Portuguese, Russian, Ukrainian and Simplified Chinese), with English
as fallback.

## Notes

- Dynamic length measures the panel items and grows immediately as
  applets load at session start; shrinking is stepped to avoid layout
  feedback.
- The customization pieces hide while a fullscreen or borderless
  window covers the monitor, and come back on alt+tab.
- A crash marker puts the extension in safe mode (no dynamic length
  or blur) on the next activation if Cinnamon dies while applying
  settings, instead of repeating the crash at login.
