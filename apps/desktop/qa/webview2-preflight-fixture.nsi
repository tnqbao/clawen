Unicode true
!addincludedir "../packaging"
!include "webview2-preflight.nsh"
Name "Clawen WebView2 preflight fixture"
OutFile "webview2-preflight-fixture.exe"
RequestExecutionLevel user
SilentInstall silent

!macro Expect machineVersion userVersion expected
    !insertmacro WebView2RegistrationAvailable "${machineVersion}" "${userVersion}" $0
    ${If} $0 != ${expected}
      SetErrorLevel 1
      Quit
    ${EndIf}
!macroend

Section
    !insertmacro Expect "" "" 0
    !insertmacro Expect "0.0.0.0" "" 0
    !insertmacro Expect "" "0.0.0.0" 0
    !insertmacro Expect "0.0.0.0" "0.0.0.0" 0
    !insertmacro Expect "133.0.3065.92" "" 1
    !insertmacro Expect "" "133.0.3065.92" 1
    !insertmacro Expect "0.0.0.0" "133.0.3065.92" 1
    !insertmacro Expect "133.0.3065.92" "0.0.0.0" 1
    !insertmacro Expect "126.0.2592.87" "133.0.3065.92" 1
    SetErrorLevel 0
SectionEnd
