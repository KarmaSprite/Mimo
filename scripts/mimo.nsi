Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor zlib
!include "LogicLib.nsh"
!include "x64.nsh"
!include "MUI2.nsh"
!define LINK "mimo 预览版"
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\mimo-preview"
!define APPKEY "Software\Classes\AppUserModelId\local.deskplan.desktop.preview"
!define RUNTIME "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
!define MUI_ICON "..\src-tauri\icons\icon.ico"
!define MUI_UNICON "..\src-tauri\icons\icon.ico"
Name "mimo ${DISPLAY_VERSION} 预览版"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\mimo-preview"
VIProductVersion "${NUMERIC_VERSION}"
VIFileVersion "${NUMERIC_VERSION}"
VIAddVersionKey "ProductVersion" "${DISPLAY_VERSION}"
VIAddVersionKey "ProductName" "mimo"
VIAddVersionKey "FileDescription" "mimo 预览版安装程序"
VIAddVersionKey "FileVersion" "${DISPLAY_VERSION}"
VIAddVersionKey "LegalCopyright" "mimo"
!define MUI_WELCOMEPAGE_TEXT "此版本仅供本人本地验收。$\r$\n$\r$\n安装到当前用户的 Programs\mimo-preview。使用独立的预览版数据目录。请先从托盘彻底退出其他 mimo 版本。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  SetShellVarContext current
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\mimo-preview"
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "此版本需要 64 位 Windows。" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  SetRegView 32
  ReadRegStr $0 HKLM "${RUNTIME}" "pv"
  ${If} $0 == ""
    ReadRegStr $0 HKCU "${RUNTIME}" "pv"
  ${EndIf}
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    MessageBox MB_OK|MB_ICONSTOP "请先安装 Microsoft Edge WebView2 运行时，再重新启动安装程序。" /SD IDOK
    SetErrorLevel 3
    Abort
  ${EndIf}
  SetRegView 64
  ReadRegStr $1 HKCU "${UNKEY}" "UninstallString"
  ReadRegStr $2 HKCU "${APPKEY}" "DisplayName"
  ${If} ${FileExists} "$INSTDIR\*.*"
  ${OrIf} ${FileExists} "$SMPROGRAMS\${LINK}.lnk"
  ${OrIf} $1 != ""
  ${OrIf} $2 != ""
    MessageBox MB_OK|MB_ICONSTOP "预览版目录或快捷方式已存在。请从托盘彻底退出后，卸载旧预览版。卸载会保留备忘数据。" /SD IDOK
    SetErrorLevel 4
    Abort
  ${EndIf}
FunctionEnd

Section
  ClearErrors
  SetOutPath "$INSTDIR"
  SetOverwrite off
  File "${PAYLOAD}\mimo.exe"
  File "${PAYLOAD}\README.txt"
  File "${PAYLOAD}\THIRD-PARTY.txt"
  File "${PAYLOAD}\评委示例.mimo.json"
  File "..\src-tauri\icons\icon.ico"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  CreateShortcut "$SMPROGRAMS\${LINK}.lnk" "$INSTDIR\mimo.exe" "" "$INSTDIR\mimo.exe" 0
  WriteRegStr HKCU "${APPKEY}" "DisplayName" "mimo 预览版"
  WriteRegStr HKCU "${APPKEY}" "IconUri" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "${UNKEY}" "DisplayName" "mimo 预览版"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "${DISPLAY_VERSION}"
  WriteRegStr HKCU "${UNKEY}" "Publisher" "mimo"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\mimo.exe"
  WriteRegStr HKCU "${UNKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1
  IfErrors 0 done
    MessageBox MB_OK|MB_ICONSTOP "安装未能完成。请检查权限与磁盘空间。" /SD IDOK
    SetErrorLevel 5
    Abort
  done:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  SetRegView 64
  ReadRegStr $0 HKCU "${UNKEY}" "InstallLocation"
  GetFullPathName /SHORT $1 "$INSTDIR"
  GetFullPathName /SHORT $2 "$LOCALAPPDATA\Programs\mimo-preview"
  ${If} $1 != $2
  ${OrIf} $0 != "$LOCALAPPDATA\Programs\mimo-preview"
  ${OrIf} $1 == ""
    SetErrorLevel 6
    Abort
  ${EndIf}
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\mimo-preview"
  ClearErrors
  Delete "$INSTDIR\mimo.exe"
  IfErrors 0 closeok
    MessageBox MB_OK|MB_ICONSTOP "请先从托盘彻底退出 mimo，再卸载。" /SD IDOK
    SetErrorLevel 7
    Abort
  closeok:
  Delete "$SMPROGRAMS\${LINK}.lnk"
  Delete "$INSTDIR\README.txt"
  Delete "$INSTDIR\THIRD-PARTY.txt"
  Delete "$INSTDIR\评委示例.mimo.json"
  Delete "$INSTDIR\icon.ico"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${UNKEY}"
  DeleteRegKey HKCU "${APPKEY}"
SectionEnd
