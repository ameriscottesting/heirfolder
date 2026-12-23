/**
 * A Windows .exe says in its header whether it's a console program (Windows opens a terminal for it)
 * or a windowed one (it doesn't). Node is a console program, so its copy inside HeirFolder.exe is
 * switched to windowed. It's the same change Visual Studio's `editbin /SUBSYSTEM:WINDOWS` makes.
 * Layout: https://learn.microsoft.com/windows/win32/debug/pe-format
 */
export const WINDOWED = 2;
export const CONSOLE = 3;

function subsystemOffset(exe: Buffer): number {
  const header = exe.length >= 0x40 && exe.toString('latin1', 0, 2) === 'MZ' ? exe.readUInt32LE(0x3c) : -1;
  // "PE\0\0", then the 20-byte file header, then the optional header with the subsystem 68 bytes in.
  const offset = header + 4 + 20 + 68;
  if (header < 0 || offset + 2 > exe.length || exe.toString('latin1', header, header + 4) !== 'PE\0\0') {
    throw new Error('Not a Windows executable');
  }
  return offset;
}

export function subsystemOf(exe: Buffer): number {
  return exe.readUInt16LE(subsystemOffset(exe));
}

/** The same executable, marked as a windowed program. */
export function useWindowsSubsystem(exe: Buffer): Buffer {
  const current = subsystemOf(exe);
  if (current !== CONSOLE && current !== WINDOWED) throw new Error(`Unexpected subsystem ${current} in the executable`);
  const out = Buffer.from(exe);
  out.writeUInt16LE(WINDOWED, subsystemOffset(exe));
  return out;
}
