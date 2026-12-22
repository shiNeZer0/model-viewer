# 注册 / 注销 Windows 资源管理器缩略图扩展（model-thumb-shell.dll）
#
# 为什么是脚本而不是安装器里的一步：Shell 扩展要写 HKCR\CLSID 与各扩展名的 shellex，
# 而当前安装包**不做代码签名**，把注册塞进 NSIS 会让"装错了要重装整个应用"才能回滚。
# 脚本形式可以单独注册/注销、单独排障，且能明确看到每一步写了什么。
#
# 用法（**当前用户**范围，不需要管理员）：
#   pwsh -File scripts\register-thumbnail.ps1 -DllPath <dll 绝对路径>
#   pwsh -File scripts\register-thumbnail.ps1 -Unregister
#   pwsh -File scripts\register-thumbnail.ps1 -Status
#
# 行为：
#   - 只写 HKCU\Software\Classes（per-user），不动 HKLM，不需要提权；
#   - 只对 7 个模型扩展名挂 ShellEx\{IThumbnailProvider}，不碰默认打开程序；
#   - 注册后提示重启资源管理器（Explorer 会缓存缩略图处理程序，不重启看不到新扩展）。

[CmdletBinding(DefaultParameterSetName = 'Register')]
param(
  [Parameter(ParameterSetName = 'Register', Position = 0)]
  [string]$DllPath,

  [Parameter(ParameterSetName = 'Unregister')]
  [switch]$Unregister,

  [Parameter(ParameterSetName = 'Status')]
  [switch]$Status,

  # 注册后不自动重启资源管理器（自动化场景用）
  [switch]$NoRestartExplorer
)

$ErrorActionPreference = 'Stop'

# 与 src-tauri/crates/model-thumb-shell/src/lib.rs 保持一致的常量。
# 改这里必须同时改 Rust 侧，否则注册了一个永远不会被调用的 CLSID。
$Clsid = '{7D3B9C14-5F2A-4E6B-9C81-A2D4F0E6B713}'
$ThumbnailProviderIid = '{E357FCCD-A995-4576-B01F-234630154E96}'
# 预览窗格（右侧大图）：不同接口必须用不同 CLSID，Windows 按各自的 IID 分别查找
$PreviewClsid = '{4A8C2F91-3D57-4C0A-B2E4-619F8D35C072}'
$PreviewHandlerIid = '{8895B1C6-B41F-4C1C-A562-0D564250836F}'
$ApprovedKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Shell Extensions\Approved'
$ClassesRoot = 'HKCU:\Software\Classes'
$Extensions = @('glb', 'gltf', 'fbx', 'obj', 'stl', 'ply', '3mf')
# Tauri 的 fileAssociations 为 7 个扩展名共用同一个 ProgId（见 tauri.conf.json 的 name 字段：
# 中文名会被 Tauri 原样用作 ProgId）。这是"用本应用打开"时的 ProgId，与 Store 应用无关，
# 但用户在「打开方式」里重新选过默认程序后，Windows 也可能落到这里，因此一并挂上。
$ProgIds = @('三维模型文件')

function Get-ClsidKey { "$ClassesRoot\CLSID\$Clsid" }
function Get-PreviewClsidKey { "$ClassesRoot\CLSID\$PreviewClsid" }

function Assert-Admin([string]$what) {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = [Security.Principal.WindowsPrincipal]::new($identity)
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "$what 需要管理员权限（要写入 HKLM）。请用管理员身份的 PowerShell 重新运行。"
  }
}

function Restart-Explorer {
  if ($NoRestartExplorer) {
    Write-Host '  已跳过资源管理器重启（-NoRestartExplorer）' -ForegroundColor DarkGray
    return
  }
  Write-Host '  重启资源管理器以让改动生效…' -ForegroundColor Cyan
  # 资源管理器会把已加载的缩略图处理程序缓存在内存里，不重启就看不到新注册的扩展
  Stop-Process -Name explorer -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 800
  if (-not (Get-Process -Name explorer -ErrorAction SilentlyContinue)) {
    Start-Process explorer.exe
  }
}

function Show-Status {
  Write-Host "缩略图扩展状态" -ForegroundColor Cyan
  Write-Host "  CLSID: $Clsid"

  $inproc = Join-Path (Get-ClsidKey) 'InprocServer32'
  if (Test-Path $inproc) {
    $dll = (Get-ItemProperty -Path $inproc -Name '(default)' -ErrorAction SilentlyContinue).'(default)'
    $dll = if ($dll) { $dll } else { '(未设置)' }
    $exists = if ($dll -ne '(未设置)' -and (Test-Path -LiteralPath $dll)) { '存在' } else { '缺失' }
    Write-Host "  DLL: $dll（$exists）"
    $threading = (Get-ItemProperty -Path $inproc -Name 'ThreadingModel' -ErrorAction SilentlyContinue).ThreadingModel
    Write-Host "  ThreadingModel: $(if ($threading) { $threading } else { '(未设置，应为 Apartment)' })"
  }
  else {
    Write-Host '  DLL: 未注册' -ForegroundColor Yellow
  }

  $approved = (Get-ItemProperty -Path $ApprovedKey -Name $Clsid -ErrorAction SilentlyContinue).$Clsid
  Write-Host "  Shell Extensions\Approved: $(if ($approved) { $approved } else { '未登记' })"

  $isolation = (Get-ItemProperty -Path (Get-ClsidKey) -Name 'DisableProcessIsolation' -ErrorAction SilentlyContinue).DisableProcessIsolation
  if ($isolation -eq 1) {
    Write-Host '  DisableProcessIsolation: 1（必需：否则 HBITMAP 无法跨进程回传）'
  }
  else {
    Write-Host '  DisableProcessIsolation: 未设置 —— 资源管理器会报 WTS_E_FAILEDEXTRACTION' -ForegroundColor Red
  }

  foreach ($ext in $Extensions) {
    $key = "$ClassesRoot\.$ext\shellex\$ThumbnailProviderIid"
    $value = (Get-ItemProperty -Path $key -Name '(default)' -ErrorAction SilentlyContinue).'(default)'
    $state = if ($value) { $value } else { '未挂载' }
    Write-Host ("  .{0,-5} → {1}" -f $ext, $state)
  }

  foreach ($progId in $ProgIds) {
    $key = "$ClassesRoot\$progId\shellex\$ThumbnailProviderIid"
    $value = (Get-ItemProperty -Path $key -Name '(default)' -ErrorAction SilentlyContinue).'(default)'
    $state = if ($value) { $value } else { '未挂载' }
    Write-Host ("  ProgId {0} → {1}" -f $progId, $state)
  }

  # 预览窗格
  Write-Host "  预览窗格 CLSID: $PreviewClsid"
  $previewInproc = Join-Path (Get-PreviewClsidKey) 'InprocServer32'
  if (Test-Path $previewInproc) {
    $previewDll = (Get-ItemProperty -Path $previewInproc -Name '(default)' -ErrorAction SilentlyContinue).'(default)'
    Write-Host "    预览 DLL: $previewDll"
    $previewIsolation = (Get-ItemProperty -Path (Get-PreviewClsidKey) -Name 'DisableProcessIsolation' -ErrorAction SilentlyContinue).DisableProcessIsolation
    $isolationText = if ($previewIsolation -eq 1) { '1' } else { '未设置（预览窗格可能不显示）' }
    Write-Host "    DisableProcessIsolation: $isolationText"
  }
  else {
    Write-Host '    预览 DLL: 未注册' -ForegroundColor Yellow
  }
  $firstPreview = (Get-ItemProperty -Path "$ClassesRoot\.glb\shellex\$PreviewHandlerIid" -Name '(default)' -ErrorAction SilentlyContinue).'(default)'
  Write-Host "    .glb 预览挂载: $(if ($firstPreview) { $firstPreview } else { '未挂载' })"
}

function Register-Extension([string]$dll) {
  $resolved = (Resolve-Path -LiteralPath $dll).Path
  if (-not (Test-Path -LiteralPath $resolved)) { throw "找不到 DLL：$dll" }
  if ([IO.Path]::GetExtension($resolved) -ne '.dll') { throw "不是 .dll 文件：$resolved" }

  Write-Host "注册缩略图扩展" -ForegroundColor Cyan
  Write-Host "  DLL: $resolved"

  # 1) CLSID → InprocServer32
  $clsidKey = Get-ClsidKey
  New-Item -Path "$clsidKey\InprocServer32" -Force | Out-Null
  Set-ItemProperty -Path $clsidKey -Name '(default)' -Value 'ModelViewer 模型缩略图提供程序'
  Set-ItemProperty -Path "$clsidKey\InprocServer32" -Name '(default)' -Value $resolved
  # ThreadingModel=Apartment：Shell 缩略图在 STA 线程上调用，声明 Both 会让宿主按 MTA 调，
  # 而我们要调 GDI+，两者都安全但 Apartment 更贴近资源管理器的预期
  Set-ItemProperty -Path "$clsidKey\InprocServer32" -Name 'ThreadingModel' -Value 'Apartment'

  # **DisableProcessIsolation = 1 是必需的，不是可选优化。**
  #
  # 实测依据：不加这一项时，Shell 会把处理程序加载进分离的 `dllhost.exe` 代理进程，
  # 而 `GetThumbnail` 返回的 `HBITMAP` 是**进程局部**的 GDI 句柄，跨进程无法传给调用方，
  # Shell 于是丢弃结果并报 `WTS_E_FAILEDEXTRACTION`（0x8004B200）——
  # 即便我们的 trace 明确记录着 `GetThumbnail hit`（图确实生成成功）。
  # 加上之后，处理程序在调用的宿主进程内加载，句柄直接可用，同一套代码立刻出图。
  #
  # 微软自己的缩略图处理程序也是这么做的：`HKCR\CLSID\{E64164EB-1AE0-4C50-BAEF-A413C2B3A4BC}`
  # （ms3dthumbnailprovider.DLL）同样带 `DisableProcessIsolation REG_DWORD 0x1`。
  New-ItemProperty -Path $clsidKey -Name 'DisableProcessIsolation' `
    -PropertyType DWord -Value 1 -Force | Out-Null

  # 2) 各扩展名挂 IThumbnailProvider
  foreach ($ext in $Extensions) {
    $key = "$ClassesRoot\.$ext\shellex\$ThumbnailProviderIid"
    New-Item -Path $key -Force | Out-Null
    Set-ItemProperty -Path $key -Name '(default)' -Value $Clsid
  }

  # 2b) 同时在 **ProgId** 层挂一份。
  #
  # 为什么两处都要：Windows 解析缩略图处理程序的顺序是
  #   扩展名 shellex → ProgId shellex → 该 ProgId 关联的应用程序
  # 只写扩展名时，若该扩展名的 ProgId 指向别的应用（本机实测 .glb/.gltf/.fbx/.obj/.ply
  # 的 UserChoice 是 Store 应用），Windows 会按 ProgId 那一侧继续找，从而完全跳过我们的注册。
  # 挂到 ProgId 上能覆盖"用 OpenWith 临时改过默认程序"的情形，是成本最低的一层加固。
  foreach ($progId in $ProgIds) {
    $key = "$ClassesRoot\$progId\shellex\$ThumbnailProviderIid"
    New-Item -Path $key -Force | Out-Null
    Set-ItemProperty -Path $key -Name '(default)' -Value $Clsid
  }

  # 3) 登记到 Shell Extensions\Approved。
  #    这一步在 per-user 注册下通常不是必需的（HKLM 白名单才强制），但登记了更稳，
  #    且便于用户/工具在"Shell 扩展管理器"里看到并随时禁用。
  New-Item -Path $ApprovedKey -Force | Out-Null
  Set-ItemProperty -Path $ApprovedKey -Name $Clsid -Value 'ModelViewer 模型缩略图'

  # 4) 预览窗格（右侧大图）：独立的 CLSID + 独立的 IID，同一个 DLL
  $previewKey = Get-PreviewClsidKey
  New-Item -Path "$previewKey\InprocServer32" -Force | Out-Null
  Set-ItemProperty -Path $previewKey -Name '(default)' -Value 'ModelViewer 模型预览处理程序'
  Set-ItemProperty -Path "$previewKey\InprocServer32" -Name '(default)' -Value $resolved
  Set-ItemProperty -Path "$previewKey\InprocServer32" -Name 'ThreadingModel' -Value 'Apartment'
  # 预览处理程序同样要 DisableProcessIsolation：它创建子窗口并把 HWND 交给宿主，
  # 跑在分离的代理进程里会导致窗口挂在一个看不见的进程上
  New-ItemProperty -Path $previewKey -Name 'DisableProcessIsolation' `
    -PropertyType DWord -Value 1 -Force | Out-Null

  foreach ($ext in $Extensions) {
    $key = "$ClassesRoot\.$ext\shellex\$PreviewHandlerIid"
    New-Item -Path $key -Force | Out-Null
    Set-ItemProperty -Path $key -Name '(default)' -Value $PreviewClsid
  }
  foreach ($progId in $ProgIds) {
    $key = "$ClassesRoot\$progId\shellex\$PreviewHandlerIid"
    New-Item -Path $key -Force | Out-Null
    Set-ItemProperty -Path $key -Name '(default)' -Value $PreviewClsid
  }
  Set-ItemProperty -Path $ApprovedKey -Name $PreviewClsid -Value 'ModelViewer 模型预览'

  Write-Host '  已写入缩略图 + 预览窗格两个 CLSID、7 个扩展名与 ProgId 的 shellex、Approved 登记' -ForegroundColor Green
  Restart-Explorer
}

function Unregister-Extension {
  Write-Host "注销缩略图扩展" -ForegroundColor Cyan

  foreach ($ext in $Extensions) {
    $key = "$ClassesRoot\.$ext\shellex\$ThumbnailProviderIid"
    if (Test-Path $key) {
      Remove-Item -Path $key -Recurse -Force
      Write-Host "  已移除 .$ext 的缩略图挂载"
    }
  }

  foreach ($progId in $ProgIds) {
    $key = "$ClassesRoot\$progId\shellex\$ThumbnailProviderIid"
    if (Test-Path $key) {
      Remove-Item -Path $key -Recurse -Force
      Write-Host "  已移除 ProgId $progId 的缩略图挂载"
    }
  }

  # 预览窗格
  foreach ($ext in $Extensions) {
    $key = "$ClassesRoot\.$ext\shellex\$PreviewHandlerIid"
    if (Test-Path $key) { Remove-Item -Path $key -Recurse -Force }
  }
  foreach ($progId in $ProgIds) {
    $key = "$ClassesRoot\$progId\shellex\$PreviewHandlerIid"
    if (Test-Path $key) { Remove-Item -Path $key -Recurse -Force }
  }
  $previewKey = Get-PreviewClsidKey
  if (Test-Path $previewKey) {
    Remove-Item -Path $previewKey -Recurse -Force
    Write-Host '  已移除预览处理程序 CLSID 注册'
  }
  if (Test-Path $ApprovedKey) {
    Remove-ItemProperty -Path $ApprovedKey -Name $PreviewClsid -ErrorAction SilentlyContinue
  }

  $clsidKey = Get-ClsidKey
  if (Test-Path $clsidKey) {
    Remove-Item -Path $clsidKey -Recurse -Force
    Write-Host '  已移除 CLSID 注册'
  }

  if (Test-Path $ApprovedKey) {
    Remove-ItemProperty -Path $ApprovedKey -Name $Clsid -ErrorAction SilentlyContinue
  }

  Write-Host '  注销完成（不改动任何扩展名的默认打开程序）' -ForegroundColor Green
  Restart-Explorer
}

switch ($PSCmdlet.ParameterSetName) {
  'Status' { Show-Status }
  'Unregister' { Unregister-Extension }
  'Register' {
    if (-not $DllPath) { throw "请提供 DLL 路径：pwsh -File scripts\register-thumbnail.ps1 -DllPath <路径>" }
    Register-Extension $DllPath
    Write-Host ''
    Show-Status
  }
}
