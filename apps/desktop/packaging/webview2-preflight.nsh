!ifndef CLAWEN_WEBVIEW2_PREFLIGHT
!define CLAWEN_WEBVIEW2_PREFLIGHT
!include "LogicLib.nsh"
!include "WordFunc.nsh"

; Microsoft's documented Evergreen Runtime registration:
; https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution#detect-if-a-webview2-runtime-is-already-installed
!define WEBVIEW2_CLIENT_KEY "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

; Registration is present if either independently checked scope has a version > zero.
; A stale registration or damaged runtime is beyond this registry-only preflight.
!macro WebView2RegistrationAvailable machineVersion userVersion result
    ${VersionCompare} "${machineVersion}" "0.0.0.0" ${result}

    ${If} ${result} != 1
      ${VersionCompare} "${userVersion}" "0.0.0.0" ${result}
    ${EndIf}

    ${If} ${result} != 1
      StrCpy ${result} 0
    ${EndIf}
!macroend
!endif
