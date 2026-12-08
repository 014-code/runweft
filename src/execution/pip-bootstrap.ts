// Adapted from the source offline wheel bootstrap: the fixed installer alone
// relaxes CPython 0700 to inherit its private LPAC DACL. User scripts do not.
export const PIP_BOOTSTRAP = String.raw`
import os,pathlib,sys,runpy,tempfile
work=pathlib.Path.cwd()
original=os.mkdir
def mkdir(name,mode=0o777,*,dir_fd=None):
 if mode==0o700:
  actual=pathlib.Path(os.path.abspath(name))
  if dir_fd is not None or not actual.is_relative_to(work):raise RuntimeError('installer_directory_invalid')
  mode=0o777
 return original(name,mode,dir_fd=dir_fd)
os.mkdir=mkdir
tempfile.tempdir=str(work)
sys.path.insert(0,sys.argv.pop(1))
sys.argv[0]='pip'
runpy.run_module('pip',run_name='__main__')
`
