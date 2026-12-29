Unicode true
!include "MUI2.nsh"
!include "x64.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!ifndef APP_VERSION
  !error "APP_VERSION must be supplied by the release build"
!endif
Name "Clawen ${APP_VERSION}"
OutFile "Clawen-Setup-${APP_VERSION}-windows-amd64.exe"
Icon "Clawen.ico"
UninstallIcon "Clawen.ico"
InstallDir "$LOCALAPPDATA\Programs\Clawen"
InstallDirRegKey HKCU "Software\Gauas\Clawen" "InstallDir"
RequestExecutionLevel user
SetCompressor zlib
SetDatablockOptimize on
VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey /LANG=1033 "ProductName" "Clawen"
VIAddVersionKey /LANG=1033 "FileDescription" "Clawen local agent workspace installer (x64)"
VIAddVersionKey /LANG=1033 "CompanyName" "Gauas"
VIAddVersionKey /LANG=1033 "FileVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Gauas"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\Clawen.exe"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
    ${IfNot} ${RunningX64}
      MessageBox MB_ICONSTOP "Clawen requires 64-bit Windows."
      Abort
    ${EndIf}
    SetShellVarContext current
    SetRegView 32
    ReadRegStr $0 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
    ${If} $0 == ""
      ReadRegStr $0 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
    ${EndIf}
    ${If} $0 == ""
      SetRegView 64
      ReadRegStr $0 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
    ${EndIf}
    ${If} $0 == ""
      ReadRegStr $0 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
    ${EndIf}
    ${If} $0 == ""
    ${OrIf} $0 == "0.0.0.0"
      MessageBox MB_ICONINFORMATION|MB_OK "Microsoft Edge WebView2 Runtime is required to launch Clawen.$\r$\nDownload it from https://developer.microsoft.com/microsoft-edge/webview2/ before running Clawen."
    ${EndIf}
    SetRegView 64
FunctionEnd

Section "Clawen"
    SetOutPath "$INSTDIR"
    SetOverwrite on
    File /oname=Clawen.exe "Clawen-${APP_VERSION}-windows-amd64.exe"
    WriteUninstaller "$INSTDIR\Uninstall.exe"
    CreateDirectory "$SMPROGRAMS\Clawen"
    CreateShortCut "$SMPROGRAMS\Clawen\Clawen.lnk" "$INSTDIR\Clawen.exe"
    CreateShortCut "$SMPROGRAMS\Clawen\Uninstall Clawen.lnk" "$INSTDIR\Uninstall.exe"
    WriteRegStr HKCU "Software\Gauas\Clawen" "InstallDir" "$INSTDIR"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Clawen" "DisplayName" "Clawen"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Clawen" "DisplayVersion" "${APP_VERSION}"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Clawen" "Publisher" "Gauas"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Clawen" "DisplayIcon" "$INSTDIR\Clawen.exe,0"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Clawen" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Clawen" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Clawen" "NoModify" 1
    WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Clawen" "NoRepair" 1
    ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
    WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Clawen" "EstimatedSize" "$0"
SectionEnd

Section "Uninstall"
    SetShellVarContext current
    SetRegView 64
    Delete "$SMPROGRAMS\Clawen\Clawen.lnk"
    Delete "$SMPROGRAMS\Clawen\Uninstall Clawen.lnk"
    RMDir "$SMPROGRAMS\Clawen"
    Delete "$INSTDIR\Clawen.exe"
    Delete "$INSTDIR\Uninstall.exe"
    RMDir "$INSTDIR"
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Clawen"
    DeleteRegKey HKCU "Software\Gauas\Clawen"
SectionEnd
