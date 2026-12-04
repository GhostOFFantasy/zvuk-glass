; Дополнения к установщику Tauri.
;
; Переход с Electron-версии (1.x): она сама скачивает этот установщик через electron-updater
; и запускает его как "Setup.exe --updated /S [--force-run]". Старую копию тихо удаляем,
; настройки, вход и свои файлы остаются в %APPDATA%\Zvuk Glass.
;
; Переход с Tauri Zvuk Glass: до 4.3.6 смена имени продукта создавала вторую установку.
; Здесь выбираем существующий каталог и заменяем программу на месте. Папки данных не затрагиваются.
;
; Выбор папки совпадает с installed_copy() в Rust: из двух записей берём самую новую по DisplayVersion.
; Вторую установку после успешной установки отправляем на пенсию: убираем её запись из реестра и
; перенаправляем ярлыки, которые указывали на её папку, на новый EXE. Саму папку не удаляем.

Var /GLOBAL ZG_DEFAULT_DIR
Var /GLOBAL ZG_NOVA_DIR
Var /GLOBAL ZG_NOVA_VER
Var /GLOBAL ZG_GLASS_DIR
Var /GLOBAL ZG_GLASS_VER
Var /GLOBAL ZG_RETIRE_DIR
Var /GLOBAL ZG_NOVA_KEY
Var /GLOBAL ZG_GLASS_KEY
Var /GLOBAL ZG_TMP
Var /GLOBAL ZG_CH
Var /GLOBAL ZG_DIGIT
Var /GLOBAL ZG_IDX
Var /GLOBAL ZG_C1
Var /GLOBAL ZG_C2
Var /GLOBAL ZG_C3
Var /GLOBAL ZG_C4
Var /GLOBAL ZG_ACC
Var /GLOBAL ZG_ACC2

; Снимает кавычки вокруг InstallLocation и завершающий слэш: Tauri пишет путь по-разному.
!macro ZG_UNQUOTE value
  StrCpy $R1 ${value} 1
  ${If} $R1 == '"'
    StrCpy ${value} ${value} "" 1
  ${EndIf}
  StrCpy $R1 ${value} 1 -1
  ${If} $R1 == '"'
    StrCpy ${value} ${value} -1
  ${EndIf}
  StrCpy $R1 ${value} 1 -1
  ${If} $R1 == '\'
    StrCpy ${value} ${value} -1
  ${EndIf}
!macroend

; Читает InstallLocation ($R0) и DisplayVersion ($R1) записи об установке.
!macro ZG_READ_ENTRY name
  ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${name}" "InstallLocation"
  !insertmacro ZG_UNQUOTE $R0
  ReadRegStr $R1 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${name}" "DisplayVersion"
!macroend

; Цифра ли это: $ZG_DIGIT = 1 или 0.
!macro ZG_IS_DIGIT ch res
  StrCpy ${res} "0"
  ${If} ${ch} == "0"
    StrCpy ${res} "1"
  ${ElseIf} ${ch} == "1"
    StrCpy ${res} "1"
  ${ElseIf} ${ch} == "2"
    StrCpy ${res} "1"
  ${ElseIf} ${ch} == "3"
    StrCpy ${res} "1"
  ${ElseIf} ${ch} == "4"
    StrCpy ${res} "1"
  ${ElseIf} ${ch} == "5"
    StrCpy ${res} "1"
  ${ElseIf} ${ch} == "6"
    StrCpy ${res} "1"
  ${ElseIf} ${ch} == "7"
    StrCpy ${res} "1"
  ${ElseIf} ${ch} == "8"
    StrCpy ${res} "1"
  ${ElseIf} ${ch} == "9"
    StrCpy ${res} "1"
  ${EndIf}
!macroend

; Числовой ключ версии «4.3.6» → 4*100000000 + 3*1000000 + 6*1000 + 0.
; Хвост вроде «-beta» отбрасывается, пустая версия даёт 0. Ключ помещается в 32 бита.
!macro ZG_VER_KEY out in
  StrCpy $ZG_TMP ${in}
  StrCpy $ZG_C1 "0"
  StrCpy $ZG_C2 "0"
  StrCpy $ZG_C3 "0"
  StrCpy $ZG_C4 "0"
  StrCpy $ZG_IDX "1"
  ${Do}
    StrCpy $ZG_CH $ZG_TMP 1
    ${If} $ZG_CH == ""
      ${Break}
    ${EndIf}
    ${If} $ZG_CH == "."
      IntOp $ZG_IDX $ZG_IDX + 1
      ${If} $ZG_IDX > 4
        ${Break}
      ${EndIf}
      StrCpy $ZG_TMP $ZG_TMP "" 1
      ${Continue}
    ${EndIf}
    !insertmacro ZG_IS_DIGIT $ZG_CH $ZG_DIGIT
    ${If} $ZG_DIGIT == "0"
      ${Break}
    ${EndIf}
    ${If} $ZG_IDX == 1
      IntOp $ZG_C1 $ZG_C1 * 10
      IntOp $ZG_C1 $ZG_C1 + $ZG_CH
    ${ElseIf} $ZG_IDX == 2
      IntOp $ZG_C2 $ZG_C2 * 10
      IntOp $ZG_C2 $ZG_C2 + $ZG_CH
    ${ElseIf} $ZG_IDX == 3
      IntOp $ZG_C3 $ZG_C3 * 10
      IntOp $ZG_C3 $ZG_C3 + $ZG_CH
    ${Else}
      IntOp $ZG_C4 $ZG_C4 * 10
      IntOp $ZG_C4 $ZG_C4 + $ZG_CH
    ${EndIf}
    StrCpy $ZG_TMP $ZG_TMP "" 1
  ${Loop}
  ${If} $ZG_C1 > 20
    StrCpy $ZG_C1 "20"
  ${EndIf}
  ${If} $ZG_C2 > 99
    StrCpy $ZG_C2 "99"
  ${EndIf}
  ${If} $ZG_C3 > 999
    StrCpy $ZG_C3 "999"
  ${EndIf}
  ${If} $ZG_C4 > 99
    StrCpy $ZG_C4 "99"
  ${EndIf}
  IntOp $ZG_ACC $ZG_C1 * 100000000
  IntOp $ZG_ACC2 $ZG_C2 * 1000000
  IntOp $ZG_ACC $ZG_ACC + $ZG_ACC2
  IntOp $ZG_ACC2 $ZG_C3 * 1000
  IntOp $ZG_ACC $ZG_ACC + $ZG_ACC2
  IntOp $ZG_ACC $ZG_ACC + $ZG_C4
  StrCpy ${out} $ZG_ACC
!macroend

; Ярлыки, указывающие на старую папку, перенаправляем на новый EXE: закрепления и меню «Пуск» продолжают работать.
; По имени ярлыки не трогаем: пользователь мог их переименовать, а «Zvuk Glass.lnk» уже может указывать на Zvuk Nova.
!macro ZG_REPOINT_SHORTCUTS oldDir
  nsExec::ExecToLog "powershell -NoProfile -NonInteractive -Command $\"$$dirs=@('$SMPROGRAMS','$DESKTOP','$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar'); $$sh=New-Object -ComObject WScript.Shell; foreach($$d in $$dirs){ if(Test-Path -LiteralPath $$d){ Get-ChildItem -LiteralPath $$d -Force -Filter *.lnk -Recurse -Depth 1 -ErrorAction SilentlyContinue | ForEach-Object { $$sc=$$sh.CreateShortcut($$_.FullName); if($$sc.TargetPath -like '${oldDir}\*'){ $$sc.TargetPath='$INSTDIR\zvuk-glass.exe'; $$sc.WorkingDirectory='$INSTDIR'; $$sc.Save() } } } }$\""
  Pop $R8
!macroend

!macro NSIS_HOOK_PREINSTALL
  StrCpy $ZG_DEFAULT_DIR $INSTDIR
  StrCpy $ZG_NOVA_DIR ""
  StrCpy $ZG_NOVA_VER ""
  StrCpy $ZG_GLASS_DIR ""
  StrCpy $ZG_GLASS_VER ""
  StrCpy $ZG_RETIRE_DIR ""

  ; Обе записи об установке. Годится только папка, в которой реально лежит программа.
  !insertmacro ZG_READ_ENTRY "Zvuk Nova"
  ${If} ${FileExists} "$R0\zvuk-glass.exe"
    StrCpy $ZG_NOVA_DIR $R0
    StrCpy $ZG_NOVA_VER $R1
  ${EndIf}
  !insertmacro ZG_READ_ENTRY "Zvuk Glass"
  ${If} ${FileExists} "$R0\zvuk-glass.exe"
    StrCpy $ZG_GLASS_DIR $R0
    StrCpy $ZG_GLASS_VER $R1
  ${EndIf}

  ; Самая новая версия. При равных версиях остаётся приоритет имени Zvuk Nova.
  StrCpy $R9 ""
  ${If} $ZG_NOVA_DIR != ""
  ${AndIf} $ZG_GLASS_DIR != ""
    !insertmacro ZG_VER_KEY $ZG_NOVA_KEY $ZG_NOVA_VER
    !insertmacro ZG_VER_KEY $ZG_GLASS_KEY $ZG_GLASS_VER
    ${If} $ZG_NOVA_KEY >= $ZG_GLASS_KEY
      StrCpy $R9 $ZG_NOVA_DIR
      StrCpy $ZG_RETIRE_DIR $ZG_GLASS_DIR
    ${Else}
      StrCpy $R9 $ZG_GLASS_DIR
      StrCpy $ZG_RETIRE_DIR $ZG_NOVA_DIR
    ${EndIf}
  ${ElseIf} $ZG_NOVA_DIR != ""
    StrCpy $R9 $ZG_NOVA_DIR
  ${ElseIf} $ZG_GLASS_DIR != ""
    StrCpy $R9 $ZG_GLASS_DIR
  ${EndIf}

  ${If} $R9 != ""
  ${AndIf} $R9 != $INSTDIR
    StrCpy $INSTDIR $R9
    ; SetOutPath в шаблоне уже выполнен до этого hook: повторяем обязательно.
    SetOutPath $INSTDIR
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
  ; Запись старого имени, указывающая на ту же папку, что и новая установка, больше не нужна.
  ${If} $ZG_GLASS_DIR != ""
  ${AndIf} $ZG_GLASS_DIR == $INSTDIR
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Zvuk Glass"
  ${EndIf}

  ; Вторая установка в другой папке: убираем её запись и перенаправляем ярлыки на новый EXE.
  ; Запись Zvuk Nova установщик уже перезаписал на новую папку, поэтому удаляем только запись старого имени.
  ${If} $ZG_RETIRE_DIR != ""
  ${AndIf} $ZG_RETIRE_DIR != $INSTDIR
    ${If} $ZG_RETIRE_DIR == $ZG_GLASS_DIR
      DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Zvuk Glass"
    ${EndIf}
    !insertmacro ZG_REPOINT_SHORTCUTS $ZG_RETIRE_DIR
  ${EndIf}

  ; Каталог нового имени, созданный до hook, удаляем только если он пуст.
  ; Делаем это после установки: при сбое копирования файлов ничего не теряется.
  ${If} $ZG_DEFAULT_DIR != $INSTDIR
    RMDir "$ZG_DEFAULT_DIR"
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
