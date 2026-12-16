; Windows locks a running program, so a new version can only be put in place after its sessions have ended.
!macro NSIS_HOOK_PREINSTALL
  nsis_tauri_utils::FindProcessCurrentUser "${MAINBINARYNAME}.exe"
  Pop $R0
  ${If} $R0 = 0
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "Installing ends every session that is running in ${PRODUCTNAME}, also when its window is closed.$\n$\nYou can reopen them afterward. Agents continue the same chat." /SD IDOK IDOK shellbay_go_on
    Quit
    shellbay_go_on:
  ${EndIf}
!macroend
