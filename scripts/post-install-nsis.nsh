; OpenCluely sets up its Whisper venv and .env inside %APPDATA% on first launch,
; so the installer does not bootstrap them into the install directory.

!include "Win\COM.nsh"

; Explorer can cache the old Electron icon by executable path across upgrades.
; Change only the default icon on our own links. Keep the target, arguments,
; AppUserModelID, custom icons and any user-deleted shortcuts intact.
!macro useOwlIcon link
  ${If} ${FileExists} "${link}"
    System::Store "s"
    !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
    ${If} $0 P<> 0
      ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
      ${If} $1 P<> 0
        ${IPersistFile::Load} $1 '("${link}",0).r2'
        ${If} $2 = 0
          ${IShellLink::GetPath} $0 '(.r3,${NSIS_MAX_STRLEN},0,0).r2'
          ${If} $2 = 0
          ${AndIf} $3 == "$appExe"
            ${IShellLink::GetIconLocation} $0 '(.r3,${NSIS_MAX_STRLEN},.r4).r2'
            ${If} $2 = 0
            ${AndIf} $3 == "$appExe"
            ${AndIf} $4 = 0
              ${IShellLink::SetIconLocation} $0 '("$INSTDIR\resources\listening-owl.ico",0).r2'
              ${If} $2 = 0
                ${IPersistFile::Save} $1 '("${link}",1)'
              ${EndIf}
            ${EndIf}
          ${EndIf}
        ${EndIf}
        ${IUnknown::Release} $1 ""
      ${EndIf}
      ${IUnknown::Release} $0 ""
    ${EndIf}
    System::Store "l"
    System::Call 'shell32::SHChangeNotify(i 0x2000, i 0x5, w "${link}", p 0)'
  ${EndIf}
!macroend

!macro customInstall
  ; SHCNE_UPDATEITEM, SHCNF_PATHW
  System::Call 'shell32::SHChangeNotify(i 0x2000, i 0x5, w "$appExe", p 0)'
  ${If} ${FileExists} "$INSTDIR\resources\listening-owl.ico"
    !insertmacro useOwlIcon "$newDesktopLink"
    !insertmacro useOwlIcon "$newStartMenuLink"
  ${EndIf}
!macroend

!macro customUnInstall
  ; Electron registers the callback per user on launch. A newer installation
  ; or a development build may have taken ownership since then.
  ${IfNot} ${isUpdated}
    Push $0
    !define OC_PROTOCOL_KEY "Software\Classes\opencluely"
    ReadRegStr $0 HKCU "${OC_PROTOCOL_KEY}\shell\open\command" ""
    ${If} $0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
      DeleteRegValue HKCU "${OC_PROTOCOL_KEY}\shell\open\command" ""
      DeleteRegKey /ifempty HKCU "${OC_PROTOCOL_KEY}\shell\open\command"
      DeleteRegKey /ifempty HKCU "${OC_PROTOCOL_KEY}\shell\open"
      DeleteRegKey /ifempty HKCU "${OC_PROTOCOL_KEY}\shell"
      ReadRegStr $0 HKCU "${OC_PROTOCOL_KEY}" ""
      ${If} $0 == "URL:opencluely"
        DeleteRegValue HKCU "${OC_PROTOCOL_KEY}" ""
        DeleteRegValue HKCU "${OC_PROTOCOL_KEY}" "URL Protocol"
      ${EndIf}
      DeleteRegKey /ifempty HKCU "${OC_PROTOCOL_KEY}"
      System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
    ${EndIf}
    !undef OC_PROTOCOL_KEY
    Pop $0
    ClearErrors
  ${EndIf}
!macroend
