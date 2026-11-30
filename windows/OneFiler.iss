#ifndef MyAppVersion
  #error MyAppVersion must be defined (e.g. /DMyAppVersion=1.0.5)
#endif
#ifndef SourceDir
  #error SourceDir must be defined (e.g. /DSourceDir=...)
#endif
#ifndef OutputDir
  #error OutputDir must be defined (e.g. /DOutputDir=...)
#endif

[Setup]
AppId={{9E5B1A4C-2B8F-4A9E-A5D1-7F6C4B9E2D10}
AppName=OneFiler
AppVersion={#MyAppVersion}
AppVerName=Refinio OneFiler {#MyAppVersion}
AppPublisher=REFINIO GmbH
AppPublisherURL=https://refinio.one
AppSupportURL=https://refinio.one/downloads
AppUpdatesURL=https://refinio.one/downloads
DefaultDirName={localappdata}\Programs\Refinio Filer
DefaultGroupName=Refinio Filer
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutputDir}
OutputBaseFilename=OneFiler-{#MyAppVersion}-setup
SetupIconFile={#SourceDir}\app.ico
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
CloseApplicationsFilter=Filer.exe,node.exe
RestartApplications=no
UninstallDisplayIcon={app}\Filer.exe
UninstallDisplayName=Refinio OneFiler {#MyAppVersion}

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "autostart"; Description: "Start OneFiler automatically when signing in to Windows"; GroupDescription: "Startup:"; Flags: unchecked

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Refinio Filer"; Filename: "{app}\Filer.exe"; WorkingDir: "{app}"
Name: "{userstartup}\Refinio Filer"; Filename: "{app}\Filer.exe"; Parameters: "--background"; WorkingDir: "{app}"; Tasks: autostart

[Run]
Filename: "{app}\Filer.exe"; Description: "Launch Refinio OneFiler"; Flags: nowait postinstall skipifsilent

[Code]
function IsProjFsAvailable(): Boolean;
begin
  Result := FileExists(ExpandConstant('{win}\Sysnative\ProjectedFSLib.dll'))
    or FileExists(ExpandConstant('{sys}\ProjectedFSLib.dll'));
end;

function InitializeSetup(): Boolean;
var
  ErrorCode: Integer;
  Response: Integer;
  DismPath: String;
begin
  if IsProjFsAvailable() then
  begin
    Result := True;
    Exit;
  end;

  if WizardSilent() then
  begin
    Log('Windows Projected File System (Client-ProjFS) is not enabled.');
    Result := False;
    Exit;
  end;

  Response := MsgBox(
    'OneFiler requires the Windows Projected File System optional feature (Client-ProjFS), which is not currently enabled.' + #13#10#13#10 +
    'Would you like to enable it now? (Requires administrator approval.)',
    mbConfirmation,
    MB_YESNO
  );

  if Response = IDYES then
  begin
    DismPath := ExpandConstant('{win}\Sysnative\dism.exe');
    if not FileExists(DismPath) then
      DismPath := ExpandConstant('{sys}\dism.exe');
    if ShellExec(
      'runas',
      DismPath,
      '/Online /Enable-Feature /FeatureName:Client-ProjFS /NoRestart',
      '',
      SW_SHOWNORMAL,
      ewWaitUntilTerminated,
      ErrorCode
    ) then
    begin
      if IsProjFsAvailable() then
      begin
        Result := True;
        Exit;
      end;
      MsgBox(
        'Windows Projected File System was requested, but ProjectedFSLib.dll is not available yet.' + #13#10 +
        'Restart Windows if prompted, then run this installer again.',
        mbInformation,
        MB_OK
      );
      Result := False;
      Exit;
    end;
  end;

  MsgBox(
    'Please enable the Windows Projected File System feature (Client-ProjFS) in Windows Features or via an elevated terminal:' + #13#10#13#10 +
    'dism /Online /Enable-Feature /FeatureName:Client-ProjFS' + #13#10#13#10 +
    'Then run this installer again.',
    mbError,
    MB_OK
  );
  Result := False;
end;
