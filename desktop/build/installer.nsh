; AXA's installer additions (electron-builder NSIS, per user, no admin).
; The finish page offers "Open AXA now" (on) and "Add a shortcut to the desktop" (off).

!macro customFinishPage
  Function AXAOpenNow
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
  FunctionEnd
  Function AXADesktopShortcut
    CreateShortCut "$DESKTOP\${PRODUCT_NAME}.lnk" "$appExe" "" "$appExe" 0 "" "" "${PRODUCT_NAME}"
    WinShell::SetLnkAUMI "$DESKTOP\${PRODUCT_NAME}.lnk" "${APP_ID}"
  FunctionEnd
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_TEXT "Open AXA now"
  !define MUI_FINISHPAGE_RUN_FUNCTION "AXAOpenNow"
  !define MUI_FINISHPAGE_SHOWREADME
  !define MUI_FINISHPAGE_SHOWREADME_TEXT "Add a shortcut to the desktop"
  !define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
  !define MUI_FINISHPAGE_SHOWREADME_FUNCTION "AXADesktopShortcut"
  !insertmacro MUI_PAGE_FINISH
!macroend

; the desktop shortcut is ours, so the uninstaller removes it (not on an update)
!macro customUnInstall
  ${ifNot} ${isUpdated}
    WinShell::UninstShortcut "$DESKTOP\${PRODUCT_NAME}.lnk"
    Delete "$DESKTOP\${PRODUCT_NAME}.lnk"
  ${endIf}
!macroend
