//! 资源管理器「预览窗格」大图（`IPreviewHandler`）。
//!
//! 与缩略图共用同一份缓存与同一套新鲜度判定（都走 [`crate::cache`]），
//! 差别只在呈现：缩略图返回 `HBITMAP` 交给 Shell 缩放，预览窗格则**自己把图画进宿主给的窗口**。
//!
//! ## 为什么需要一个自己的子窗口
//!
//! `IPreviewHandler::SetWindow(hwndParent, prc)` 给的是"父窗口 + 可用矩形"，
//! 处理程序要在里面创建一个**自己的子窗口**并绘制。这样做的两个原因：
//! - 宿主会在不同时机重绘/移动父窗口，子窗口能自己收 `WM_PAINT`，不用依赖宿主转投消息；
//! - `DoPreview` 是异步语义的（返回后宿主继续跑消息循环），子窗口是唯一稳定的绘制目标。
//!
//! ## 生命周期（必须严格按这个顺序，否则会留下孤儿窗口或野指针）
//!
//! ```text
//! SetWindow → SetRect → DoPreview      （宿主可能反复调用 SetRect 做窗口尺寸变化）
//! Unload                                （用户切走时）
//! Release                               （COM 引用释放 → 子窗口销毁）
//! ```
//!
//! 三个容易踩的点：
//! 1. **子窗口的 HWND 必须记在实例里**，`Unload` 与 `Drop` 都要能销毁它；
//! 2. **`WM_PAINT` 里不能跨线程访问 COM 对象**：绘制只需要图片路径（`String`），
//!    因此在 `DoPreview` 时就把路径解析好存下来，`WM_PAINT` 只读它；
//! 3. **窗口类只注册一次**（`RegisterClassW` 重名会失败），用 `Once` 保证。
//!
//! ## 边界
//!
//! 只显示已生成的缩略图（可能被放大到窗格大小，略显模糊——这与"手动生成缩略图"的
//! 设计一致：不做第二次渲染；渲染留在应用里）。没有缓存时窗格里给一段说明文字而不是空白。

#![cfg(windows)]

use std::path::PathBuf;
use std::sync::Once;

use windows::core::{implement, Interface, Result as WinResult, GUID, PCWSTR};
use windows::Win32::Foundation::{
    COLORREF, CLASS_E_NOAGGREGATION, E_FAIL, E_POINTER, HWND, LPARAM, LRESULT, RECT, WPARAM,
};
use windows::Win32::Graphics::Gdi::{
    BeginPaint, CreateSolidBrush, DeleteObject, DrawTextW, EndPaint, FillRect, GetStockObject,
    InvalidateRect, SelectObject, SetBkMode, SetTextColor, BACKGROUND_MODE, DEFAULT_GUI_FONT,
    DT_CENTER, DT_NOPREFIX, DT_VCENTER, DT_WORDBREAK, HDC, PAINTSTRUCT, TRANSPARENT,
};
use windows::Win32::Graphics::GdiPlus::{
    GdipCreateBitmapFromFile, GdipCreateFromHDC, GdipDeleteGraphics, GdipDisposeImage,
    GdipDrawImageRectI, GdiplusShutdown, GdiplusStartup, GdiplusStartupInput, GpBitmap, GpGraphics,
    Ok as GdiplusOk,
};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Shell::PropertiesSystem::IInitializeWithFile_Impl;
use windows::Win32::UI::Shell::{
    IPreviewHandler, IPreviewHandler_Impl, SHGetKnownFolderPath, FOLDERID_Profile,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, GetClientRect, GetWindowLongPtrW, RegisterClassW,
    SetWindowLongPtrW, SetWindowPos, ShowWindow, CS_HREDRAW, CS_VREDRAW, GWLP_USERDATA,
    SWP_NOACTIVATE, SWP_NOZORDER, SW_SHOW, WINDOW_EX_STYLE, WM_ERASEBKGND, WM_PAINT, WNDCLASSW,
    WS_CHILD, WS_VISIBLE,
};

use crate::cache;
use crate::CLSID_PREVIEW_HANDLER;

/// 预览窗格子窗口的窗口类名（注册一次，全局唯一）
const PREVIEW_CLASS_NAME: &str = "ModelViewerPreviewHost";

/// 窗口类是否已注册。`RegisterClassW` 对同名类会返回失败（ERROR_CLASS_ALREADY_EXISTS），
/// 而失败**不影响**后续 CreateWindow —— 但每次都调一遍会让错误日志充满噪音，
/// 因此用 `Once` 只注册一次。
static REGISTER_CLASS: Once = Once::new();

/// 没有缩略图时窗格里显示的提示。预览窗格不能留白：空白会被当成"这个扩展没工作"。
const EMPTY_HINT: &str = "尚未为该模型生成缩略图。\r\n请在三维模型查看器中打开该文件，\r\n调整到满意角度后点「生成缩略图」。";

fn clsid() -> GUID {
    GUID::from_u128(u128::from_be_bytes(CLSID_PREVIEW_HANDLER))
}

/// 用户主目录（与缩略图侧同一套解析，必须解析出同一个路径）
fn home_dir() -> Option<PathBuf> {
    unsafe {
        let raw = SHGetKnownFolderPath(&FOLDERID_Profile, Default::default(), None).ok()?;
        let text = raw.to_string().ok()?;
        CoTaskMemFree(Some(raw.as_ptr() as *const _));
        let path = PathBuf::from(text);
        if path.as_os_str().is_empty() {
            None
        } else {
            Some(path)
        }
    }
}

/// 窗口过程：只处理"擦背景"与"画图"，其余交给 `DefWindowProcW`。
///
/// 为什么绘制放在这里而不是 `DoPreview` 里一次性画完：宿主会在窗口被移动/遮挡恢复后
/// 重新发 `WM_PAINT`，一次性绘制会让窗格在这些时刻变空白。
unsafe extern "system" fn preview_wndproc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    unsafe {
        match msg {
            WM_ERASEBKGND => {
                // 返回非 0 = "我已擦除"，避免系统再刷一遍底色造成闪烁
                LRESULT(1)
            }
            WM_PAINT => {
                paint(hwnd);
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }
}

/// 在子窗口里画图：有缓存就画图（等比居中），没有就写提示文字。
fn paint(hwnd: HWND) {
    unsafe {
        let mut ps = PAINTSTRUCT::default();
        let hdc = BeginPaint(hwnd, &mut ps);
        if hdc.is_invalid() {
            return;
        }

        let mut client = RECT::default();
        let _ = GetClientRect(hwnd, &mut client);
        let width = client.right - client.left;
        let height = client.bottom - client.top;

        // 背景：深色。资源管理器可能用亮色主题，但 3D 预览图几乎都是深底，
        // 统一用深色比"跟随主题但图对不上"观感更稳。
        let background = CreateSolidBrush(COLORREF(0x0024_1e1b));
        if !background.is_invalid() {
            FillRect(hdc, &client, background);
            let _ = DeleteObject(background.into());
        }

        // 从窗口 user data 取图片路径（由 DoPreview 写入）
        let stored = GetWindowLongPtrW(hwnd, GWLP_USERDATA);

        let image_path = if stored != 0 {
            // SAFETY: 这个指针由 DoPreview 写入，指向一个 Box<String>，生命周期覆盖子窗口
            Some(&*(stored as *const String))
        } else {
            None
        };

        let Some(path) = image_path else {
            draw_hint(hdc, &client);
            let _ = EndPaint(hwnd, &ps);
            return;
        };

        if !draw_image(hdc, path, width, height) {
            draw_hint(hdc, &client);
        }

        let _ = EndPaint(hwnd, &ps);
    }
}

/// 把 PNG 等比居中画到目标矩形里，返回是否成功。
fn draw_image(hdc: windows::Win32::Graphics::Gdi::HDC, path: &str, width: i32, height: i32) -> bool {
    if width <= 0 || height <= 0 {
        return false;
    }
    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();

    unsafe {
        let mut token = 0usize;
        let input = GdiplusStartupInput {
            GdiplusVersion: 1,
            ..Default::default()
        };
        if GdiplusStartup(&mut token, &input, std::ptr::null_mut()) != GdiplusOk {
            return false;
        }

        let mut image: *mut GpBitmap = std::ptr::null_mut();
        if GdipCreateBitmapFromFile(PCWSTR::from_raw(wide.as_ptr()), &mut image) != GdiplusOk
            || image.is_null()
        {
            GdiplusShutdown(token);
            return false;
        }

        let mut graphics: *mut GpGraphics = std::ptr::null_mut();
        if GdipCreateFromHDC(hdc, &mut graphics) != GdiplusOk || graphics.is_null() {
            GdipDisposeImage(image as *mut _);
            GdiplusShutdown(token);
            return false;
        }

        // 等比 contain：缩略图是正方形，窗格通常更高，按短边铺满再居中
        let side = width.min(height);
        let dx = (width - side) / 2;
        let dy = (height - side) / 2;
        let drawn = GdipDrawImageRectI(graphics, image as *mut _, dx, dy, side, side) == GdiplusOk;

        GdipDeleteGraphics(graphics);
        GdipDisposeImage(image as *mut _);
        GdiplusShutdown(token);
        drawn
    }
}

/// 没有缓存时画提示文字（`DrawTextW` 需要当前选入的字体，因此先设一个系统字体）
fn draw_hint(hdc: HDC, client: &RECT) {
    unsafe {
        let previous = SelectObject(hdc, GetStockObject(DEFAULT_GUI_FONT));
        let color = SetTextColor(hdc, COLORREF(0x00b8_b2ac));
        let mode = SetBkMode(hdc, TRANSPARENT);

        // 居中、多行（EMPTY_HINT 里用 \r\n 换行）
        let mut text: Vec<u16> = EMPTY_HINT.encode_utf16().collect();
        let mut rect = *client;
        DrawTextW(
            hdc,
            &mut text,
            &mut rect,
            DT_CENTER | DT_WORDBREAK | DT_VCENTER | DT_NOPREFIX,
        );

        // SetBkMode 返回旧的 BACKGROUND_MODE；原样传回即可
        SetBkMode(hdc, BACKGROUND_MODE(mode as u32));
        SetTextColor(hdc, color);
        SelectObject(hdc, previous);
    }
}

/// 预览处理程序实例。
#[implement(IPreviewHandler, windows::Win32::UI::Shell::PropertiesSystem::IInitializeWithFile)]
struct PreviewHandler {
    /// 模型路径（`Initialize` 写入）
    model_path: std::sync::Mutex<Option<String>>,
    /// 宿主给的父窗口
    parent: std::sync::Mutex<Option<HWND>>,
    /// 我们的子窗口
    child: std::sync::Mutex<Option<HWND>>,
    /// 图片路径（`Box<String>` 的裸指针给 `GetWindowLongPtrW` 用；Drop 时回收）
    image_path: std::sync::Mutex<Option<Box<String>>>,
}

impl PreviewHandler {
    fn new() -> Self {
        Self {
            model_path: std::sync::Mutex::new(None),
            parent: std::sync::Mutex::new(None),
            child: std::sync::Mutex::new(None),
            image_path: std::sync::Mutex::new(None),
        }
    }

    /// 按当前模型路径解析缓存图片；没有可用缓存时返回 None
    fn resolve_image(&self) -> Option<PathBuf> {
        let model_path = self.model_path.lock().ok()?.clone()?;
        let home = home_dir()?;
        cache::resolve_thumbnail(&home, &model_path)
    }

    /// 销毁子窗口（幂等）
    ///
    /// **先清 user data 再销毁窗口**：`DestroyWindow` 会同步发 `WM_DESTROY`，
    /// 若此前仍有 `WM_PAINT` 排在队列里（或销毁过程中重绘），窗口过程会照着
    /// user data 里的裸指针去读 `String` —— 而那时 `image_path` 可能已被释放。
    /// 这个顺序在 e2e 里表现为测试结束时的 `STATUS_ACCESS_VIOLATION`。
    fn destroy_child(&self) {
        let Ok(mut guard) = self.child.lock() else { return };
        if let Some(hwnd) = guard.take() {
            unsafe {
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                let _ = DestroyWindow(hwnd);
            }
        }
    }

    /// 更新子窗口位置，并把图片路径挂到 window user data 上
    fn apply_rect(&self, rect: &RECT) {
        let Ok(child_guard) = self.child.lock() else { return };
        let Some(child) = *child_guard else { return };

        unsafe {
            let _ = SetWindowPos(
                child,
                None,
                rect.left,
                rect.top,
                (rect.right - rect.left).max(0),
                (rect.bottom - rect.top).max(0),
                SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }

        // 重新解析一次图片路径：用户可能在预览窗格开着的时候重新生成了缩略图
        let resolved = self.resolve_image();
        if let Ok(mut slot) = self.image_path.lock() {
            // 先把新路径放进 Box 并取出裸指针，再释放旧的 —— 顺序反了会让 WM_PAINT
            // 短暂读到已释放内存（窗口是活的时候可能正好重绘）
            let new_box = resolved.map(|path| Box::new(path.to_string_lossy().into_owned()));
            let new_ptr = new_box
                .as_ref()
                .map(|boxed| &**boxed as *const String as isize)
                .unwrap_or(0);

            *slot = new_box;

            unsafe {
                windows::Win32::UI::WindowsAndMessaging::SetWindowLongPtrW(
                    child,
                    windows::Win32::UI::WindowsAndMessaging::GWLP_USERDATA,
                    new_ptr,
                );
                let _ = InvalidateRect(Some(child), None, true);
            }
        }
    }

    /// 创建子窗口（幂等）
    fn ensure_child(&self) {
        if self.child.lock().map(|guard| guard.is_some()).unwrap_or(false) {
            return;
        }
        let Ok(parent_guard) = self.parent.lock() else { return };
        let Some(parent) = *parent_guard else { return };

        REGISTER_CLASS.call_once(|| unsafe {
            let class_name: Vec<u16> = PREVIEW_CLASS_NAME
                .encode_utf16()
                .chain(std::iter::once(0))
                .collect();
            let instance = GetModuleHandleW(None).unwrap_or_default();
            let class = WNDCLASSW {
                style: CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(preview_wndproc),
                hInstance: instance.into(),
                lpszClassName: PCWSTR::from_raw(class_name.as_ptr()),
                ..Default::default()
            };
            // 失败通常只是"类已存在"，不影响后续 CreateWindow
            RegisterClassW(&class);
        });

        let class_name: Vec<u16> = PREVIEW_CLASS_NAME
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();

        unsafe {
            let created = CreateWindowExW(
                WINDOW_EX_STYLE::default(),
                PCWSTR::from_raw(class_name.as_ptr()),
                PCWSTR::from_raw(class_name.as_ptr()),
                WS_CHILD | WS_VISIBLE,
                0,
                0,
                0,
                0,
                Some(parent),
                None,
                None,
                None,
            );
            if let Ok(hwnd) = created {
                if !hwnd.is_invalid() {
                    let _ = ShowWindow(hwnd, SW_SHOW);
                    if let Ok(mut guard) = self.child.lock() {
                        *guard = Some(hwnd);
                    }
                }
            }
        }
    }
}

impl IPreviewHandler_Impl for PreviewHandler_Impl {
    fn SetWindow(&self, hwnd: HWND, prc: *const RECT) -> WinResult<()> {
        if hwnd.is_invalid() {
            return Err(E_POINTER.into());
        }
        {
            let mut guard = self.parent.lock().map_err(|_| E_FAIL)?;
            *guard = Some(hwnd);
        }
        self.ensure_child();
        if !prc.is_null() {
            // SAFETY: 宿主保证 prc 指向一个有效 RECT
            let rect = unsafe { *prc };
            self.apply_rect(&rect);
        }
        Ok(())
    }

    fn SetRect(&self, prc: *const RECT) -> WinResult<()> {
        if prc.is_null() {
            return Err(E_POINTER.into());
        }
        // SAFETY: 宿主保证 prc 指向一个有效 RECT
        let rect = unsafe { *prc };
        self.apply_rect(&rect);
        Ok(())
    }

    fn DoPreview(&self) -> WinResult<()> {
        // 子窗口在 SetWindow 里已建好；这里只确保它有内容并触发一次重绘。
        // 没有缓存也要返回成功 —— 返回失败会让资源管理器显示"无法预览"，
        // 而我们的提示文字比那句系统文案更有指导性。
        self.ensure_child();
        if let Ok(child_guard) = self.child.lock() {
            if let Some(child) = *child_guard {
                unsafe {
                    let _ = InvalidateRect(Some(child), None, true);
                }
            }
        }
        Ok(())
    }

    fn Unload(&self) -> WinResult<()> {
        // 用户切到别的文件：销毁子窗口，释放图片路径
        self.destroy_child();
        if let Ok(mut slot) = self.image_path.lock() {
            *slot = None;
        }
        Ok(())
    }

    fn SetFocus(&self) -> WinResult<()> {
        if let Ok(child_guard) = self.child.lock() {
            if let Some(child) = *child_guard {
                unsafe {
                    let _ = windows::Win32::UI::Input::KeyboardAndMouse::SetFocus(Some(child));
                }
            }
        }
        Ok(())
    }

    fn QueryFocus(&self) -> WinResult<HWND> {
        Ok(unsafe { windows::Win32::UI::Input::KeyboardAndMouse::GetFocus() })
    }

    fn TranslateAccelerator(&self, _pmsg: *const windows::Win32::UI::WindowsAndMessaging::MSG) -> WinResult<()> {
        // 预览窗格里没有可交互内容，不吞任何按键：返回失败即"我不处理，交回宿主"。
        // 返回成功会把快捷键（如 F5、方向键）截留在我们这里。
        Err(E_FAIL.into())
    }
}

impl IInitializeWithFile_Impl for PreviewHandler_Impl {
    fn Initialize(&self, pszfilepath: &PCWSTR, _grfmode: u32) -> WinResult<()> {
        if pszfilepath.is_null() {
            return Err(E_POINTER.into());
        }
        let path = unsafe { pszfilepath.to_string() }.map_err(|_| E_FAIL)?;
        // 与缩略图侧一致：这里**不校验扩展名**（范围由注册表决定），
        // 真正"不是模型"的情况由 resolve_thumbnail 内部的 is_supported_path 兜底
        let mut guard = self.model_path.lock().map_err(|_| E_FAIL)?;
        *guard = Some(path);
        Ok(())
    }
}

impl Drop for PreviewHandler {
    fn drop(&mut self) {
        // 顺序：先摘 user data → 销毁窗口 → 释放路径。
        // 窗口过程在 WM_PAINT 里按 user data 的裸指针读 String，任何"窗口还活着但
        // String 已释放"的窗口期都会读野指针（e2e 里表现为退出时 ACCESS_VIOLATION）。
        let child = self.child.lock().ok().and_then(|mut guard| guard.take());
        if let Some(hwnd) = child {
            unsafe {
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                let _ = DestroyWindow(hwnd);
            }
        }
        if let Ok(mut slot) = self.image_path.lock() {
            *slot = None;
        }
    }
}

/// 预览处理程序的类工厂
#[implement(windows::Win32::System::Com::IClassFactory)]
pub struct PreviewClassFactory;

impl windows::Win32::System::Com::IClassFactory_Impl for PreviewClassFactory_Impl {
    fn CreateInstance(
        &self,
        punkouter: windows::core::Ref<'_, windows::core::IUnknown>,
        riid: *const GUID,
        ppvobject: *mut *mut core::ffi::c_void,
    ) -> WinResult<()> {
        if !punkouter.is_null() {
            return Err(CLASS_E_NOAGGREGATION.into());
        }
        if riid.is_null() || ppvobject.is_null() {
            return Err(E_POINTER.into());
        }
        let preview: IPreviewHandler = PreviewHandler::new().into();
        let unknown: windows::core::IUnknown = preview.cast()?;
        if unsafe { unknown.query(riid, ppvobject) }.is_err() {
            return Err(windows::Win32::Foundation::E_NOINTERFACE.into());
        }
        Ok(())
    }

    fn LockServer(&self, _flock: windows::core::BOOL) -> WinResult<()> {
        Ok(())
    }
}

/// 供 `DllGetClassObject` 复用的入口：把预览处理程序的类工厂交给调用方
pub(crate) fn class_factory() -> windows::Win32::System::Com::IClassFactory {
    PreviewClassFactory.into()
}

/// 预览处理程序的 CLSID（供 `DllGetClassObject` 比对）
pub(crate) fn preview_clsid() -> GUID {
    clsid()
}

// `clsid_to_string` / `S_OK` / `HRESULT` 的引用点：前者用于文档与测试，后两者由
// `DllGetClassObject` 的返回类型与 QI 判定间接用到（见 lib.rs 的测试）。
