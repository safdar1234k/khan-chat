//! Runs the KHAN Sandbox inside a small virtual machine (QEMU). Used on Windows and Mac.
//! The guest side is sandbox-vm/khan-init; this file speaks its simple text protocol over a local TCP port.
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

pub struct Vm {
    child: Child,
    stream: TcpStream,
    pub network: bool,
}

pub struct Outcome {
    pub code: i32,
    pub out: Vec<u8>,
    pub err: Vec<u8>,
}

fn accel() -> &'static str {
    if cfg!(target_os = "windows") { "whpx:tcg" } else if cfg!(target_os = "macos") { "hvf:tcg" } else { "kvm:tcg" }
}

fn read_line(s: &mut TcpStream) -> Result<String, String> {
    let mut line = Vec::new();
    let mut b = [0u8; 1];
    loop {
        match s.read(&mut b) {
            Ok(0) => return Err("The sandbox machine closed the connection.".into()),
            Ok(_) => { if b[0] == b'\n' { break; } line.push(b[0]); }
            Err(e) => return Err(format!("The sandbox machine did not answer: {e}")),
        }
    }
    Ok(String::from_utf8_lossy(&line).trim().to_string())
}

fn read_n(s: &mut TcpStream, n: usize) -> Result<Vec<u8>, String> {
    let mut buf = vec![0u8; n];
    s.read_exact(&mut buf).map_err(|e| format!("The sandbox machine stopped answering: {e}"))?;
    Ok(buf)
}

impl Vm {
    /// Starts QEMU from `root` (which holds qemu/ and vm/) and waits until the guest says READY.
    pub fn start(root: &Path, network: bool) -> Result<Vm, String> {
        let exe = if cfg!(windows) { "qemu-system-x86_64.exe" } else { "qemu-system-x86_64" };
        let qemu = root.join("qemu").join(exe);
        if !qemu.exists() { return Err("The sandbox package has no virtual machine for this system.".into()); }
        let port = TcpListener::bind("127.0.0.1:0").and_then(|l| l.local_addr()).map_err(|e| e.to_string())?.port();
        let vm = root.join("vm");
        let append = format!("root=/dev/vda rootfstype=ext4 rw init=/khan-init quiet khan_net={}", if network { 1 } else { 0 });
        let mut cmd = Command::new(&qemu);
        cmd.arg("-L").arg(root.join("qemu").join("share"))
            .args(["-machine", &format!("q35,accel={}", accel()), "-m", "1024", "-smp", "2", "-display", "none", "-no-reboot"])
            .arg("-kernel").arg(vm.join("vmlinuz"))
            .arg("-initrd").arg(vm.join("initramfs"))
            .args(["-append", &append])
            .arg("-drive").arg(format!("file={},format=raw,if=virtio,snapshot=on", vm.join("rootfs.img").display()))
            .arg("-chardev").arg(format!("socket,id=agent,host=127.0.0.1,port={port},server=on,wait=off"))
            .args(["-serial", "chardev:agent"]);
        if network { cmd.args(["-nic", "user,model=virtio-net-pci"]); } else { cmd.args(["-nic", "none"]); }
        #[cfg(windows)]
        { use std::os::windows::process::CommandExt; cmd.creation_flags(0x08000000); } // no console window
        let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn()
            .map_err(|e| format!("Could not start the virtual machine: {e}"))?;
        let started = Instant::now();
        let stream = loop {
            if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
                let mut msg = String::new();
                if let Some(mut e) = child.stderr.take() { let _ = e.read_to_string(&mut msg); }
                return Err(format!("The virtual machine stopped at start ({status}). {}", msg.trim()));
            }
            match TcpStream::connect_timeout(&format!("127.0.0.1:{port}").parse().unwrap(), Duration::from_secs(2)) {
                Ok(s) => break s,
                Err(_) if started.elapsed() < Duration::from_secs(180) => std::thread::sleep(Duration::from_millis(500)),
                Err(e) => { let _ = child.kill(); return Err(format!("Could not reach the virtual machine: {e}")); }
            }
        };
        stream.set_read_timeout(Some(Duration::from_secs(240))).ok();
        let mut vm = Vm { child, stream, network };
        // wait for the READY line (boot can take a while without hardware acceleration)
        let deadline = Instant::now() + Duration::from_secs(240);
        loop {
            match read_line(&mut vm.stream) {
                Ok(l) if l == "READY" => break,
                Ok(_) if Instant::now() < deadline => continue,
                Ok(_) => { vm.stop(); return Err("The virtual machine did not finish starting.".into()); }
                Err(e) => { vm.stop(); return Err(e); }
            }
        }
        Ok(vm)
    }

    pub fn alive(&mut self) -> bool { matches!(self.child.try_wait(), Ok(None)) }

    pub fn run(&mut self, script: &str) -> Result<Outcome, String> {
        let data = script.as_bytes();
        self.stream.write_all(format!("RUN {}\n", data.len()).as_bytes()).map_err(|e| e.to_string())?;
        self.stream.write_all(data).map_err(|e| e.to_string())?;
        let head = read_line(&mut self.stream)?;
        let p: Vec<&str> = head.split_whitespace().collect();
        if p.len() != 4 || p[0] != "RES" { return Err(format!("Unexpected answer from the sandbox: {head}")); }
        let (code, no, ne): (i32, usize, usize) = (p[1].parse().unwrap_or(-1), p[2].parse().unwrap_or(0), p[3].parse().unwrap_or(0));
        Ok(Outcome { code, out: read_n(&mut self.stream, no)?, err: read_n(&mut self.stream, ne)? })
    }

    /// Replaces /work in the guest with the contents of `dir`.
    pub fn put_dir(&mut self, dir: &Path) -> Result<(), String> {
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        {
            let mut tar = tar::Builder::new(&mut gz);
            tar.append_dir_all(".", dir).map_err(|e| e.to_string())?;
            tar.finish().map_err(|e| e.to_string())?;
        }
        let bytes = gz.finish().map_err(|e| e.to_string())?;
        self.stream.write_all(format!("PUT {}\n", bytes.len()).as_bytes()).map_err(|e| e.to_string())?;
        self.stream.write_all(&bytes).map_err(|e| e.to_string())?;
        let ans = read_line(&mut self.stream)?;
        if ans == "OK" { Ok(()) } else { Err(format!("The sandbox could not take the files: {ans}")) }
    }

    /// Replaces the contents of `dir` with the guest's /work.
    pub fn get_into(&mut self, dir: &Path) -> Result<(), String> {
        self.stream.write_all(b"GET\n").map_err(|e| e.to_string())?;
        let head = read_line(&mut self.stream)?;
        let n: usize = head.strip_prefix("DAT ").and_then(|v| v.parse().ok()).ok_or_else(|| format!("Unexpected answer from the sandbox: {head}"))?;
        let bytes = read_n(&mut self.stream, n)?;
        if dir.exists() { std::fs::remove_dir_all(dir).map_err(|e| e.to_string())?; }
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(&bytes[..]));
        for entry in archive.entries().map_err(|e| e.to_string())? {
            if let Ok(mut e) = entry { let _ = e.unpack_in(dir); } // links that cannot be made (Windows) are skipped
        }
        Ok(())
    }

    pub fn stop(&mut self) {
        let _ = self.stream.write_all(b"BYE\n");
        std::thread::sleep(Duration::from_millis(300));
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for Vm { fn drop(&mut self) { let _ = self.child.kill(); let _ = self.child.wait(); } }
