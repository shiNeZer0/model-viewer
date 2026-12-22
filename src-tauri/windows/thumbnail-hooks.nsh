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

!macro NSIS_HOOK_POSTINSTALL
  ; 只有 DLL 真被安装到 INSTDIR 时才注册，避免注册一个指向不存在文件的 CLSID
  ${If} ${FileExists} "$INSTDIR\model_thumb_shell.dll"
    !insertmacro RegisterThumbnailExtension
    !insertmacro RegisterPreviewExtension
    DetailPrint "已注册资源管理器缩略图与预览扩展"
  ${Else}
    DetailPrint "未找到 model_thumb_shell.dll，跳过缩略图/预览扩展注册"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; 无条件清注册：即使 DLL 已被删除，也可能残留正在指向它的注册表项
  !insertmacro UnregisterThumbnailExtension
  !insertmacro UnregisterPreviewExtension
!macroend
