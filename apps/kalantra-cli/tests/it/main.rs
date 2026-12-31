mod cli;
mod workflows;

fn kalantra_command() -> std::process::Command {
    let executable = std::env::var_os("NEXTEST_BIN_EXE_kalantra_cli").unwrap_or_else(|| env!("CARGO_BIN_EXE_kalantra-cli").into());
    std::process::Command::new(executable)
}

#[test]
fn cli_executable_is_resolved() {
    assert!(std::path::Path::new(kalantra_command().get_program()).is_file());
}
