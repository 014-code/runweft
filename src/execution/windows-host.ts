import { WINDOWS_NATIVE_API } from './windows-native-api.ts'

// Derived from the source process host: token attributes and kill-on-close Job
// are identical; desktop/browser/enterprise adapters are intentionally absent.
export const WINDOWS_HOST = WINDOWS_NATIVE_API + String.raw`
sys.stdin.reconfigure(encoding='utf-8');sys.stdout.reconfigure(encoding='utf-8')
spec=json.loads(sys.stdin.readline())
raw_root=str(pathlib.Path(spec['root']).resolve(strict=True))
root=pathlib.Path(raw_root if raw_root.startswith('\\\\?\\') else '\\\\?\\'+raw_root)
owner=owner_sid();require_ntfs(root)
name='Runweft.Execution.'+uuid.uuid4().hex
sid=P();job=None;child=None;parent=None;caps=[];handles=[];made=False;stopped=threading.Event();result=None
def control():
 try: sys.stdin.readline()
 finally: stopped.set()
threading.Thread(target=control,daemon=True).start()
def capability(name):
 groups=P();gc=D();array=P();count=D()
 check(derive_cap(name,C.byref(groups),C.byref(gc),C.byref(array),C.byref(count)),'derive_capability')
 for pointer in C.cast(groups,C.POINTER(P))[:gc.value]:localfree(pointer)
 localfree(groups)
 values=list(C.cast(array,C.POINTER(P))[:count.value]);localfree(array)
 return values
try:
 parent=open_process(0x100000,False,spec['parentPid']);check(parent,'parent_handle')
 if wait(parent,0)!=258:raise RuntimeError('parent_exited_before_start')
 hr=create_profile(name,name,'Runweft isolated process',None,0,C.byref(sid))
 if hr:raise OSError(hr & 0xffffffff,'create_profile')
 made=True;text=sid_text(sid)
 audit={'lpac':True,'profile':name,'sid':text,'capabilities':['registryRead','internetClient',spec['capability']],'profileDeleted':False,'permissionsRevoked':False}
 (root/'control'/'security.json').write_text(json.dumps(audit),encoding='utf-8')
 set_acl(root,owner,text,'FRFX',inherit_sid=False)
 tree_acl(root/'control',owner)
 tree_acl(root/'inputs',owner,text,'FRFX')
 tree_acl(root/'work',owner,text,'FRFWFXSD',True)
 for cap in audit['capabilities']:caps.extend(capability(cap))
 cap_array=(SIDATTR*len(caps))(*[SIDATTR(pointer,4) for pointer in caps]);sc=SC(sid,C.cast(cap_array,P),len(caps),0)
 job=create_job(None,None);check(job,'job')
 limits=JL();limits.basic.flags=0x2000;check(set_job(job,9,C.byref(limits),C.sizeof(limits)),'job_limits')
 sa=SA(C.sizeof(SA),None,True)
 for target,access,creation in [('NUL',0x80000000,3),(str(root/'control'/'stdout.log'),0x40000000,2),(str(root/'control'/'stderr.log'),0x40000000,2)]:
  handle=create_file(target,access,3,C.byref(sa),creation,0x80,None);check(handle and handle!=P(-1).value,'stdio');handles.append(handle)
 inherited=(P*3)(*handles);lpac=D(1);job_list=P(job)
 values=[(0x20009,sc),(0x2000d,job_list),(0x2000f,lpac),(0x20002,inherited)]
 size=Z();init_attrs(None,len(values),0,C.byref(size));attrs=C.create_string_buffer(size.value)
 check(init_attrs(attrs,len(values),0,C.byref(size)),'attributes')
 try:
  for key,value in values:check(update_attr(attrs,0,key,C.byref(value),C.sizeof(value),None,None),'attribute')
  sx=SX();sx.si.cb=C.sizeof(sx);sx.attrs=C.cast(attrs,P);sx.si.flags=0x100;sx.si.stdin,sx.si.stdout,sx.si.stderr=handles
  environment=spec['environment'];environment.update({'SystemRoot':os.environ['SystemRoot'],'WINDIR':os.environ['SystemRoot']})
  block=C.create_unicode_buffer('\0'.join(key+'='+value for key,value in sorted(environment.items()))+'\0\0')
  command=C.create_unicode_buffer(subprocess.list2cmdline([spec['executable'],*spec['args']]))
  pi=PI()
  if stopped.is_set():raise RuntimeError('stopped_before_start')
  check(create_process(spec['executable'],command,None,None,True,0x80000|0x400|0x8,block,startup_path(root/'work'),C.byref(sx),C.byref(pi)),'create_lpac_process')
  child=pi.process;close(pi.thread)
 finally:delete_attrs(attrs)
 token=P();check(get_token(child,8,C.byref(token)),'child_token')
 try:
  ac=D();used=D();check(token_info(token,29,C.byref(ac),4,C.byref(used)),'appcontainer_token')
  if ac.value!=1:raise RuntimeError('not_appcontainer')
 finally:close(token)
 print(json.dumps({'type':'started','pid':pi.pid}),flush=True)
 deadline=time.monotonic()+spec['timeoutMs']/1000;status='completed'
 while wait(child,25)==258:
  if stopped.is_set() or wait(parent,0)!=258:status='cancelled'
  elif time.monotonic()>deadline:status='timed_out'
  else:continue
  drain_job(job,137);break
 code=D();check(get_exit(child,C.byref(code)),'exit_code')
 drain_job(job,137)
 result={'status':status,'exitCode':code.value,'process_tree_exited':True,'pid':pi.pid,'lpac':True}
except Exception as error:
 if child:result={'status':'host_error','error':str(error),'outcome_unknown':True,'script_body_not_started':False}
 else:result={'status':'preparation_failed','error':str(error),'script_body_not_started':True,'process_tree_exited':True}
finally:
 if job:drain_job(job,137);close(job)
 if child:close(child)
 for handle in handles:close(handle)
 if parent:close(parent)
 for pointer in caps:localfree(pointer)
 if made:
  try:
   tree_acl(root/'work',owner);tree_acl(root/'inputs',owner);set_acl(root,owner)
   audit['permissionsRevoked']=True
  finally:
   hr=delete_profile(name)
   audit['profileDeleted']=hr==0
   (root/'control'/'security.json').write_text(json.dumps(audit),encoding='utf-8')
   if hr:raise OSError(hr & 0xffffffff,'delete_profile')
 if sid:free_sid(sid)
if result is not None:print(json.dumps(result),flush=True)
`

export const PREPARE_RUNTIME_ACL = WINDOWS_NATIVE_API + String.raw`
spec=json.loads(sys.stdin.read());root=pathlib.Path(spec['root']).resolve(strict=True);require_ntfs(root)
groups=P();gc=D();array=P();count=D()
check(derive_cap(spec['capability'],C.byref(groups),C.byref(gc),C.byref(array),C.byref(count)),'runtime_capability')
try:
 if count.value!=1:raise RuntimeError('invalid_runtime_capability')
 tree_acl(root,owner_sid(),sid_text(C.cast(array,C.POINTER(P))[0]),'FRFX')
finally:
 for pointer in C.cast(groups,C.POINTER(P))[:gc.value]:localfree(pointer)
 localfree(groups)
 for pointer in C.cast(array,C.POINTER(P))[:count.value]:localfree(pointer)
 localfree(array)
print('ready')
`
