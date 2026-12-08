/* libuv stdio uses global \\?\pipe\uv\ names. LPAC requires LOCAL.
 * Patch only this private Node executable's four import slots. The process
 * retains its token/Job, other names and other modules are unchanged. */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

typedef HANDLE (WINAPI *named_a)(LPCSTR,DWORD,DWORD,DWORD,DWORD,DWORD,DWORD,LPSECURITY_ATTRIBUTES);
typedef HANDLE (WINAPI *named_w)(LPCWSTR,DWORD,DWORD,DWORD,DWORD,DWORD,DWORD,LPSECURITY_ATTRIBUTES);
typedef HANDLE (WINAPI *file_a)(LPCSTR,DWORD,DWORD,LPSECURITY_ATTRIBUTES,DWORD,DWORD,HANDLE);
typedef HANDLE (WINAPI *file_w)(LPCWSTR,DWORD,DWORD,LPSECURITY_ATTRIBUTES,DWORD,DWORD,HANDLE);
static named_a original_named_a;
static named_w original_named_w;
static file_a original_file_a;
static file_w original_file_w;

static LPCSTR local_a(LPCSTR value, char *buffer) {
  const char *prefix="\\\\?\\pipe\\uv\\", *replacement="\\\\.\\pipe\\LOCAL\\uv\\";
  unsigned i=0,j=0;
  if (!value) return value;
  while (prefix[i]) { if (value[i]!=prefix[i]) return value; i++; }
  while (replacement[j]) { buffer[j]=replacement[j]; j++; }
  while (value[i] && j<510) buffer[j++]=value[i++];
  if (value[i]) return value;
  buffer[j]=0; return buffer;
}
static LPCWSTR local_w(LPCWSTR value, WCHAR *buffer) {
  const WCHAR *prefix=L"\\\\?\\pipe\\uv\\", *replacement=L"\\\\.\\pipe\\LOCAL\\uv\\";
  unsigned i=0,j=0;
  if (!value) return value;
  while (prefix[i]) { if (value[i]!=prefix[i]) return value; i++; }
  while (replacement[j]) { buffer[j]=replacement[j]; j++; }
  while (value[i] && j<510) buffer[j++]=value[i++];
  if (value[i]) return value;
  buffer[j]=0; return buffer;
}
static HANDLE WINAPI named_a_local(LPCSTR n,DWORD a,DWORD m,DWORD c,DWORD o,DWORD i,DWORD t,LPSECURITY_ATTRIBUTES s) {
  char b[512];return original_named_a(local_a(n,b),a,m,c,o,i,t,s);
}
static HANDLE WINAPI named_w_local(LPCWSTR n,DWORD a,DWORD m,DWORD c,DWORD o,DWORD i,DWORD t,LPSECURITY_ATTRIBUTES s) {
  WCHAR b[512];return original_named_w(local_w(n,b),a,m,c,o,i,t,s);
}
static HANDLE WINAPI file_a_local(LPCSTR n,DWORD a,DWORD h,LPSECURITY_ATTRIBUTES s,DWORD c,DWORD f,HANDLE t) {
  char b[512];return original_file_a(local_a(n,b),a,h,s,c,f,t);
}
static HANDLE WINAPI file_w_local(LPCWSTR n,DWORD a,DWORD h,LPSECURITY_ATTRIBUTES s,DWORD c,DWORD f,HANDLE t) {
  WCHAR b[512];return original_file_w(local_w(n,b),a,h,s,c,f,t);
}
static int equal(const char *a,const char *b) {
  while (*a && *a==*b) { a++;b++; } return *a==*b;
}
static int patch(void) {
  BYTE *base=(BYTE*)GetModuleHandleW(NULL);DWORD old,unused;unsigned matched=0;
  IMAGE_DOS_HEADER *dos=(IMAGE_DOS_HEADER*)base;
  IMAGE_NT_HEADERS *nt=(IMAGE_NT_HEADERS*)(base+dos->e_lfanew);
  DWORD offset=nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_IMPORT].VirtualAddress;
  IMAGE_IMPORT_DESCRIPTOR *import=(IMAGE_IMPORT_DESCRIPTOR*)(base+offset);
  HMODULE kernel=GetModuleHandleW(L"kernel32.dll");
  original_named_a=(named_a)GetProcAddress(kernel,"CreateNamedPipeA");
  original_named_w=(named_w)GetProcAddress(kernel,"CreateNamedPipeW");
  original_file_a=(file_a)GetProcAddress(kernel,"CreateFileA");
  original_file_w=(file_w)GetProcAddress(kernel,"CreateFileW");
  if (!offset || !original_named_a || !original_file_a) return 0;
  for (;import->Name;import++) {
    IMAGE_THUNK_DATA *name,*slot;
    if (!import->OriginalFirstThunk) continue;
    name=(IMAGE_THUNK_DATA*)(base+import->OriginalFirstThunk);
    slot=(IMAGE_THUNK_DATA*)(base+import->FirstThunk);
    for (;name->u1.AddressOfData;name++,slot++) {
      IMAGE_IMPORT_BY_NAME *entry;void *replacement=NULL;
      if (IMAGE_SNAP_BY_ORDINAL(name->u1.Ordinal)) continue;
      entry=(IMAGE_IMPORT_BY_NAME*)(base+name->u1.AddressOfData);
      if (equal((char*)entry->Name,"CreateNamedPipeA")) { replacement=named_a_local;matched|=1; }
      if (equal((char*)entry->Name,"CreateFileA")) { replacement=file_a_local;matched|=2; }
      if (equal((char*)entry->Name,"CreateNamedPipeW")) replacement=named_w_local;
      if (equal((char*)entry->Name,"CreateFileW")) replacement=file_w_local;
      if (!replacement) continue;
      if (!VirtualProtect(&slot->u1.Function,sizeof(void*),PAGE_READWRITE,&old)) return 0;
      InterlockedExchangePointer((void* volatile*)&slot->u1.Function,replacement);
      if (!VirtualProtect(&slot->u1.Function,sizeof(void*),old,&unused)) return 0;
    }
  }
  return matched==3;
}
__declspec(dllexport) int node_api_module_get_api_version_v1(void) { return 8; }
__declspec(dllexport) void *napi_register_module_v1(void *env,void *exports) {
  static LONG initialized=0;
  if (InterlockedCompareExchange(&initialized,1,0)==0 && !patch()) {
    typedef int (__cdecl *throw_error)(void*,const char*,const char*);
    throw_error fail=(throw_error)GetProcAddress(GetModuleHandleW(NULL),"napi_throw_error");
    if (fail) fail(env,"LPAC_NODE_PIPE_ADAPTER","The pinned Node pipe imports could not be adapted");
    return NULL;
  }
  return exports;
}
BOOL WINAPI DllMain(HINSTANCE instance,DWORD reason,LPVOID reserved) { return TRUE; }
