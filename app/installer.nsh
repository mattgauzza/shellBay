; Sessions run from a copy in the data folder, so an update leaves them alone. Removing shellBay ends them.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --quit'
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "shellBay"
  ${EndIf}
!macroend
