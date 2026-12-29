package agentcli

import (
	"errors"
	"os"
	"os/exec"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

type processJob struct {
	mu       sync.Mutex
	handle   windows.Handle
	assigned bool
}

func newProcessJob() (*processJob, error) {
	handle, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, err
	}

	limits := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	_, err = windows.SetInformationJobObject(handle, windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits)))
	if err != nil {
		windows.CloseHandle(handle)
		return nil, err
	}

	return &processJob{handle: handle}, nil
}

func startCommand(cmd *exec.Cmd) (func(), error) {
	job, err := newProcessJob()
	if err != nil {
		return nil, err
	}

	// Start suspended: npm launchers and provider commands may spawn children
	// immediately. Running even briefly before job assignment would leak them.
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: windows.CREATE_NO_WINDOW | windows.CREATE_SUSPENDED,
	}
	cmd.Cancel = func() error { return job.cancel(cmd.Process) }
	if err := cmd.Start(); err != nil {
		job.close()
		return nil, err
	}

	if err := job.attachAndResume(uint32(cmd.Process.Pid)); err != nil {
		// If containment failed, never resume the child. Closing a partially
		// attached job terminates every associated process.
		_ = cmd.Process.Kill()
		job.close()
		_ = cmd.Wait()
		return nil, err
	}

	return job.close, nil
}

func (j *processJob) attachAndResume(pid uint32) error {
	j.mu.Lock()
	defer j.mu.Unlock()

	process, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, pid)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(process)

	if err := windows.AssignProcessToJobObject(j.handle, process); err != nil {
		return err
	}
	j.assigned = true

	// Go's StartProcess closes the initial thread handle. Locate the sole
	// thread of the still-suspended process and verify its ownership before
	// resuming. Reject unexpected thread state rather than running uncontained.
	thread, err := suspendedThread(pid)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(thread)

	count, err := windows.ResumeThread(thread)
	if err != nil {
		return err
	}
	if count != 1 {
		return errors.New("provider startup thread was not suspended exactly once")
	}

	return nil
}

var getProcessIDOfThread = windows.NewLazySystemDLL("kernel32.dll").NewProc("GetProcessIdOfThread")

func suspendedThread(pid uint32) (windows.Handle, error) {
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPTHREAD, 0)
	if err != nil {
		return 0, err
	}
	defer windows.CloseHandle(snapshot)

	entry := windows.ThreadEntry32{Size: uint32(unsafe.Sizeof(windows.ThreadEntry32{}))}
	var threadID uint32
	for err = windows.Thread32First(snapshot, &entry); err == nil; err = windows.Thread32Next(snapshot, &entry) {
		if entry.OwnerProcessID != pid {
			continue
		}
		if threadID != 0 {
			return 0, errors.New("unexpected multiple provider startup threads")
		}
		threadID = entry.ThreadID
	}
	if !errors.Is(err, windows.ERROR_NO_MORE_FILES) {
		return 0, err
	}
	if threadID == 0 {
		return 0, errors.New("provider startup thread unavailable")
	}

	thread, err := windows.OpenThread(windows.THREAD_SUSPEND_RESUME|windows.THREAD_QUERY_LIMITED_INFORMATION, false, threadID)
	if err != nil {
		return 0, err
	}

	owner, _, _ := getProcessIDOfThread.Call(uintptr(thread))
	if owner != uintptr(pid) {
		windows.CloseHandle(thread)
		return 0, errors.New("provider startup thread ownership changed")
	}

	return thread, nil
}

func (j *processJob) cancel(process *os.Process) error {
	j.mu.Lock()
	defer j.mu.Unlock()

	if j.handle == 0 {
		return os.ErrProcessDone
	}
	if !j.assigned {
		// Cancellation before attachment must terminate the suspended root.
		return process.Kill()
	}

	return windows.TerminateJobObject(j.handle, 1)
}

func (j *processJob) close() {
	j.mu.Lock()
	defer j.mu.Unlock()

	if j.handle != 0 {
		_ = windows.CloseHandle(j.handle)
		j.handle = 0
	}
}
