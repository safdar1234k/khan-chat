"""Boots the guest with QEMU and checks the command channel. Used by the build to prove the image works."""
import base64, io, os, socket, subprocess, sys, tarfile, time

def read_line(s):
    buf = b''
    while not buf.endswith(b'\n'):
        c = s.recv(1)
        if not c: raise RuntimeError('connection closed; got %r' % buf)
        buf += c
    return buf.strip().decode(errors='replace')
def read_n(s, n):
    buf = b''
    while len(buf) < n:
        c = s.recv(min(65536, n - len(buf)))
        if not c: raise RuntimeError('short read')
        buf += c
    return buf

qemu, kernel, initrd, image, accel = sys.argv[1:6]
share = sys.argv[6] if len(sys.argv) > 6 else None
port = 45123
args = [qemu] + (['-L', share] if share else []) + ['-machine', f'q35,accel={accel}', '-m', '1024', '-smp', '2', '-display', 'none', '-no-reboot',
        '-kernel', kernel, '-initrd', initrd,
        '-append', 'root=/dev/vda rootfstype=ext4 rw init=/khan-init quiet khan_net=0',
        '-drive', f'file={image},format=raw,if=virtio,snapshot=on',
        '-chardev', f'socket,id=agent,host=127.0.0.1,port={port},server=on,wait=off', '-serial', 'chardev:agent',
        '-nic', 'none']
vm = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
t0 = time.time(); s = None
while time.time() - t0 < 120:
    try: s = socket.create_connection(('127.0.0.1', port), timeout=5); break
    except OSError: time.sleep(1)
if not s:
    print('could not connect; qemu exit code:', vm.poll())
    if sys.platform == 'win32': subprocess.run(['netstat', '-ano'])
    if vm.poll() is None: vm.kill()
    print('qemu stderr:', vm.stderr.read()[:2000].decode(errors='replace'))
    sys.exit(1)
s.settimeout(240)
line = ''
while line != 'READY': line = read_line(s)
print('booted in %.0fs' % (time.time() - t0))

def run(script):
    data = script.encode(); s.sendall(b'RUN %d\n' % len(data) + data)
    _, code, no, ne = read_line(s).split()
    return int(code), read_n(s, int(no)).decode(), read_n(s, int(ne)).decode()

print(run('echo hello; python3 --version; node --version; git --version'))
code, out, err = run('echo to-stderr >&2; exit 3'); assert code == 3 and 'to-stderr' in err, (code, out, err)
code, out, err = run('sleep 1; echo slept'); assert code == 0 and 'slept' in out
# files in and out
buf = io.BytesIO()
with tarfile.open(fileobj=buf, mode='w:gz') as t:
    d = b'from host'; i = tarfile.TarInfo('in.txt'); i.size = len(d); t.addfile(i, io.BytesIO(d))
s.sendall(b'PUT %d\n' % len(buf.getvalue()) + buf.getvalue()); r = read_line(s); print('PUT ->', r, 'bytes sent', len(buf.getvalue())); assert r == 'OK', r
print(run('pwd; ls -la /work; ls -la /tmp'))
code, out, err = run('cat in.txt; echo made-in-vm > out.txt'); assert 'from host' in out, (out, err)
s.sendall(b'GET\n'); head = read_line(s).split(); assert head[0] == 'DAT'
with tarfile.open(fileobj=io.BytesIO(read_n(s, int(head[1]))), mode='r:gz') as t:
    names = [m.name for m in t.getmembers()]; print('files back:', names); assert any(n.endswith('out.txt') for n in names)
code, out, err = run('curl -sS -m 4 https://example.com >/dev/null && echo NET-OPEN || echo net-closed'); print('network:', out.strip())
s.sendall(b'BYE\n'); time.sleep(2); vm.kill(); print('VM CHANNEL OK')
