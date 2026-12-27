# The window of HeirFolder.dmg, laid out by dmgbuild (see scripts/build-mac.ts).
# background.png is 640 x 400 points, with an arrow between the two icons; background@2x.png is the
# same picture for sharper screens, which dmgbuild finds by its name.
app = defines["app"]  # noqa: F821 (dmgbuild provides "defines")
background = defines["background"]  # noqa: F821

format = "ULMO"
files = [app]
symlinks = {"Applications": "/Applications"}
icon_locations = {"HeirFolder.app": (170, 210), "Applications": (470, 210)}
window_rect = ((200, 200), (640, 432))  # the picture, and the window's title bar
icon_size = 112
text_size = 13
default_view = "icon-view"
