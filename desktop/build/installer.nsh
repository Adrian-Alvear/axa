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

; Before installing (and uninstalling): a running AXA, installed or an old portable copy, is asked to quit through
; %APPDATA%\AXA\quit-request (the app watches for it and quits cleanly), and whatever is still running after 8 s
; is ended. electron-builder's own check only looks inside the install folder, so a portable copy kept running
; and the newly installed AXA handed over to it.
!macro customCheckAppRunning
  nsExec::Exec `"$SYSDIR\cmd.exe" /C "$SYSDIR\tasklist.exe" /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /NH | "$SYSDIR\findstr.exe" /I /C:"${APP_EXECUTABLE_FILENAME}"`
  Pop $R0
  ${If} $R0 == 0
    CreateDirectory "$APPDATA\${PRODUCT_NAME}"
    FileOpen $R1 "$APPDATA\${PRODUCT_NAME}\quit-request" w
    FileWrite $R1 "update"
    FileClose $R1
    !ifndef BUILD_UNINSTALLER
      ; remember to start it again after a silent update
      FileOpen $R1 "$APPDATA\${PRODUCT_NAME}\relaunch-after-update" w
      FileClose $R1
    !endif
    DetailPrint "Asking AXA to quit…"
    StrCpy $R2 0
    ${Do}
      Sleep 500
      IntOp $R2 $R2 + 1
      nsExec::Exec `"$SYSDIR\cmd.exe" /C "$SYSDIR\tasklist.exe" /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /NH | "$SYSDIR\findstr.exe" /I /C:"${APP_EXECUTABLE_FILENAME}"`
      Pop $R0
      ${If} $R0 != 0
        ${ExitDo}
      ${EndIf}
    ${LoopUntil} $R2 >= 16
    ${If} $R0 == 0
      DetailPrint "Closing AXA…"
      nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXECUTABLE_FILENAME}"`
      Pop $R0
      Sleep 1000
    ${EndIf}
    Delete "$APPDATA\${PRODUCT_NAME}\quit-request"
  ${EndIf}
!macroend

; a silent update starts AXA again if it was running (the normal installer's last page offers "Open AXA now")
!macro customInstall
  ${If} ${FileExists} "$APPDATA\${PRODUCT_NAME}\relaunch-after-update"
    Delete "$APPDATA\${PRODUCT_NAME}\relaunch-after-update"
    ${If} ${Silent}
      ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" ""
    ${EndIf}
  ${EndIf}
!macroend

; the desktop shortcut is ours, so the uninstaller removes it (not on an update)
!macro customUnInstall
  ${ifNot} ${isUpdated}
    WinShell::UninstShortcut "$DESKTOP\${PRODUCT_NAME}.lnk"
    Delete "$DESKTOP\${PRODUCT_NAME}.lnk"
  ${endIf}
!macroend
