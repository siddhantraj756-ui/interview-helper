Unicode true
Name "OpenCluely registration test"
OutFile "hook-test.exe"
RequestExecutionLevel user
SilentInstall silent
!include "LogicLib.nsh"
!define APP_EXECUTABLE_FILENAME "OpenCluely.exe"
!define isUpdated '$9 == 1'
!ifndef FIXTURE
!error "Use the Windows protocol test runner"
!endif
!define key "Software\OpenCluelyProtocolTest-${FIXTURE}\Protocol"
!include "hook.nsh"
Section
 StrCpy $INSTDIR "$TEMP\Test App"
 StrCpy $9 0
 WriteRegStr HKCU "${key}" "" "URL:opencluely"
 WriteRegStr HKCU "${key}" "URL Protocol" ""
 WriteRegStr HKCU "${key}\shell\open\command" "" '"$TEMP\Other App\OpenCluely.exe" "%1"'
 !insertmacro customUnInstall
 ReadRegStr $1 HKCU "${key}\shell\open\command" ""
 StrCmp $1 '"$TEMP\Other App\OpenCluely.exe" "%1"' +2
 Abort
 WriteRegStr HKCU "${key}\shell\open\command" "" '"$INSTDIR\OpenCluely.exe" "%1"'
 StrCpy $9 1
 !insertmacro customUnInstall
 ReadRegStr $1 HKCU "${key}\shell\open\command" ""
 StrCmp $1 '"$INSTDIR\OpenCluely.exe" "%1"' +2
 Abort
 StrCpy $9 0
 !insertmacro customUnInstall
 ClearErrors
 ReadRegStr $1 HKCU "${key}\shell\open\command" ""
 IfErrors +2
 Abort
 DeleteRegKey /ifempty HKCU "Software\OpenCluelyProtocolTest-${FIXTURE}"
 SetErrorLevel 0
SectionEnd
