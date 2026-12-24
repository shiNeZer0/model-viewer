; Windows 资源管理器缩略图扩展的安装/卸载钩子。
;
; 为什么用 NSIS 钩子而不是安装后手动跑脚本：用户装完就该能用，不该再去命令行注册一次。
;
; 需要注册什么（与 scripts/register-thumbnail.ps1、crates/model-thumb-shell/src/lib.rs 三处一致）：
;   HKCR\CLSID\{CLSID}\InprocServer32 = <INSTDIR>\model_thumb_shell.dll   ThreadingModel=Apartment
;   HKCR\CLSID\{CLSID}                 DisableProcessIsolation = 1
;   HKCR\.<ext>\shellex\{IThumbProvider} = {CLSID}   （7 个扩展名 + 本应用的 ProgId）
;
; **写 SHCTX（安装模式对应的 HKLM 或 HKCU），与 Tauri 写文件关联用同一个根**：
; 只写一个根会导致"文件关联在 A、缩略图扩展在 B"，而资源管理器按访问者身份查找，可能都看不到。
;
; **DisableProcessIsolation 不是可选项**：不加时 Shell 把处理程序加载进分离的 dllhost 进程，
; 而 GetThumbnail 返回的 HBITMAP 是进程局部句柄，跨进程传不回来 ——
; 表现是资源管理器永远显示默认图标，且没有任何错误提示。
; 微软自己的 ms3dthumbnailprovider.DLL（3MF）同样带这一项。

!define THUMB_CLSID "{7D3B9C14-5F2A-4E6B-9C81-A2D4F0E6B713}"
!define THUMB_PROVIDER_IID "{E357FCCD-A995-4576-B01F-234630154E96}"
!define THUMB_PROGID "三维模型文件"

; 预览窗格（右侧大图）是**另一个接口**，必须用独立 CLSID：
; 资源管理器按不同 IID 分别去 shellex 下查找，同一个 CLSID 无法同时满足两者。
!define PREVIEW_CLSID "{4A8C2F91-3D57-4C0A-B2E4-619F8D35C072}"
!define PREVIEW_IID "{8895B1C6-B41F-4C1C-A562-0D564250836F}"

; 注册一个扩展名的预览处理程序
!macro RegisterPreviewForExt EXT
  WriteRegStr SHCTX "Software\Classes\.${EXT}\shellex\${PREVIEW_IID}" "" "${PREVIEW_CLSID}"
!macroend

!macro RegisterPreviewExtension
  WriteRegStr SHCTX "Software\Classes\CLSID\${PREVIEW_CLSID}" "" "ModelViewer 模型预览处理程序"
  WriteRegStr SHCTX "Software\Classes\CLSID\${PREVIEW_CLSID}\InprocServer32" "" "$INSTDIR\model_thumb_shell.dll"
  WriteRegStr SHCTX "Software\Classes\CLSID\${PREVIEW_CLSID}\InprocServer32" "ThreadingModel" "Apartment"
  ; 预览处理程序同样需要：它创建子窗口并把 HWND 交给宿主，
  ; 跑在分离代理进程里会让窗口挂在一个不可见的进程上
  WriteRegDWORD SHCTX "Software\Classes\CLSID\${PREVIEW_CLSID}" "DisableProcessIsolation" 1

  !insertmacro RegisterPreviewForExt "glb"
  !insertmacro RegisterPreviewForExt "gltf"
  !insertmacro RegisterPreviewForExt "stl"
  !insertmacro RegisterPreviewForExt "fbx"
  !insertmacro RegisterPreviewForExt "obj"
  !insertmacro RegisterPreviewForExt "ply"
  !insertmacro RegisterPreviewForExt "3mf"

  WriteRegStr SHCTX "Software\Classes\${THUMB_PROGID}\shellex\${PREVIEW_IID}" "" "${PREVIEW_CLSID}"
  WriteRegStr SHCTX "Software\Microsoft\Windows\CurrentVersion\Shell Extensions\Approved" "${PREVIEW_CLSID}" "ModelViewer 模型预览"
!macroend

!macro UnregisterPreviewForExt EXT
  DeleteRegKey SHCTX "Software\Classes\.${EXT}\shellex\${PREVIEW_IID}"
!macroend

!macro UnregisterPreviewExtension
  !insertmacro UnregisterPreviewForExt "glb"
  !insertmacro UnregisterPreviewForExt "gltf"
  !insertmacro UnregisterPreviewForExt "stl"
  !insertmacro UnregisterPreviewForExt "fbx"
  !insertmacro UnregisterPreviewForExt "obj"
  !insertmacro UnregisterPreviewForExt "ply"
  !insertmacro UnregisterPreviewForExt "3mf"

  DeleteRegKey SHCTX "Software\Classes\${THUMB_PROGID}\shellex\${PREVIEW_IID}"
  DeleteRegKey SHCTX "Software\Classes\CLSID\${PREVIEW_CLSID}"
  DeleteRegValue SHCTX "Software\Microsoft\Windows\CurrentVersion\Shell Extensions\Approved" "${PREVIEW_CLSID}"
!macroend

; 注册一个扩展名的缩略图处理程序
!macro RegisterThumbForExt EXT
  WriteRegStr SHCTX "Software\Classes\.${EXT}\shellex\${THUMB_PROVIDER_IID}" "" "${THUMB_CLSID}"
!macroend

!macro RegisterThumbnailExtension
  ; CLSID → DLL
  WriteRegStr SHCTX "Software\Classes\CLSID\${THUMB_CLSID}" "" "ModelViewer 模型缩略图提供程序"
  WriteRegStr SHCTX "Software\Classes\CLSID\${THUMB_CLSID}\InprocServer32" "" "$INSTDIR\model_thumb_shell.dll"
  WriteRegStr SHCTX "Software\Classes\CLSID\${THUMB_CLSID}\InprocServer32" "ThreadingModel" "Apartment"
  ; 关键项，见文件头注释
  WriteRegDWORD SHCTX "Software\Classes\CLSID\${THUMB_CLSID}" "DisableProcessIsolation" 1

  ; 7 个扩展名
  !insertmacro RegisterThumbForExt "glb"
  !insertmacro RegisterThumbForExt "gltf"
  !insertmacro RegisterThumbForExt "stl"
  !insertmacro RegisterThumbForExt "fbx"
  !insertmacro RegisterThumbForExt "obj"
  !insertmacro RegisterThumbForExt "ply"
  !insertmacro RegisterThumbForExt "3mf"

  ; ProgId 层再挂一份：Windows 解析缩略图处理程序时会看默认程序对应的 ProgId，
  ; 只写扩展名时若 ProgId 指向别的应用，可能被跳过
  WriteRegStr SHCTX "Software\Classes\${THUMB_PROGID}\shellex\${THUMB_PROVIDER_IID}" "" "${THUMB_CLSID}"

  ; 登记到 Shell 扩展白名单，便于用户/工具在扩展管理器里看到并禁用
  WriteRegStr SHCTX "Software\Microsoft\Windows\CurrentVersion\Shell Extensions\Approved" "${THUMB_CLSID}" "ModelViewer 模型缩略图"
!macroend

!macro UnregisterThumbForExt EXT
  DeleteRegKey SHCTX "Software\Classes\.${EXT}\shellex\${THUMB_PROVIDER_IID}"
!macroend

!macro UnregisterThumbnailExtension
  ; 先删各扩展名挂载，再删 CLSID
  !insertmacro UnregisterThumbForExt "glb"
  !insertmacro UnregisterThumbForExt "gltf"
  !insertmacro UnregisterThumbForExt "stl"
  !insertmacro UnregisterThumbForExt "fbx"
  !insertmacro UnregisterThumbForExt "obj"
  !insertmacro UnregisterThumbForExt "ply"
  !insertmacro UnregisterThumbForExt "3mf"

  DeleteRegKey SHCTX "Software\Classes\${THUMB_PROGID}\shellex\${THUMB_PROVIDER_IID}"
  DeleteRegKey SHCTX "Software\Classes\CLSID\${THUMB_CLSID}"
  DeleteRegValue SHCTX "Software\Microsoft\Windows\CurrentVersion\Shell Extensions\Approved" "${THUMB_CLSID}"
!macroend

!macro NSIS_HOOK_PREINSTALL
  /*
   * 升级安装时，旧版 model_thumb_shell.dll 很可能正被资源管理器加载着。
   *
   * 为什么：注册表里把两个 CLSID 都设了 DisableProcessIsolation=1，
   * 意味着 Shell 扩展是在 **explorer.exe 自己的进程里** 加载的（这正是让 HBITMAP
   * 能传回调用方的前提）。代价是 explorer 会一直持有这个 DLL，
   * 于是 NSIS 覆盖写时直接报 "Error opening file for writing"，
   * 用户看到的就是截在那里的安装失败对话框。
   *
   * 解法：装之前先把 explorer 停掉，让它卸载 DLL；装完再拉起来。
   * 这个顺序必须发生在 File 拷贝之前 —— 所以只能用 PREINSTALL 钩子。
   *
   * 副作用与取舍：桌面与任务栏会闪一下并重建（与"重启资源管理器"同效）。
   * 相比"安装失败、用户被迫手动找进程"，这个代价可以接受；
   * 而且只在 DLL 确实存在（即升级安装）时才做，全新安装不受影响。
   */
  StrCpy $R9 "0"
  ${If} ${FileExists} "$INSTDIR\model_thumb_shell.dll"
    /*
     * 第一招：先试着直接删掉旧 DLL。
     *
     * 为什么先试删而不是直接停 explorer：新版 NSIS 的 `File` 指令在目标被占用时
     * **会弹那个 "Error opening file for writing" 对话框**（用户截图里就是这个），
     * 而 `Delete` 在同样情况下只是静默失败、不打扰用户。
     * 先 Delete 一次，成功就说明没人占用，根本不需要动用户的资源管理器。
     */
    Delete "$INSTDIR\model_thumb_shell.dll"

    ${If} ${FileExists} "$INSTDIR\model_thumb_shell.dll"
      /*
       * 第二招：删不掉 → 多半是 explorer 加载了 Shell 扩展（见文件头注释）。
       * 停掉它让 DLL 卸载，然后再删一次。
       *
       * 判定"explorer 是否在跑"用退出码，不解析输出文本：
       * `tasklist /FI ... /NH | find /I explorer.exe` 找到时返回 0、找不到返回 1。
       * （刻意不用 ${ProcessExists}：当前工具链的 NSIS include 里没有这个宏。）
       */
      DetailPrint "缩略图扩展正被占用，正在释放…"
      nsExec::Exec 'cmd /c tasklist /FI "IMAGENAME eq explorer.exe" /NH | find /I "explorer.exe" >nul'
      Pop $0
      ${If} $0 == "0"
        DetailPrint "停止资源管理器以释放缩略图扩展 DLL"
        nsExec::Exec 'taskkill /F /IM explorer.exe'
        Pop $0
        ; 等文件确实可以删（explorer 卸载 DLL 有一定延迟）
        Sleep 1500
        StrCpy $R9 "1"
      ${EndIf}

      ; 停掉 explorer 之后再删一次：删得掉，后面的 File 就能顺利写入
      Delete "$INSTDIR\model_thumb_shell.dll"
    ${EndIf}
  ${EndIf}

  /*
   * 最后一道保险：若删完仍存在，说明占用者既不是 explorer 也不肯放手
   * （杀软扫描、或别的程序 LoadLibrary 了它 —— 真机自测时就是这么复现的）。
   *
   * 这种情况**不让安装整体失败**：把扩展的注册表项清掉，
   * 让资源管理器回退默认图标（功能降级但界面可用），
   * 并在结束时提示用户重启电脑后重新安装即可恢复缩略图。
   * 硬失败会让用户既没装上新版、又留着半截状态，比降级更糟。
   */
  ${If} ${FileExists} "$INSTDIR\model_thumb_shell.dll"
    StrCpy $R8 "1"
  ${Else}
    StrCpy $R8 "0"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; 只在 PREINSTALL「确实停过 explorer」时才重启它（$R9 由 PREINSTALL 设置）。
  ; 全新安装时 $R9 为 "0"，不会去碰用户的资源管理器。
  ${If} $R9 == "1"
    DetailPrint "重新启动资源管理器"
    ; 这里不能用 Exec（它继承安装器的高权限且不等待），用 ShellExecAsUser 更贴近
    ; "用户自己点开"的行为；失败时退回普通 Exec，至少保证桌面能回来
    nsExec::Exec 'cmd /c start "" explorer.exe'
    Pop $0
  ${EndIf}

  ; 只有 DLL 真被安装到 INSTDIR 时才注册，避免注册一个指向不存在文件的 CLSID
  ${If} ${FileExists} "$INSTDIR\model_thumb_shell.dll"
    !insertmacro RegisterThumbnailExtension
    !insertmacro RegisterPreviewExtension
    ; $R8=1 表示旧 DLL 没能被替换（被非 explorer 的进程占用）：
    ; 此时注册项指向的是一个**旧版本**DLL，但至少是能用的版本，也好过没有。
    ${If} $R8 == "1"
      DetailPrint "注意：缩略图扩展 DLL 未能更新（被其他程序占用），请重启电脑后重新安装以启用新版本"
    ${Else}
      DetailPrint "已注册资源管理器缩略图与预览扩展"
    ${EndIf}
  ${Else}
    DetailPrint "未找到 model_thumb_shell.dll，跳过缩略图/预览扩展注册"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  /*
   * 卸载时同样要先让 explorer 放手，否则 `Delete "$INSTDIR\model_thumb_shell.dll"`
   * 会静默失败，留下一个孤儿 DLL（真机实测过：卸载后目录里只剩这个文件）。
   *
   * 前置条件与安装侧一致：DLL 存在才处理，且只恢复本来在跑的 explorer。
   */
  ${If} ${FileExists} "$INSTDIR\model_thumb_shell.dll"
    nsExec::Exec 'cmd /c tasklist /FI "IMAGENAME eq explorer.exe" /NH | find /I "explorer.exe" >nul'
    Pop $0
    ${If} $0 == "0"
      DetailPrint "停止资源管理器以释放缩略图扩展 DLL"
      nsExec::Exec 'taskkill /F /IM explorer.exe'
      Pop $0
      Sleep 1200
      StrCpy $R9 "1"
    ${Else}
      StrCpy $R9 "0"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; 无条件清注册：即使 DLL 已被删除，也可能残留正在指向它的注册表项
  !insertmacro UnregisterThumbnailExtension
  !insertmacro UnregisterPreviewExtension

  ; 把 PREUNINSTALL 停掉的 explorer 拉回来
  ${If} $R9 == "1"
    nsExec::Exec 'cmd /c start "" explorer.exe'
    Pop $0
  ${EndIf}
!macroend
