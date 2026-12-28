#!/bin/sh
# For GitHub's Intel Macs only, before the Mac app's tests (.github/workflows/mac.yml) and the iPhone
# app's (ios.yml).
#
# Those are virtual Macs, and macOS 26 has a bug on them: drawing an icon loads shaders that were
# compiled in advance, Metal doesn't know the virtual graphics card, and the program drawing stops
# with "Abort trap: 6" in +[MTLLoader sliceIDForDevice:...]. So macOS's icon service crashes over and
# over, and every alert, save panel and sign-in window, in any app, waits minutes for it. Real Macs
# have real graphics cards. This makes the icon service compile its shaders instead.
set -u
[ "${CI:-}" = true ] && [ "$(uname)" = Darwin ] || { echo 'Only for a throwaway Mac in CI.'; exit 1; }

# Started by name, because macOS makes a service that keeps crashing wait before it starts again.
restart() {
  launchctl kickstart -k "gui/$(id -u)/com.apple.iconservices.iconservicesagent"
  sudo launchctl kickstart -k system/com.apple.iconservices.iconservicesagent
}
setenv() { launchctl setenv "$1" "$2"; sudo launchctl setenv "$1" "$2"; }
unsetenv() { launchctl unsetenv "$1"; sudo launchctl unsetenv "$1"; }

cat > /tmp/shaders.m <<'M'
#import <Foundation/Foundation.h>
#import <objc/runtime.h>
#import <dlfcn.h>
static id refuse(id self, SEL _cmd, unsigned long options, id device, id url, NSError **error) {
  if (error) *error = [NSError errorWithDomain:@"MTLBinaryArchiveDomain" code:1 userInfo:nil];
  return nil;
}
__attribute__((constructor)) static void start(void) {
  dlopen("/System/Library/Frameworks/Metal.framework/Metal", RTLD_NOW);
  Method m = class_getInstanceMethod(objc_getClass("_MTLBinaryArchive"), sel_registerName("initWithOptions:device:url:error:"));
  if (m) method_setImplementation(m, (IMP)refuse);
}
M
clang -dynamiclib -arch x86_64 -framework Foundation -o /tmp/shaders.dylib /tmp/shaders.m && codesign --force --sign - /tmp/shaders.dylib
chmod 755 /tmp/shaders.dylib
setenv DYLD_INSERT_LIBRARIES /tmp/shaders.dylib
restart
# The first icon is slow, about a minute and a half: that's the compiling.
icon=0
perl -e 'alarm 240; exec @ARGV' osascript -l JavaScript -e 'ObjC.import("AppKit");
  $.NSWorkspace.sharedWorkspace.iconForFile("/System/Applications/TextEdit.app").TIFFRepresentation.length' || icon=1
# Only the icon service, which is running now, keeps the patch: nothing opened from here on has it.
unsetenv DYLD_INSERT_LIBRARIES
[ $icon = 0 ] && echo 'macOS can draw icons.' || echo 'macOS still can’t draw icons.'
exit $icon
