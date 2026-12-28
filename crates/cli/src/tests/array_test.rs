use std::fs;

use tree_sitter_generate::{ALLOC_HEADER, ARRAY_HEADER};

use crate::tests::helpers::{c_tests::CTest, fixtures::root_dir};

#[test]
fn test_lib_array_aliasing() {
    CTest::new("array_test.c")
        .include(root_dir().join("lib/src"))
        .run();
}

#[test]
fn test_generated_array_template_aliasing() {
    let headers = tempfile::tempdir().unwrap();
    fs::write(headers.path().join("alloc.h"), ALLOC_HEADER).unwrap();
    fs::write(headers.path().join("array.h"), ARRAY_HEADER).unwrap();
    CTest::new("array_test.c").include(headers.path()).run();
}
