// Main-owned supervisor for high-permission native scripts and descendants.
// NOTE_EXIT (supported on macOS) also stops the child if Electron Main dies.
export const PROCESS_SUPERVISOR = String.raw`
import json,os,select,signal,subprocess,sys,time
spec=json.load(sys.stdin)
queue=select.kqueue()
queue.control([select.kevent(os.getppid(),filter=select.KQ_FILTER_PROC,
    flags=select.KQ_EV_ADD|select.KQ_EV_ENABLE,fflags=select.KQ_NOTE_EXIT)],0)
stop=False

def terminate(signum,frame):
    global stop
    stop=True
signal.signal(signal.SIGTERM,terminate)
signal.signal(signal.SIGINT,terminate)
child=None
known={}
def snapshot():
    rows={}
    result=subprocess.run(['/bin/ps','-axo','pid=,ppid=,pgid=,lstart='],capture_output=True,text=True)
    for line in result.stdout.splitlines():
        fields=line.split(None,3)
        if len(fields)==4:
            rows[int(fields[0])]=(int(fields[1]),int(fields[2]),fields[3])
    return rows

def capture():
    rows=snapshot()
    members={pid for pid,started in known.items() if pid in rows and rows[pid][2]==started}
    if child.poll() is None: members.add(child.pid)
    while True:
        found={pid for pid,row in rows.items() if row[0] in members}
        if found<=members: break
        members.update(found)
    for pid in members:
        if pid in rows: known[pid]=rows[pid][2]
    return rows

def reclaim():
    rows=capture()
    members={pid for pid,started in known.items() if pid in rows and rows[pid][2]==started}
    groups={rows[pid][1] for pid in members if rows[pid][1] in members}
    if child.pid in members or any(rows[pid][1]==child.pid for pid in members): groups.add(child.pid)
    for group in groups:
        try: os.killpg(group,signal.SIGKILL)
        except ProcessLookupError: pass
    for pid in members:
        try: os.kill(pid,signal.SIGKILL)
        except ProcessLookupError: pass

try:
    child=subprocess.Popen(spec['args'],stdin=subprocess.DEVNULL,
        env=spec['environment'],start_new_session=True)
    deadline=time.monotonic()+spec['timeoutMs']/1000
    while True:
        rows=capture()
        exited=child.poll()
        descendants={pid for pid,started in known.items() if pid!=child.pid and pid in rows and rows[pid][2]==started}
        if exited is not None and (not spec.get('retainDescendants',False) or not descendants): sys.exit(exited)
        if queue.control(None,1,0.05): stop=True
        if stop or time.monotonic()>=deadline:
            reclaim()
            child.wait()
            sys.exit(124 if not stop else 143)
finally:
    if child:
        reclaim()
        child.wait()
    queue.close()
`
