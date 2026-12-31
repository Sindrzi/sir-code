; Sir Code's own pages in the installer and the uninstaller.
;
; Install: a shortcut on the desktop, and "Update automatically", on unless an earlier choice says otherwise.
; It lands in %APPDATA%\Sir Code\updates.json, the file electron/updates.mjs
; reads and Settings changes, so there is one choice and not two.
;
; Uninstall: what to keep. Everything stays unless its box is cleared; the app
; itself removes the rest (electron/uninstallData.mjs) while it is still there.
; Silent runs, which every update is, ask nothing and remove nothing.

!include nsDialogs.nsh
!include LogicLib.nsh
; For _CHECK_APP_RUNNING: with a check of our own, electron-builder leaves these out.
!include getProcessInfo.nsh
Var pid

; Closing the window leaves Sir Code running in the tray, and killing it could
; cut a write to its database short. So it is asked to quit first; what the
; installer does otherwise follows for one that does not.
!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  ${IfNot} ${isUpdated}
  ${AndIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
    ${If} $R0 == 0
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK quitApp
      Quit
      quitApp:
      DetailPrint "$(appClosing)"
      Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --quit'
      StrCpy $R1 0
      ${DoWhile} $R1 < 20
        Sleep 500
        !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
        ${If} $R0 != 0
          ${ExitDo}
        ${EndIf}
        IntOp $R1 $R1 + 1
      ${Loop}
      ClearErrors
    ${EndIf}
  ${EndIf}
  !insertmacro _CHECK_APP_RUNNING
!macroend

!macro customHeader
  LangString updatesTitle ${LANG_ENGLISH} "Shortcut and updates"
  LangString updatesSubtitle ${LANG_ENGLISH} "Choose how Sir Code is set up."
  LangString desktopBox ${LANG_ENGLISH} "Add a shortcut to the desktop"
  LangString desktopText ${LANG_ENGLISH} "Sir Code is also in the Start menu, in Windows search and in Installed apps."
  LangString updatesBox ${LANG_ENGLISH} "Update automatically (recommended)"
  LangString updatesText ${LANG_ENGLISH} "New versions are downloaded in the background and installed when you quit Sir Code.$\r$\n$\r$\nWithout this, Sir Code only shows that there is a new version and you decide when to install it. You can change this later in Settings, Updates."
  LangString keepTitle ${LANG_ENGLISH} "What should stay on this computer?"
  LangString keepSubtitle ${LANG_ENGLISH} "Sir Code is removed. Clear a box to delete that too."
  LangString keepChats ${LANG_ENGLISH} "Chats, projects, memory and your profile"
  LangString keepSettings ${LANG_ENGLISH} "Settings and the sign-ins of the built-in browser"
  LangString keepKeys ${LANG_ENGLISH} "API keys and secrets"
  LangString keepModels ${LANG_ENGLISH} "Downloaded speech and search models"
  LangString keepNote ${LANG_ENGLISH} "What stays is there again when you install Sir Code later. Your own files, also those in the Sir Code Workspace folder, are never deleted."
  LangString keepSure ${LANG_ENGLISH} "What you cleared is deleted for good and cannot be brought back. Continue?"
  LangString keepFailed ${LANG_ENGLISH} "Some of the data could not be deleted. You can delete the folder yourself:"

  !ifdef LANG_POLISH
    LangString updatesTitle ${LANG_POLISH} "Skrót i aktualizacje"
    LangString updatesSubtitle ${LANG_POLISH} "Wybierz, jak ustawić Sir Code."
    LangString desktopBox ${LANG_POLISH} "Dodaj skrót na pulpicie"
    LangString desktopText ${LANG_POLISH} "Sir Code znajdziesz też w menu Start, w wyszukiwarce Windows i w zainstalowanych aplikacjach."
    LangString updatesBox ${LANG_POLISH} "Aktualizuj automatycznie (zalecane)"
    LangString updatesText ${LANG_POLISH} "Nowe wersje pobierają się w tle i instalują, gdy wyłączysz Sir Code.$\r$\n$\r$\nBez tego Sir Code tylko pokazuje, że jest nowa wersja, a Ty decydujesz, kiedy ją zainstalować. Zmienisz to później w Settings, Updates."
    LangString keepTitle ${LANG_POLISH} "Co ma zostać na tym komputerze?"
    LangString keepSubtitle ${LANG_POLISH} "Sir Code zostanie usunięty. Odznacz to, co też usunąć."
    LangString keepChats ${LANG_POLISH} "Czaty, projekty, pamięć i Twój profil"
    LangString keepSettings ${LANG_POLISH} "Ustawienia i logowania z wbudowanej przeglądarki"
    LangString keepKeys ${LANG_POLISH} "Klucze API i sekrety"
    LangString keepModels ${LANG_POLISH} "Pobrane modele mowy i wyszukiwania"
    LangString keepNote ${LANG_POLISH} "To, co zostanie, wróci po ponownej instalacji Sir Code. Twoje własne pliki, także te w folderze Sir Code Workspace, nigdy nie są usuwane."
    LangString keepSure ${LANG_POLISH} "Odznaczone dane zostaną usunięte na zawsze i nie da się ich odzyskać. Kontynuować?"
    LangString keepFailed ${LANG_POLISH} "Części danych nie udało się usunąć. Możesz sam usunąć folder:"
  !endif
!macroend

!ifndef BUILD_UNINSTALLER

Var AutoUpdate
Var AutoUpdateBox
Var DesktopLink
Var DesktopLinkBox
Var HadDesktopLink

; $APPDATA is everyone's folder in an installation for all users; the choice is the person's.
!macro asPerson
  SetShellVarContext current
!macroend
!macro asInstalled
  ${If} $installMode == "all"
    SetShellVarContext all
  ${EndIf}
!macroend

!macro customInit
  ; Set again as it was; someone who deleted the shortcut does not get it back.
  StrCpy $DesktopLink ${BST_CHECKED}
  ReadRegStr $HadDesktopLink HKCU "${INSTALL_REGISTRY_KEY}" DesktopShortcut
  ${If} $HadDesktopLink == ""
    ReadRegStr $HadDesktopLink HKLM "${INSTALL_REGISTRY_KEY}" DesktopShortcut
  ${EndIf}
  ${If} $HadDesktopLink == "false"
    StrCpy $DesktopLink ${BST_UNCHECKED}
  ${ElseIf} $HadDesktopLink == "true"
  ${AndIfNot} ${FileExists} "$DESKTOP\${SHORTCUT_NAME}.lnk"
    StrCpy $DesktopLink ${BST_UNCHECKED}
  ${EndIf}
  StrCpy $AutoUpdate ${BST_CHECKED}
  !insertmacro asPerson
  ; {"auto":false}
  ClearErrors
  FileOpen $0 "$APPDATA\Sir Code\updates.json" r
  ${IfNot} ${Errors}
    FileRead $0 $1
    FileClose $0
    ${If} $1 == '{"auto":false}'
      StrCpy $AutoUpdate ${BST_UNCHECKED}
    ${EndIf}
  ${EndIf}
  ; The entry of a copy that ran from its source folder leads to its chats, and
  ; this installation replaces it (electron/main.mjs, offerOldChats).
  ${If} ${FileExists} "$SMPROGRAMS\Sir Code.lnk"
  ${AndIfNot} ${FileExists} "$APPDATA\Sir Code\source.lnk"
    CreateDirectory "$APPDATA\Sir Code"
    CopyFiles /SILENT "$SMPROGRAMS\Sir Code.lnk" "$APPDATA\Sir Code\source.lnk"
  ${EndIf}
  ClearErrors
  !insertmacro asInstalled
!macroend

!macro customPageAfterChangeDir
  Page custom updatesPage updatesLeave

  Function updatesPage
    ${If} ${isUpdated}
      Abort
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "$(updatesTitle)" "$(updatesSubtitle)"
    nsDialogs::Create 1018
    Pop $0
    ${NSD_CreateCheckbox} 0 2u 100% 12u "$(desktopBox)"
    Pop $DesktopLinkBox
    ${NSD_SetState} $DesktopLinkBox $DesktopLink
    ${NSD_CreateLabel} 12u 16u 95% 18u "$(desktopText)"
    Pop $0
    ${NSD_CreateCheckbox} 0 42u 100% 12u "$(updatesBox)"
    Pop $AutoUpdateBox
    ${NSD_SetState} $AutoUpdateBox $AutoUpdate
    ${NSD_CreateLabel} 12u 56u 95% 70u "$(updatesText)"
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function updatesLeave
    ${NSD_GetState} $AutoUpdateBox $AutoUpdate
    ${NSD_GetState} $DesktopLinkBox $DesktopLink
  FunctionEnd
!macroend

!macro customInstall
  ${If} $DesktopLink == ${BST_CHECKED}
    ; An update leaves the shortcut as it is.
    ${IfNot} ${isUpdated}
      CreateShortCut "$DESKTOP\${SHORTCUT_NAME}.lnk" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$DESKTOP\${SHORTCUT_NAME}.lnk" "${APP_ID}"
    ${EndIf}
    WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" DesktopShortcut "true"
  ${Else}
    ; Only one that an earlier installation made, never the person's own.
    ${If} $HadDesktopLink == "true"
      Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"
    ${EndIf}
    WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" DesktopShortcut "false"
  ${EndIf}
  System::Call 'shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
  ${IfNot} ${Silent}
    !insertmacro asPerson
    CreateDirectory "$APPDATA\Sir Code"
    FileOpen $0 "$APPDATA\Sir Code\updates.json" w
    ${If} $AutoUpdate == ${BST_CHECKED}
      FileWrite $0 '{"auto":true}'
    ${Else}
      FileWrite $0 '{"auto":false}'
    ${EndIf}
    FileClose $0
    !insertmacro asInstalled
  ${EndIf}
!macroend

!else

Var RemoveKinds
Var KeepChats
Var KeepSettings
Var KeepKeys
Var KeepModels

!macro customUnInit
  StrCpy $RemoveKinds ""
!macroend

!macro unlessKept BOX KIND
  ${NSD_GetState} ${BOX} $0
  ${If} $0 != ${BST_CHECKED}
    StrCpy $RemoveKinds "$RemoveKinds${KIND},"
  ${EndIf}
!macroend

!macro customUnWelcomePage
  UninstPage custom un.keepPage un.keepLeave

  Function un.keepPage
    !insertmacro MUI_HEADER_TEXT "$(keepTitle)" "$(keepSubtitle)"
    ; Nothing is asked after this page.
    GetDlgItem $0 $HWNDPARENT 1
    SendMessage $0 ${WM_SETTEXT} 0 "STR:$(^UninstallBtn)"
    nsDialogs::Create 1018
    Pop $0
    ${NSD_CreateCheckbox} 0 4u 100% 12u "$(keepChats)"
    Pop $KeepChats
    ${NSD_CreateCheckbox} 0 20u 100% 12u "$(keepSettings)"
    Pop $KeepSettings
    ${NSD_CreateCheckbox} 0 36u 100% 12u "$(keepKeys)"
    Pop $KeepKeys
    ${NSD_CreateCheckbox} 0 52u 100% 12u "$(keepModels)"
    Pop $KeepModels
    ${NSD_Check} $KeepChats
    ${NSD_Check} $KeepSettings
    ${NSD_Check} $KeepKeys
    ${NSD_Check} $KeepModels
    ${NSD_CreateLabel} 0 76u 100% 36u "$(keepNote)"
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function un.keepLeave
    StrCpy $RemoveKinds ""
    !insertmacro unlessKept $KeepChats "chats"
    !insertmacro unlessKept $KeepSettings "settings"
    !insertmacro unlessKept $KeepKeys "keys"
    !insertmacro unlessKept $KeepModels "models"
    ${If} $RemoveKinds != ""
      MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "$(keepSure)" IDYES sure
      Abort
      sure:
    ${EndIf}
  FunctionEnd
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    ; "Start with the computer" (electron/main.mjs).
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APP_ID}"
    ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" DesktopShortcut
    ${If} $0 == "true"
      WinShell::UninstShortcut "$DESKTOP\${SHORTCUT_NAME}.lnk"
      Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"
    ${EndIf}
  ${EndIf}
  ${If} $RemoveKinds != ""
  ${AndIfNot} ${Silent}
  ${AndIfNot} ${isUpdated}
    ClearErrors
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --remove-data=$RemoveKinds' $0
    ${If} ${Errors}
    ${OrIf} $0 != 0
      SetShellVarContext current
      MessageBox MB_OK|MB_ICONINFORMATION "$(keepFailed)$\r$\n$APPDATA\Sir Code"
      ${If} $installMode == "all"
        SetShellVarContext all
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!endif
