//! 让 DLL 只导出 COM 必需的两个入口。
//!
//! 不加这个文件时链接器会给出 `LNK4104: 导出符号应为 PRIVATE` —— Rust 的 cdylib 默认导出
//! 所有 `#[no_mangle]` 符号，而 Shell 扩展只需要 `DllGetClassObject` / `DllCanUnloadNow`。
//! 多导出的符号没有功能收益，却会被某些安全软件当成可疑行为。
//!
//! **必须用 `rustc-link-arg-cdylib` 而不是 `rustc-link-arg`**：后者会连测试可执行文件一起带上
//! `/DEF`，而测试里没有那两个 COM 入口，链接会以 LNK2001 失败。

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let manifest = std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR");
        let def = std::path::Path::new(&manifest).join("model_thumb_shell.def");
        // 只作用于 cdylib（= 真正被打包的那个 DLL），不波及 test/bin 目标
        println!("cargo:rustc-link-arg-cdylib=/DEF:{}", def.display());
        println!("cargo:rerun-if-changed={}", def.display());
    }
}
