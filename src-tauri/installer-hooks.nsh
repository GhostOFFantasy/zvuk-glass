; Дополнения к установщику Tauri.
;
; Переход с Electron-версии (1.x): она сама скачивает этот установщик через electron-updater
; и запускает его как "Setup.exe --updated /S [--force-run]". Старую копию тихо удаляем,
; настройки, вход и свои файлы остаются в %APPDATA%\Zvuk Glass.
;
; Переход с Tauri Zvuk Glass: до 4.3.6 смена имени продукта создавала вторую установку.
; Здесь выбираем существующий каталог и заменяем программу на месте. Папки данных не затрагиваются.

Var /GLOBAL ZG_DEFAULT_DIR
Var /GLOBAL ZG_MIGRATED_OLD

!macro NSIS_HOOK_PREINSTALL
  StrCpy $ZG_DEFAULT_DIR $INSTDIR
  StrCpy $ZG_MIGRATED_OLD "0"
  StrCpy $R9 ""

  ; Сначала актуальное имя продукта. InstallLocation Tauri хранится в кавычках — снимаем их.
  ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Zvuk Nova" "InstallLocation"
  StrCpy $R1 $R0 1
  ${If} $R1 == '"'
    StrCpy $R0 $R0 "" 1
  ${EndIf}
  StrCpy $R1 $R0 1 -1
  ${If} $R1 == '"'
    StrCpy $R0 $R0 -1
  ${EndIf}
  ${If} ${FileExists} "$R0\zvuk-glass.exe"
    StrCpy $R9 $R0
  ${EndIf}

  ; Если Zvuk Nova ещё не установлен, обновляем старую папку Zvuk Glass на месте.
  ${If} $R9 == ""
    ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Zvuk Glass" "InstallLocation"
    StrCpy $R1 $R0 1
    ${If} $R1 == '"'
      StrCpy $R0 $R0 "" 1
    ${EndIf}
    StrCpy $R1 $R0 1 -1
    ${If} $R1 == '"'
      StrCpy $R0 $R0 -1
    ${EndIf}
    ${If} ${FileExists} "$R0\zvuk-glass.exe"
      StrCpy $R9 $R0
      StrCpy $ZG_MIGRATED_OLD "1"
    ${EndIf}
  ${EndIf}

  ${If} $R9 != ""
  ${AndIf} $R9 != $INSTDIR
    StrCpy $INSTDIR $R9
    ; SetOutPath в шаблоне уже выполнен до этого hook: повторяем обязательно.
    SetOutPath $INSTDIR
    ; Каталог нового имени, созданный до hook, удаляем только если он пуст.
    RMDir "$ZG_DEFAULT_DIR"
  ${EndIf}

  ; Переход с Electron-версии.
  StrCpy $R9 "$LOCALAPPDATA\Programs\zvuk-glass"
  ${If} ${FileExists} "$R9\Uninstall Zvuk Glass.exe"
    nsExec::Exec 'taskkill /F /IM "Zvuk Glass.exe"'
    Pop $R8
    ; _?= — удалять на месте и дождаться окончания (иначе деинсталлятор копирует себя и возвращается сразу)
    ExecWait '"$R9\Uninstall Zvuk Glass.exe" /S _?=$R9'
    Delete "$R9\Uninstall Zvuk Glass.exe"
    RMDir /r "$R9"
  ${EndIf}
  ; запись «Zvuk Glass 1.0.0» в «Программах и компонентах», если самой программы уже нет
  ${IfNot} ${FileExists} "$R9\Uninstall Zvuk Glass.exe"
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\d07f8623-6ecd-5c41-9bb8-5cf32cdfa91c"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Старую запись удаляем только после успешной записи новой и только при замене старой папки.
  ${If} $ZG_MIGRATED_OLD == "1"
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Zvuk Glass"
  ${EndIf}

  ; electron-updater просит запустить приложение флагом --force-run (кнопка «Перезапустить»)
  ClearErrors
  ${GetOptions} $CMDLINE "--force-run" $R0
  ${IfNot} ${Errors}
    ClearErrors
    ${GetOptions} $CMDLINE "/R" $R0
    ${If} ${Errors}
      nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
    ${EndIf}
  ${EndIf}
!macroend
