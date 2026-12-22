//! A process that can be stopped together with its children. Git starts some (on Windows
//! `cmd\git.exe` is only a wrapper of the real one), and they would keep running and hold the pipes
//! open.

use std::io;
use std::process::{Child, Command};

#[cfg(unix)]
pub struct Group;

#[cfg(unix)]
impl Group {
    pub fn spawn(command: &mut Command) -> io::Result<(Child, Self)> {
        std::os::unix::process::CommandExt::process_group(command, 0);
        Ok((command.spawn()?, Self))
    }

    /// SIGTERM, so that Git can remove its lock files. `child` must not be reaped yet.
    pub fn terminate(&self, child: &Child) {
        // SAFETY: `kill` has no memory effects; the process ID still belongs to the child.
        unsafe {
            libc::kill(-(child.id() as libc::pid_t), libc::SIGTERM);
        }
    }
}

#[cfg(windows)]
pub use job::Group;

#[cfg(windows)]
mod job {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::os::windows::process::CommandExt;

    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, TerminateJobObject,
    };
    use windows_sys::Win32::System::Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED};

    use super::*;

    #[link(name = "ntdll")]
    extern "system" {
        /// Not in the SDK. The documented way needs the first thread, which `Child` does not give.
        fn NtResumeProcess(process: HANDLE) -> i32;
    }

    /// A job object. It does not end its processes when it is closed: a daemon that Git started
    /// (`core.fsmonitor`) stays, as on other systems.
    pub struct Group(OwnedHandle);

    impl Group {
        pub fn spawn(command: &mut Command) -> io::Result<(Child, Self)> {
            // SAFETY: both arguments may be null; the handle is checked and owned from here on.
            let job = unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if job.is_null() {
                    return Err(io::Error::last_os_error());
                }
                OwnedHandle::from_raw_handle(job)
            };
            // It runs only when it is in the job, so that no child of it can be missing there.
            let mut child = command
                .creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED)
                .spawn()?;
            let process = child.as_raw_handle();
            // SAFETY: both handles are open.
            let started = unsafe {
                if AssignProcessToJobObject(job.as_raw_handle(), process) == 0 {
                    Err(io::Error::last_os_error())
                } else if NtResumeProcess(process) < 0 {
                    Err(io::Error::other("The process could not be resumed."))
                } else {
                    Ok(())
                }
            };
            if let Err(error) = started {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
            Ok((child, Self(job)))
        }

        pub fn terminate(&self, _child: &Child) {
            // SAFETY: the handle is open.
            unsafe {
                TerminateJobObject(self.0.as_raw_handle(), 1);
            }
        }
    }
}
