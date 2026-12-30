Unicode true
!include "MUI2.nsh"
!include "x64.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "webview2-preflight.nsh"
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
!insertmacro MUI_LANGUAGE "Vietnamese"

LangString RequiresX64 ${LANG_ENGLISH} "Clawen requires 64-bit Windows."
LangString RequiresX64 ${LANG_VIETNAMESE} "Clawen yêu cầu Windows 64-bit."
LangString RequiresWebView2 ${LANG_ENGLISH} "Clawen needs Microsoft Edge WebView2 Runtime. Installation has stopped.$\r$\n$\r$\nInstall the Evergreen Runtime for your Windows architecture from https://developer.microsoft.com/microsoft-edge/webview2/ and then run Clawen Setup again."
LangString RequiresWebView2 ${LANG_VIETNAMESE} "Clawen cần Microsoft Edge WebView2 Runtime. Quá trình cài đặt đã dừng.$\r$\n$\r$\nHãy cài Evergreen Runtime phù hợp với kiến trúc Windows từ https://developer.microsoft.com/microsoft-edge/webview2/ rồi chạy lại bộ cài Clawen."

Function .onInit
    !insertmacro MUI_LANGDLL_DISPLAY

    ${IfNot} ${RunningX64}
      MessageBox MB_ICONSTOP|MB_OK "$(RequiresX64)" /SD IDOK
      SetErrorLevel 2
      Abort
    ${EndIf}

    SetShellVarContext current
    ; Microsoft documents HKLM in the 32-bit registry view on 64-bit Windows;
    ; HKCU\Software is shared between views.
    SetRegView 32
    ReadRegStr $0 HKLM "${WEBVIEW2_CLIENT_KEY}" "pv"
    ReadRegStr $1 HKCU "${WEBVIEW2_CLIENT_KEY}" "pv"
    SetRegView 64
    !insertmacro WebView2RegistrationAvailable $0 $1 $2

    ${If} $2 != 1
      MessageBox MB_ICONSTOP|MB_OK "$(RequiresWebView2)" /SD IDOK
      SetErrorLevel 2
      Abort
    ${EndIf}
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
