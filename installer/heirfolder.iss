; HeirFolder's Windows installer (Inno Setup 6). Built by scripts/build-installer.ts:
;
;   npm run build:exe && npm run build:installer   ->  dist/HeirFolder-Setup.exe
;
; One page with an Install button, then HeirFolder is on the desktop and in the Start menu.
;  - It installs for the person running it only, so Windows asks for no administrator password.
;  - Profiles are not kept with the program but in %APPDATA%\HeirFolder (src/server/launcher.ts).
;    Updating and uninstalling leave them alone.
;  - Before there was an installer, people ran HeirFolder.exe from any folder, with a "data" folder
;    beside it. If this installer is run from that same folder (usually Downloads), it copies those
;    profiles to their new home. The originals are never changed.

#ifndef AppVersion
  #define AppVersion "0.0.0-dev"
#endif
#define NumericVersion Copy(AppVersion, 1, Pos("-", AppVersion + "-") - 1)

[Setup]
; Never change AppId: it's how Windows knows a new version replaces the old one.
AppId={{6E0B8C0D-3C1C-4B5B-9C53-6D0B6F1C2A77}
AppName=HeirFolder
AppVersion={#AppVersion}
AppVerName=HeirFolder {#AppVersion}
AppPublisher=HeirFolder
AppPublisherURL=https://ameriscottesting.github.io/heirfolder/
VersionInfoVersion={#NumericVersion}
PrivilegesRequired=lowest
MinVersion=10.0
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DefaultDirName={localappdata}\Programs\HeirFolder
DisableDirPage=yes
DisableProgramGroupPage=yes
; HeirFolder has to be closed first, which NextButtonClick below asks for in plain words.
CloseApplications=no
OutputDir=..\dist
OutputBaseFilename=HeirFolder-Setup
SetupIconFile=..\build-assets\heirfolder.ico
UninstallDisplayIcon={app}\HeirFolder.exe
UninstallDisplayName=HeirFolder
WizardStyle=modern
WizardImageFile=wizard-side.png
WizardSmallImageFile=wizard-corner.png
Compression=lzma2
SolidCompression=yes

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"

[Messages]
WizardReady=Install HeirFolder
ReadyLabel1=HeirFolder keeps an encrypted record of what you own, for you and your family.
ReadyLabel2a=Choose Install to continue.
ReadyLabel2b=Choose Install to continue.
FinishedHeadingLabel=HeirFolder is installed
FinishedLabel=Open it any time from the HeirFolder icon on your desktop or in the Start menu.
ClickFinish=
ConfirmUninstall=Remove %1 from this computer?%n%nYour profiles will be kept, still encrypted, in case you install it again.
UninstalledAll=%1 was removed.%n%nYour encrypted profiles are still in the HeirFolder folder inside AppData\Roaming. Delete that folder if you don't want them any more.

[Files]
Source: "..\dist\HeirFolder.exe"; DestDir: "{app}"; Flags: ignoreversion
; Profiles from before the installer. The profile list goes last: until it's there, nothing counts
; as moved, so a copy that was cut short is simply made again next time.
Source: "{code:OldDataDir}\*.kinfolio.json"; DestDir: "{userappdata}\HeirFolder"; Check: HasOldData; Flags: external skipifsourcedoesntexist ignoreversion uninsneveruninstall
Source: "{code:OldDataDir}\sync.json"; DestDir: "{userappdata}\HeirFolder"; Check: HasOldData; Flags: external skipifsourcedoesntexist ignoreversion uninsneveruninstall
Source: "{code:OldDataDir}\shared.json"; DestDir: "{userappdata}\HeirFolder"; Check: HasOldData; Flags: external skipifsourcedoesntexist ignoreversion uninsneveruninstall
Source: "{code:OldDataDir}\google-client.json"; DestDir: "{userappdata}\HeirFolder"; Check: HasOldData; Flags: external skipifsourcedoesntexist ignoreversion uninsneveruninstall
Source: "{code:OldDataDir}\google-token.json"; DestDir: "{userappdata}\HeirFolder"; Check: HasOldData; Flags: external skipifsourcedoesntexist ignoreversion uninsneveruninstall
Source: "{code:OldDataDir}\profiles.json"; DestDir: "{userappdata}\HeirFolder"; Check: HasOldData; Flags: external ignoreversion uninsneveruninstall

[Icons]
Name: "{userdesktop}\HeirFolder"; Filename: "{app}\HeirFolder.exe"; WorkingDir: "{app}"
Name: "{userprograms}\HeirFolder"; Filename: "{app}\HeirFolder.exe"; WorkingDir: "{app}"

[Run]
Filename: "{app}\HeirFolder.exe"; Description: "Open HeirFolder now"; Flags: postinstall nowait skipifsilent

[UninstallDelete]
; The window's own browser files (src/server/app-window.ts). They hold no profiles.
Type: filesandordirs; Name: "{localappdata}\HeirFolder"

[Code]
var
  OldData: String;

function InitializeSetup: Boolean;
var
  Beside: String;
begin
  Beside := ExpandConstant('{src}\data');
  // Only into an empty home: profiles already in use there are never replaced.
  if FileExists(Beside + '\profiles.json') and
     not FileExists(ExpandConstant('{userappdata}\HeirFolder\profiles.json')) then
    OldData := Beside;
  Result := True;
end;

function HasOldData: Boolean;
begin
  Result := OldData <> '';
end;

function OldDataDir(Param: String): String;
begin
  Result := OldData;
end;

function UpdateReadyMemo(Space, NewLine, MemoUserInfoInfo, MemoDirInfo, MemoTypeInfo, MemoComponentsInfo, MemoGroupInfo, MemoTasksInfo: String): String;
begin
  Result := 'You will get a HeirFolder icon on your desktop and in the Start menu.';
  if HasOldData then
    Result := Result + NewLine + NewLine +
      'Your HeirFolder profiles were found in:' + NewLine + Space + OldData + NewLine +
      'They will be copied to the installed app. The originals stay where they are.';
end;

// Asks Windows whether HeirFolder is open. HeirFolder has no window of its own to look for (Edge
// shows it), so this looks for the program. If Windows can't say, carry on: replacing a program
// that's in use fails with Windows' own message, and changes nothing.
function HeirFolderIsOpen: Boolean;
var
  Locator, Service, Found: Variant;
begin
  Result := False;
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Service := Locator.ConnectServer('.', 'root\CIMV2');
    Found := Service.ExecQuery(
      'SELECT ProcessId FROM Win32_Process WHERE Name = ''HeirFolder.exe'' OR Name = ''Kinfolio.exe''');
    Result := Found.Count > 0;
  except
    Log('Could not check whether HeirFolder is open: ' + GetExceptionMessage);
  end;
end;

// True once HeirFolder is closed, False if the person gives up (or there's nobody to ask).
function WaitUntilClosed: Boolean;
begin
  Result := True;
  while Result and HeirFolderIsOpen do
    Result := SuppressibleMsgBox('HeirFolder is open.' + #13#10#13#10 +
      'Close its window, wait a few seconds while it finishes saving, then choose Retry.',
      mbInformation, MB_RETRYCANCEL, IDCANCEL) = IDRETRY;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := (CurPageID <> wpReady) or WaitUntilClosed;
end;

function InitializeUninstall: Boolean;
begin
  Result := WaitUntilClosed;
end;
