; GongWeiDaZi（工位搭子）安装器 hooks：注册 gongweidazi:// URL 协议（用户级 HKCU，与 installMode:currentUser 一致）
; 安装后写注册表；卸载时整键清理。运行时 deep_link::ensure_registered 仍作幂等兜底（覆盖 dev exe 与升级路径变化）。
; 注意：NSIS 字符串中内嵌双引号需用单引号包裹整值。

!macro NSIS_HOOK_PREINSTALL
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; 协议默认值 + URL Protocol 标记
  WriteRegStr HKCU "Software\Classes\gongweidazi" "" "URL:工位搭子"
  WriteRegStr HKCU "Software\Classes\gongweidazi" "URL Protocol" ""
  ; shell\open\command = "安装目录\GongWeiDaZi.exe" "%1"
  WriteRegStr HKCU "Software\Classes\gongweidazi\shell\open\command" "" '"$INSTDIR\GongWeiDaZi.exe" "%1"'
  ; 装完自动拉起：文件替换完成后执行（与 install_update 里 app.exit 的时序竞态消除——此时旧 exe 已可被覆盖/已退出）。
  ; 双引号包路径传给 shell（open verb），新版单实例插件保证只起一份。
  ExecShell 'open' '"$INSTDIR\GongWeiDaZi.exe"'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; 卸载：删除整棵 gongweidazi 协议键
  DeleteRegKey HKCU "Software\Classes\gongweidazi"
!macroend
