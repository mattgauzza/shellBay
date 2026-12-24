; Sessions run from a copy in the data folder, so an update leaves them alone. Removing shellBay ends them.
!macro NSIS_HOOK_POSTINSTALL
  ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --add-to-explorer'
!macroend
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --quit'
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --drop-schedule'
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --browser-off'
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "shellBay"
    DeleteRegKey HKCU "Software\Classes\Directory\shell\shellBay"
    DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\shellBay"
    DeleteRegKey HKCU "Software\Classes\Drive\shell\shellBay"
    DeleteRegKey HKCU "Software\shellBay"
  ${EndIf}
!macroend
