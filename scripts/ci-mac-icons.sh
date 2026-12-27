#!/bin/sh
# For GitHub's Intel Macs only, before the Mac app's tests (.github/workflows/mac.yml).
#
# Those are virtual Macs, and macOS 26 has a bug on them: drawing an icon loads shaders that were
# compiled in advance, Metal doesn't know the virtual graphics card, and the program drawing stops
# with "Abort trap: 6" in +[MTLLoader sliceIDForDevice:...]. So macOS's icon service crashes over and
# over, and every alert, save panel and sign-in window, in any app, waits minutes for it. Real Macs
# have real graphics cards. This makes the icon service compile its shaders instead.
set -u
[ "${CI:-}" = true ] && [ "$(uname)" = Darwin ] || { echo 'Only for a throwaway Mac in CI.'; exit 1; }

# Whether macOS can draw an app's icon, in seconds rather than minutes.
icon() {
  start=$(date +%s)
  if perl -e 'alarm 100; exec @ARGV' osascript -l JavaScript -e 'ObjC.import("AppKit");
    $.NSWorkspace.sharedWorkspace.iconForFile("/System/Applications/TextEdit.app").TIFFRepresentation.length' >/dev/null 2>&1; then
    echo "ICON $1: drawn in $(($(date +%s) - start)) s"
  else
    echo "ICON $1: not drawn"
    return 1
  fi
}
# Started by name, because macOS makes a service that keeps crashing wait before it starts again.
restart() {
  launchctl kickstart -k "gui/$(id -u)/com.apple.iconservices.iconservicesagent"
  sudo launchctl kickstart -k system/com.apple.iconservices.iconservicesagent
  sleep 1
  ps axo pid,user,etime,comm | grep iconservicesagent | grep -v grep
}
crashes() { ls "$HOME"/Library/Logs/DiagnosticReports/iconservices* 2>/dev/null | wc -l; }
setenv() { launchctl setenv "$1" "$2"; sudo launchctl setenv "$1" "$2"; }
unsetenv() { launchctl unsetenv "$1"; sudo launchctl unsetenv "$1"; }

echo "crashes so far: $(crashes)"

setenv MTL_DEBUG_IGNORE_PRECOMPILED_BINARIES 1
restart
icon 'without precompiled shaders (setting)' && exit 0
echo "crashes so far: $(crashes)"
unsetenv MTL_DEBUG_IGNORE_PRECOMPILED_BINARIES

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
icon 'without precompiled shaders (patch)'
drawn=$?
echo "crashes so far: $(crashes)"
# TEMPORARY: what the icon service does while it's asked.
[ $drawn = 0 ] || {
  look() {
    echo "=== LOOK $1"
    sudo log stream --level debug --style compact --predicate 'process CONTAINS "iconservices" OR process == "osascript" AND subsystem CONTAINS "iconservices"' > /tmp/stream.txt 2>&1 & sleep 2
    icon "$1" & sleep 5
    for p in $(pgrep iconservices); do echo "--- $p $(ps -o etime=,user=,comm= -p $p)"; sudo sample $p 1 -mayDie 2>/dev/null | sed -n '/Call graph/,/Total number/p' | cut -c1-190 | head -90; sudo vmmap $p 2>/dev/null | grep -oE '(shaders.dylib|/RenderBox$|Metal.framework/.*/Metal$)' | sort -u; done
    sleep 20; sudo pkill -f 'log stream'; wait
    head -c 14000 /tmp/stream.txt | cut -c1-300
  }
  look 'patched, asked again'
  ls -lt "$HOME"/Library/Logs/DiagnosticReports | head -8
}
# Only the icon service, which is running now, keeps the patch: nothing opened from here on has it.
unsetenv DYLD_INSERT_LIBRARIES
ps axo pid,user,etime,comm | grep iconserv | grep -v grep
for f in $(ls -t "$HOME"/Library/Logs/DiagnosticReports/iconservices* | head -1); do ls -l "$f"; tail -n +2 "$f" | python3 -c '
import json, sys
d = json.load(sys.stdin); t = d["threads"][d.get("faultingThread", 0)]
print("CRASH", d.get("captureTime"), d.get("termination"), t.get("queue"))
for fr in t["frames"][:14]: print("  ", d["usedImages"][fr["imageIndex"]].get("name"), fr.get("symbol"))'; done
exit $drawn
