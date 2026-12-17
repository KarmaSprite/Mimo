fn main() {
    if cfg!(feature = "native-widget")
        && std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
    {
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        let widget = std::env::current_dir()
            .unwrap()
            .join("src/resident/widget.cpp");
        println!("cargo:rerun-if-changed={}", widget.display());
        let cc = std::process::Command::new("cl.exe")
            .current_dir(&out)
            .args([
                "/nologo",
                "/c",
                "/O2",
                "/MD",
                "/std:c++17",
                "/utf-8",
                "/EHsc",
                "/W4",
                "/DUNICODE",
                "/D_UNICODE",
            ])
            .arg(widget)
            .status()
            .expect("native-widget requires the MSVC x64 developer environment");
        assert!(cc.success(), "native widget failed to compile");
        assert!(std::process::Command::new("lib.exe")
            .current_dir(&out)
            .args(["/nologo", "/out:mimo_widget.lib", "widget.obj"])
            .status()
            .unwrap()
            .success());
        println!("cargo:rustc-link-search=native={}", out.display());
        println!("cargo:rustc-link-lib=static=mimo_widget");
        println!("cargo:rustc-link-lib=gdiplus");
    }
    tauri_build::build();
}
