// Fixed Main-owned Win32 bindings. This code never comes from a model or package.
export const WINDOWS_NATIVE_API = String.raw`
import ctypes as C
from ctypes import wintypes as W
import json,os,pathlib,subprocess,sys,threading,time,uuid
K=C.WinDLL('kernel32',use_last_error=True)
U=C.WinDLL('userenv',use_last_error=True)
A=C.WinDLL('advapi32',use_last_error=True)
P,D,Z=C.c_void_p,W.DWORD,C.c_size_t
def api(dll,name,args,result=W.BOOL):
 f=getattr(dll,name); f.argtypes=args; f.restype=result; return f
def check(ok,what):
 if not ok: raise OSError(C.get_last_error(),what)
class SI(C.Structure):
 _fields_=[('cb',D),('reserved',W.LPWSTR),('desktop',W.LPWSTR),('title',W.LPWSTR),('x',D),('y',D),('xs',D),('ys',D),('xc',D),('yc',D),('fill',D),('flags',D),('show',W.WORD),('cb2',W.WORD),('reserved2',P),('stdin',P),('stdout',P),('stderr',P)]
class SX(C.Structure):
 _fields_=[('si',SI),('attrs',P)]
class PI(C.Structure):
 _fields_=[('process',P),('thread',P),('pid',D),('tid',D)]
class SC(C.Structure):
 _fields_=[('sid',P),('caps',P),('count',D),('reserved',D)]
class SIDATTR(C.Structure):
 _fields_=[('sid',P),('attributes',D)]
class SA(C.Structure):
 _fields_=[('size',D),('sd',P),('inherit',W.BOOL)]
class BL(C.Structure):
 _fields_=[('processTime',C.c_int64),('jobTime',C.c_int64),('flags',D),('minws',Z),('maxws',Z),('active',D),('affinity',Z),('priority',D),('scheduling',D)]
class JL(C.Structure):
 _fields_=[('basic',BL),('io',C.c_uint64*6),('processMemory',Z),('jobMemory',Z),('peakProcess',Z),('peakJob',Z)]
class JA(C.Structure):
 _fields_=[('userTime',C.c_int64),('kernelTime',C.c_int64),('periodUser',C.c_int64),('periodKernel',C.c_int64),('pageFaults',D),('total',D),('active',D),('terminated',D)]
create_profile=api(U,'CreateAppContainerProfile',[W.LPCWSTR,W.LPCWSTR,W.LPCWSTR,P,D,C.POINTER(P)],C.c_long)
delete_profile=api(U,'DeleteAppContainerProfile',[W.LPCWSTR],C.c_long)
free_sid=api(A,'FreeSid',[P],P)
sid_string=api(A,'ConvertSidToStringSidW',[P,C.POINTER(W.LPWSTR)])
close=api(K,'CloseHandle',[P])
localfree=api(K,'LocalFree',[P],P)
init_attrs=api(K,'InitializeProcThreadAttributeList',[P,D,D,C.POINTER(Z)])
update_attr=api(K,'UpdateProcThreadAttribute',[P,D,Z,P,Z,P,P])
delete_attrs=api(K,'DeleteProcThreadAttributeList',[P],None)
create_job=api(K,'CreateJobObjectW',[P,W.LPCWSTR],P)
set_job=api(K,'SetInformationJobObject',[P,C.c_int,P,D])
query_job=api(K,'QueryInformationJobObject',[P,C.c_int,P,D,P])
terminate_job=api(K,'TerminateJobObject',[P,W.UINT])
create_process=api(K,'CreateProcessW',[W.LPCWSTR,W.LPWSTR,P,P,W.BOOL,D,P,W.LPCWSTR,C.POINTER(SX),C.POINTER(PI)])
wait=api(K,'WaitForSingleObject',[P,D],D)
get_exit=api(K,'GetExitCodeProcess',[P,C.POINTER(D)])
open_process=api(K,'OpenProcess',[D,W.BOOL,D],P)
get_current=api(K,'GetCurrentProcess',[],P)
get_token=api(A,'OpenProcessToken',[P,D,C.POINTER(P)])
token_info=api(A,'GetTokenInformation',[P,C.c_int,P,D,C.POINTER(D)])
convert_sd=api(A,'ConvertStringSecurityDescriptorToSecurityDescriptorW',[W.LPCWSTR,D,C.POINTER(P),P])
get_dacl=api(A,'GetSecurityDescriptorDacl',[P,C.POINTER(W.BOOL),C.POINTER(P),C.POINTER(W.BOOL)])
get_sacl=api(A,'GetSecurityDescriptorSacl',[P,C.POINTER(W.BOOL),C.POINTER(P),C.POINTER(W.BOOL)])
set_security=api(A,'SetNamedSecurityInfoW',[W.LPWSTR,D,D,P,P,P,P],D)
derive_cap=api(C.WinDLL('kernelbase',use_last_error=True),'DeriveCapabilitySidsFromName',[W.LPCWSTR,C.POINTER(P),C.POINTER(D),C.POINTER(P),C.POINTER(D)])
create_file=api(K,'CreateFileW',[W.LPCWSTR,D,D,C.POINTER(SA),D,D,P],P)
volume_path=api(K,'GetVolumePathNameW',[W.LPCWSTR,W.LPWSTR,D])
volume_info=api(K,'GetVolumeInformationW',[W.LPCWSTR,W.LPWSTR,D,P,P,P,W.LPWSTR,D])
short_path=api(K,'GetShortPathNameW',[W.LPCWSTR,W.LPWSTR,D],D)

def active_processes(job):
 accounting=JA()
 check(query_job(job,1,C.byref(accounting),C.sizeof(accounting),None),'job_accounting')
 return accounting.active

def drain_job(job,exit_code):
 if active_processes(job): check(terminate_job(job,exit_code),'terminate_job')
 deadline=time.monotonic()+5
 while active_processes(job):
  if time.monotonic()>=deadline: raise RuntimeError('sandbox_process_tree_not_quiescent')
  time.sleep(0.01)
def startup_path(directory):
 value=str(directory)
 if value.startswith('\\\\?\\'): value=value[4:]
 if len(value)>=260:
  buffer=C.create_unicode_buffer(32768)
  check(short_path(str(directory),buffer,len(buffer)),'short_work_path')
  value=buffer.value
  if value.startswith('\\\\?\\'): value=value[4:]
  if len(value)>=260: raise RuntimeError('sandbox_startup_path_too_long')
 return value
def require_ntfs(root):
 volume=C.create_unicode_buffer(32768); fs=C.create_unicode_buffer(32)
 check(volume_path(str(root),volume,len(volume)),'volume_path')
 check(volume_info(volume.value,None,0,None,None,None,fs,len(fs)),'volume_info')
 if fs.value!='NTFS': raise RuntimeError('sandbox_ntfs_required')
def sid_text(sid):
 text=W.LPWSTR(); check(sid_string(sid,C.byref(text)),'sid_string')
 try: return text.value
 finally: localfree(text)
def owner_sid():
 token=P(); check(get_token(get_current(),8,C.byref(token)),'owner_token')
 try:
  size=D(); token_info(token,1,None,0,C.byref(size)); buffer=C.create_string_buffer(size.value)
  check(token_info(token,1,buffer,size,C.byref(size)),'owner_info')
  return sid_text(C.cast(buffer,C.POINTER(P))[0])
 finally: close(token)
def set_acl(target,owner,sid=None,rights=None,low=False,inherit_sid=True):
 target=pathlib.Path(target)
 # Only fresh Main-owned attempt trees; reject junctions/symlinks before changing ACLs.
 if target.is_symlink() or target.lstat().st_file_attributes & 0x400: raise RuntimeError('sandbox_reparse_point')
 inheritance='OICI' if target.is_dir() else ''
 sddl='D:P(A;'+inheritance+';FA;;;SY)(A;'+inheritance+';FA;;;'+owner+')'
 if sid: sddl+='(A;'+(inheritance if inherit_sid else '')+';'+rights+';;;'+sid+')'
 sd=P(); check(convert_sd(sddl,1,C.byref(sd),None),'private_dacl')
 try:
  present=W.BOOL(); default=W.BOOL(); acl=P()
  check(get_dacl(sd,C.byref(present),C.byref(acl),C.byref(default)),'get_dacl')
  code=set_security(str(target),1,0x80000004,None,None,acl,None)
  if code: raise OSError(code,'set_private_dacl')
 finally: localfree(sd)
 if low:
  sd=P(); check(convert_sd('S:(ML;'+inheritance+';NW;;;LW)',1,C.byref(sd),None),'low_label')
  try:
   present=W.BOOL(); default=W.BOOL(); acl=P()
   check(get_sacl(sd,C.byref(present),C.byref(acl),C.byref(default)),'get_label')
   code=set_security(str(target),1,0x10,None,None,None,acl)
   if code: raise OSError(code,'set_low_label')
  finally: localfree(sd)
def tree_acl(root,owner,sid=None,rights=None,low=False):
 set_acl(root,owner,sid,rights,low)
 for directory,dirs,files in os.walk(root,followlinks=False):
  for name in dirs+files: set_acl(pathlib.Path(directory)/name,owner,sid,rights,low)
`
