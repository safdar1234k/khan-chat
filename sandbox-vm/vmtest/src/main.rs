// Boots the real guest through the same Rust code the app uses (src-tauri/src/vm.rs).
#[path = "../../../src-tauri/src/vm.rs"]
mod vm;
use std::path::Path;

fn main() {
    let root = std::env::args().nth(1).expect("package folder");
    let t = std::time::Instant::now();
    let mut v = vm::Vm::start(Path::new(&root), false).expect("start");
    println!("started in {:?}", t.elapsed());
    let work = std::env::temp_dir().join("vmtest-work");
    let _ = std::fs::remove_dir_all(&work);
    std::fs::create_dir_all(work.join("sub")).unwrap();
    std::fs::write(work.join("in.txt"), "from host").unwrap();
    std::fs::write(work.join("sub/deep.txt"), "deep").unwrap();
    v.put_dir(&work).expect("put");
    let r = v.run("cat in.txt; echo made > out.txt; rm sub/deep.txt; echo oops >&2; exit 4").expect("run");
    println!("code {} out {:?} err {:?}", r.code, String::from_utf8_lossy(&r.out), String::from_utf8_lossy(&r.err));
    assert_eq!(r.code, 4);
    assert!(String::from_utf8_lossy(&r.out).contains("from host"));
    v.get_into(&work).expect("get");
    assert_eq!(std::fs::read_to_string(work.join("out.txt")).unwrap().trim(), "made");
    assert!(!work.join("sub/deep.txt").exists());
    let r = v.run("python3 -c 'print(6*7)'").expect("run2");
    assert!(String::from_utf8_lossy(&r.out).contains("42"));
    v.stop();
    println!("HOST VM CODE OK");
}
