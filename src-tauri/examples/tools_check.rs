//! Verificación de las herramientas de llama.cpp (L6) en un workspace temporal.
//!
//! `cargo run --example tools_check` desde `src-tauri/`. No toca ficheros del usuario:
//! crea un proyecto de prueba en `/tmp` y comprueba el confinamiento, la lectura, el
//! listado, la búsqueda, la escritura, la edición y el shell.

use std::fs;
use std::path::PathBuf;

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let root: PathBuf = std::env::temp_dir().join(format!("llama-tools-check-{}", std::process::id()));
    fs::create_dir_all(root.join("sub")).expect("workspace");
    fs::write(root.join("hola.txt"), "linea uno\nlinea dos\n").expect("fichero");
    fs::write(root.join("sub/otro.md"), "# otro\n").expect("fichero 2");
    let workspace = root.display().to_string();

    // write
    let written = pi_harness_lib::llama_tools::llama_tool_write(
        workspace.clone(),
        "nuevo.txt".into(),
        "contenido nuevo\n".into(),
    )
    .await
    .expect("write");
    assert_eq!(written["ok"], true, "{written}");
    println!("write: ok");

    // read
    let read = pi_harness_lib::llama_tools::llama_tool_read(workspace.clone(), "nuevo.txt".into())
        .await
        .expect("read");
    assert_eq!(read["ok"], true, "{read}");
    assert!(read["output"].as_str().unwrap_or("").contains("contenido nuevo"));
    println!("read: ok");

    // list
    let listed = pi_harness_lib::llama_tools::llama_tool_list(workspace.clone(), None)
        .await
        .expect("list");
    let listing = listed["output"].as_str().unwrap_or("");
    assert!(listing.contains("hola.txt"), "{listing}");
    assert!(listing.contains("sub/"), "{listing}");
    println!("list: ok");

    // search
    let found = pi_harness_lib::llama_tools::llama_tool_search(workspace.clone(), "otro".into())
        .await
        .expect("search");
    assert!(found["output"].as_str().unwrap_or("").contains("otro.md"), "{found}");
    println!("search: ok");

    // edit
    let edited = pi_harness_lib::llama_tools::llama_tool_edit(
        workspace.clone(),
        "hola.txt".into(),
        "linea dos".into(),
        "linea DOS".into(),
    )
    .await
    .expect("edit");
    assert_eq!(edited["ok"], true, "{edited}");
    let after = fs::read_to_string(root.join("hola.txt")).unwrap();
    assert!(after.contains("linea DOS"), "{after}");
    assert!(after.contains("linea uno"));
    println!("edit: ok");

    // edit con texto que no existe → error para el modelo, sin tocar el fichero
    let missing = pi_harness_lib::llama_tools::llama_tool_edit(
        workspace.clone(),
        "hola.txt".into(),
        "no existe".into(),
        "x".into(),
    )
    .await
    .expect("edit fallido");
    assert_eq!(missing["ok"], false);
    println!("edit sin coincidencia: error reportado");

    // confinamiento: leer fuera del workspace
    let outside = pi_harness_lib::llama_tools::llama_tool_read(workspace.clone(), "/etc/hostname".into())
        .await
        .expect("read fuera");
    assert_eq!(outside["ok"], false, "{outside}");
    println!("lectura fuera del workspace: rechazada");

    // shell dentro del workspace
    let shell = pi_harness_lib::llama_tools::llama_tool_shell(
        workspace.clone(),
        "pwd && echo hola-desde-shell".into(),
        None,
        Some(15_000),
    )
    .await
    .expect("shell");
    let out = shell["output"].as_str().unwrap_or("");
    assert_eq!(shell["ok"], true, "{shell}");
    assert!(out.contains("hola-desde-shell"), "{out}");
    assert!(out.contains(&workspace), "el cwd debe ser el workspace: {out}");
    println!("shell: ok");

    // shell con cwd fuera → rechazado sin ejecutar
    let escaped = pi_harness_lib::llama_tools::llama_tool_shell(
        workspace.clone(),
        "pwd".into(),
        Some("/etc".into()),
        Some(15_000),
    )
    .await
    .expect("shell fuera");
    assert_eq!(escaped["ok"], false, "{escaped}");
    println!("shell con cwd fuera: rechazado");

    // shell que falla: es un resultado, no una excepción
    let failed = pi_harness_lib::llama_tools::llama_tool_shell(
        workspace.clone(),
        "exit 3".into(),
        None,
        Some(15_000),
    )
    .await
    .expect("shell código 3");
    assert_eq!(failed["ok"], false);
    assert_eq!(failed["exitCode"], 3);
    println!("shell con código 3: reportado");

    let _ = fs::remove_dir_all(&root);
    println!("OK herramientas llama.cpp");
}
