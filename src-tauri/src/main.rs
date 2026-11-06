// Prevents an extra console window on Windows; harmless on macOS and Linux.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    pi_harness_lib::run()
}
