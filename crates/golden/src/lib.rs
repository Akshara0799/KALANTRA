//! Golden-image tests for Kalantra's renderer (test-only crate; the library is empty).
//!
//! `tests/golden.rs` builds small procedural projects (no media files), renders one frame of each
//! through the CPU reference compositor (`kalantra-render`) and compares it with a committed PNG
//! in `goldens/` using `kalantra_testkit::golden`. The same scenes are composited on the GPU
//! (`kalantra-gpu`) when an adapter is available and compared with the CPU result.
//!
//! Regenerate references with `KALANTRA_BLESS=1 cargo test -p kalantra-golden`.
