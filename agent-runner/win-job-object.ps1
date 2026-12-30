# ── Windows native Job Object boundary host (story us-wxr-child-isolation-enforced) ──
#
# One host process owns ONE Win32 Job Object handle for one agent-runner child.
# It talks to agent-runner/win-job-object.js with line-delimited JSON on
# stdin/stdout:
#
#   <- {"event":"ready","native":true,"protocol":"win-job-object/1"}
#   -> {"id":1,"op":"arm","pid":1234,"memoryMb":128,"cpuPercent":100}
#   <- {"id":1,"ok":true,"native":true,"job_id":1,"pid":1234,"in_job":true,
#       "kill_on_job_close":true,"limit_flags":["KILL_ON_JOB_CLOSE","JOB_MEMORY",
#       "PROCESS_MEMORY"],"memory_mb":128,"cpu_percent":100,
#       "memory_limit_bytes":134217728,
#       "cpu_rate_control":{"enabled":true,"hard_cap":true,"cpu_rate":10000}}
#   -> {"id":2,"op":"query"} / {"id":2,"op":"terminate"} / {"id":2,"op":"close"}
#   <- {"event":"memory_limit","job_id":1,"message":10,"kind":"JOB_MEMORY_LIMIT","pid":...}
#   <- {"event":"new_process"|"process_exit"|"active_process_zero", ...}
#
# Native semantics:
#   - CreateJobObjectW + SetInformationJobObject(JobObjectExtendedLimitInformation)
#     with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_JOB_MEMORY |
#     JOB_OBJECT_LIMIT_PROCESS_MEMORY → closing the handle (normal stop, close op,
#     or this host dying / stdin EOF) makes the kernel terminate the whole job
#     process tree, including grandchildren.
#   - SetInformationJobObject(JobObjectCpuRateControlInformation) with ENABLE +
#     HARD_CAP → kernel throttles the whole job to cpuPercent of one core.
#   - A completion port receives JOBOBJECT_MSG_* notifications; JOB/PROCESS
#     MEMORY_LIMIT and process exit events are pushed to Node as JSON lines.
#
# PowerShell is only the FFI host (Add-Type C# P/Invoke into kernel32.dll); the
# enforcement itself is the Windows kernel Job Object, not a sampling watchdog.

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8

$source = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public sealed class JobHostException : Exception
{
    public JobHostException(string message) : base(message) { }
}

public static class WinJobHost
{
    private const int JobObjectBasicAccountingInformation = 1;
    private const int JobObjectBasicProcessIdList = 3;
    private const int JobObjectAssociateCompletionPortInformation = 7;
    private const int JobObjectExtendedLimitInformation = 9;
    private const int JobObjectCpuRateControlInformation = 15;

    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    private const uint JOB_OBJECT_LIMIT_JOB_MEMORY = 0x00000200;
    private const uint JOB_OBJECT_LIMIT_PROCESS_MEMORY = 0x00000100;
    private const uint JOB_OBJECT_CPU_RATE_CONTROL_ENABLE = 0x00000001;
    private const uint JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP = 0x00000004;

    private const uint PROCESS_TERMINATE = 0x0001;
    private const uint PROCESS_SET_QUOTA = 0x0100;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

    private const int JOB_OBJECT_MSG_ACTIVE_PROCESS_LIMIT = 3;
    private const int JOB_OBJECT_MSG_ACTIVE_PROCESS_ZERO = 4;
    private const int JOB_OBJECT_MSG_NEW_PROCESS = 6;
    private const int JOB_OBJECT_MSG_EXIT_PROCESS = 7;
    private const int JOB_OBJECT_MSG_ABNORMAL_EXIT_PROCESS = 8;
    private const int JOB_OBJECT_MSG_PROCESS_MEMORY_LIMIT = 9;
    private const int JOB_OBJECT_MSG_JOB_MEMORY_LIMIT = 10;

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_CPU_RATE_CONTROL_INFORMATION
    {
        public uint ControlFlags;
        public uint CpuRate;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_ASSOCIATE_COMPLETION_PORT
    {
        public IntPtr CompletionKey;
        public IntPtr CompletionPort;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_ACCOUNTING_INFORMATION
    {
        public long TotalUserTime;
        public long TotalKernelTime;
        public long ThisPeriodTotalUserTime;
        public long ThisPeriodTotalKernelTime;
        public uint TotalPageFaultCount;
        public uint TotalProcesses;
        public uint ActiveProcesses;
        public uint TotalTerminatedProcesses;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, IntPtr lpInfo, uint cbInfo);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryInformationJobObject(IntPtr hJob, int infoClass, IntPtr lpInfo, uint cbInfo, out uint lpReturnLength);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool IsProcessInJob(IntPtr hProcess, IntPtr hJob, out bool result);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateJobObject(IntPtr hJob, uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint desiredAccess, bool inheritHandle, uint processId);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateIoCompletionPort(IntPtr hFile, IntPtr hExistingCompletionPort, UIntPtr completionKey, uint numberOfConcurrentThreads);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetQueuedCompletionStatus(IntPtr hCompletionPort, out uint bytes, out UIntPtr completionKey, out IntPtr overlapped, uint milliseconds);

    private static readonly object OutLock = new object();
    private static IntPtr _job = IntPtr.Zero;
    private static IntPtr _proc = IntPtr.Zero;
    private static IntPtr _port = IntPtr.Zero;
    private static int _jobId = 0;
    private static uint _pid = 0;
    private static uint _memoryMb = 0;
    private static uint _cpuRate = 0;
    private static volatile bool _watching = false;

    public static void WriteLine(string line)
    {
        lock (OutLock)
        {
            Console.Out.WriteLine(line);
            Console.Out.Flush();
        }
    }

    private static string Escape(string s)
    {
        if (s == null) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < s.Length; i++)
        {
            char c = s[i];
            if (c == '\\') sb.Append("\\\\");
            else if (c == '"') sb.Append("\\\"");
            else if (c == '\n') sb.Append("\\n");
            else if (c == '\r') sb.Append("\\r");
            else if (c == '\t') sb.Append("\\t");
            else if (c < ' ') sb.Append(' ');
            else sb.Append(c);
        }
        return sb.ToString();
    }

    private static string Error(int id, string reason)
    {
        return "{\"id\":" + id + ",\"ok\":false,\"reason\":\"" + Escape(reason) + "\"}";
    }

    public static string Arm(int id, int pid, int memoryMb, int cpuPercent)
    {
        if (_job != IntPtr.Zero) return Error(id, "job_already_armed");
        if (pid <= 0) return Error(id, "invalid_pid");
        if (memoryMb <= 0) return Error(id, "invalid_memory_mb");
        if (cpuPercent <= 0) return Error(id, "invalid_cpu_percent");

        uint memMb = (uint)memoryMb;
        uint cpuPct = (uint)Math.Min(cpuPercent, 100);
        IntPtr proc = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, false, (uint)pid);
        if (proc == IntPtr.Zero) return Error(id, "open_process_failed:" + Marshal.GetLastWin32Error());

        IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
        if (job == IntPtr.Zero)
        {
            int err = Marshal.GetLastWin32Error();
            CloseHandle(proc);
            return Error(id, "create_job_failed:" + err);
        }

        IntPtr port = IntPtr.Zero;
        try
        {
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION ext = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            ext.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_PROCESS_MEMORY;
            ulong limitBytes = (ulong)memMb * 1048576UL;
            ext.ProcessMemoryLimit = new UIntPtr(limitBytes);
            ext.JobMemoryLimit = new UIntPtr(limitBytes);
            int extSize = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr extPtr = Marshal.AllocHGlobal(extSize);
            try
            {
                Marshal.StructureToPtr(ext, extPtr, false);
                if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, extPtr, (uint)extSize))
                    throw new JobHostException("set_job_limits_failed:" + Marshal.GetLastWin32Error());
            }
            finally { Marshal.FreeHGlobal(extPtr); }

            JOBOBJECT_CPU_RATE_CONTROL_INFORMATION cpu = new JOBOBJECT_CPU_RATE_CONTROL_INFORMATION();
            cpu.ControlFlags = JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP;
            uint rate = (uint)(cpuPct * 100);
            if (rate < 100) rate = 100;
            if (rate > 10000) rate = 10000;
            cpu.CpuRate = rate;
            int cpuSize = Marshal.SizeOf(typeof(JOBOBJECT_CPU_RATE_CONTROL_INFORMATION));
            IntPtr cpuPtr = Marshal.AllocHGlobal(cpuSize);
            try
            {
                Marshal.StructureToPtr(cpu, cpuPtr, false);
                if (!SetInformationJobObject(job, JobObjectCpuRateControlInformation, cpuPtr, (uint)cpuSize))
                    throw new JobHostException("set_cpu_rate_failed:" + Marshal.GetLastWin32Error());
            }
            finally { Marshal.FreeHGlobal(cpuPtr); }

            port = CreateIoCompletionPort(new IntPtr(-1), IntPtr.Zero, UIntPtr.Zero, 0);
            if (port == IntPtr.Zero) throw new JobHostException("create_completion_port_failed:" + Marshal.GetLastWin32Error());

            JOBOBJECT_ASSOCIATE_COMPLETION_PORT assoc = new JOBOBJECT_ASSOCIATE_COMPLETION_PORT();
            assoc.CompletionKey = new IntPtr(id);
            assoc.CompletionPort = port;
            int assocSize = Marshal.SizeOf(typeof(JOBOBJECT_ASSOCIATE_COMPLETION_PORT));
            IntPtr assocPtr = Marshal.AllocHGlobal(assocSize);
            try
            {
                Marshal.StructureToPtr(assoc, assocPtr, false);
                if (!SetInformationJobObject(job, JobObjectAssociateCompletionPortInformation, assocPtr, (uint)assocSize))
                    throw new JobHostException("associate_completion_port_failed:" + Marshal.GetLastWin32Error());
            }
            finally { Marshal.FreeHGlobal(assocPtr); }

            if (!AssignProcessToJobObject(job, proc))
                throw new JobHostException("assign_failed:" + Marshal.GetLastWin32Error());
            bool inJob = false;
            if (!IsProcessInJob(proc, job, out inJob) || !inJob)
                throw new JobHostException("not_in_job");

            _job = job;
            _proc = proc;
            _port = port;
            _jobId = id;
            _pid = (uint)pid;
            _memoryMb = memMb;
            _cpuRate = rate;
            _watching = true;
            Thread watcher = new Thread(WatchLoop);
            watcher.IsBackground = true;
            watcher.Start();

            return "{\"id\":" + id + ",\"ok\":true,\"native\":true,\"job_id\":" + id + ",\"pid\":" + pid
                + ",\"in_job\":true,\"kill_on_job_close\":true"
                + ",\"limit_flags\":[\"KILL_ON_JOB_CLOSE\",\"JOB_MEMORY\",\"PROCESS_MEMORY\"]"
                + ",\"memory_mb\":" + memMb + ",\"cpu_percent\":" + cpuPct
                + ",\"memory_limit_bytes\":" + limitBytes
                + ",\"cpu_rate_control\":{\"enabled\":true,\"hard_cap\":true,\"cpu_rate\":" + rate + "}}";
        }
        catch (Exception ex)
        {
            try { CloseHandle(job); } catch { }
            try { CloseHandle(proc); } catch { }
            if (port != IntPtr.Zero) { try { CloseHandle(port); } catch { } }
            return Error(id, ex.Message);
        }
    }

    public static string Query(int id)
    {
        if (_job == IntPtr.Zero) return "{\"id\":" + id + ",\"ok\":false,\"reason\":\"not_armed\"}";

        JOBOBJECT_BASIC_ACCOUNTING_INFORMATION acct = new JOBOBJECT_BASIC_ACCOUNTING_INFORMATION();
        int acctSize = Marshal.SizeOf(typeof(JOBOBJECT_BASIC_ACCOUNTING_INFORMATION));
        IntPtr acctPtr = Marshal.AllocHGlobal(acctSize);
        uint ret = 0;
        try
        {
            Marshal.StructureToPtr(acct, acctPtr, false);
            if (!QueryInformationJobObject(_job, JobObjectBasicAccountingInformation, acctPtr, (uint)acctSize, out ret))
                return Error(id, "query_accounting_failed:" + Marshal.GetLastWin32Error());
            acct = (JOBOBJECT_BASIC_ACCOUNTING_INFORMATION)Marshal.PtrToStructure(acctPtr, typeof(JOBOBJECT_BASIC_ACCOUNTING_INFORMATION));
        }
        finally { Marshal.FreeHGlobal(acctPtr); }

        JOBOBJECT_EXTENDED_LIMIT_INFORMATION ext = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        int extSize = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        IntPtr extPtr = Marshal.AllocHGlobal(extSize);
        try
        {
            Marshal.StructureToPtr(ext, extPtr, false);
            if (!QueryInformationJobObject(_job, JobObjectExtendedLimitInformation, extPtr, (uint)extSize, out ret))
                return Error(id, "query_extended_failed:" + Marshal.GetLastWin32Error());
            ext = (JOBOBJECT_EXTENDED_LIMIT_INFORMATION)Marshal.PtrToStructure(extPtr, typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        }
        finally { Marshal.FreeHGlobal(extPtr); }

        List<long> pids = new List<long>();
        int listSize = 8 + 8 * 128;
        IntPtr listPtr = Marshal.AllocHGlobal(listSize);
        try
        {
            for (int i = 0; i < listSize; i++) Marshal.WriteByte(listPtr, i, 0);
            if (QueryInformationJobObject(_job, JobObjectBasicProcessIdList, listPtr, (uint)listSize, out ret))
            {
                int count = Marshal.ReadInt32(listPtr, 4);
                if (count > 128) count = 128;
                for (int i = 0; i < count; i++)
                {
                    IntPtr p = Marshal.ReadIntPtr(listPtr, 8 + i * IntPtr.Size);
                    pids.Add(p.ToInt64());
                }
            }
        }
        finally { Marshal.FreeHGlobal(listPtr); }

        StringBuilder sb = new StringBuilder();
        sb.Append("{\"id\":").Append(id).Append(",\"ok\":true,\"job_id\":").Append(_jobId)
          .Append(",\"in_job\":true,\"pid\":").Append(_pid)
          .Append(",\"active_processes\":").Append(acct.ActiveProcesses)
          .Append(",\"total_processes\":").Append(acct.TotalProcesses)
          .Append(",\"total_terminated_processes\":").Append(acct.TotalTerminatedProcesses)
          .Append(",\"peak_job_memory_bytes\":").Append(ext.PeakJobMemoryUsed.ToUInt64())
          .Append(",\"peak_process_memory_bytes\":").Append(ext.PeakProcessMemoryUsed.ToUInt64())
          .Append(",\"memory_limit_bytes\":").Append(ext.JobMemoryLimit.ToUInt64())
          .Append(",\"kill_on_job_close\":true")
          .Append(",\"process_ids\":[");
        for (int i = 0; i < pids.Count; i++)
        {
            if (i > 0) sb.Append(",");
            sb.Append(pids[i]);
        }
        sb.Append("]}");
        return sb.ToString();
    }

    public static string Terminate(int id)
    {
        if (_job == IntPtr.Zero) return "{\"id\":" + id + ",\"ok\":false,\"reason\":\"not_armed\"}";
        bool ok = TerminateJobObject(_job, 1);
        int err = ok ? 0 : Marshal.GetLastWin32Error();
        return "{\"id\":" + id + ",\"ok\":" + (ok ? "true" : "false") + ",\"terminated\":true,\"job_id\":" + _jobId
            + (ok ? "" : ",\"reason\":\"terminate_failed:" + err + "\"") + "}";
    }

    public static string Close(int id)
    {
        if (_job == IntPtr.Zero) return "{\"id\":" + id + ",\"ok\":true,\"closed\":true,\"already_closed\":true}";
        _watching = false;
        IntPtr job = _job;
        _job = IntPtr.Zero;
        bool ok = CloseHandle(job);
        int err = ok ? 0 : Marshal.GetLastWin32Error();
        if (_proc != IntPtr.Zero) { CloseHandle(_proc); _proc = IntPtr.Zero; }
        return "{\"id\":" + id + ",\"ok\":" + (ok ? "true" : "false") + ",\"closed\":true,\"kill_on_job_close\":true,\"job_id\":" + _jobId
            + (ok ? "" : ",\"reason\":\"close_failed:" + err + "\"") + "}";
    }

    private static void WatchLoop()
    {
        while (_watching)
        {
            uint bytes;
            UIntPtr key;
            IntPtr overlapped;
            bool ok = GetQueuedCompletionStatus(_port, out bytes, out key, out overlapped, 500);
            if (!ok && overlapped == IntPtr.Zero) continue;
            int msg = (int)bytes;
            long jobId = (long)key.ToUInt64();
            long pid = overlapped.ToInt64();
            if (msg == JOB_OBJECT_MSG_PROCESS_MEMORY_LIMIT || msg == JOB_OBJECT_MSG_JOB_MEMORY_LIMIT)
            {
                string kind = msg == JOB_OBJECT_MSG_JOB_MEMORY_LIMIT ? "JOB_MEMORY_LIMIT" : "PROCESS_MEMORY_LIMIT";
                WriteLine("{\"event\":\"memory_limit\",\"job_id\":" + jobId + ",\"message\":" + msg + ",\"kind\":\"" + kind + "\",\"pid\":" + pid + "}");
            }
            else if (msg == JOB_OBJECT_MSG_NEW_PROCESS)
            {
                WriteLine("{\"event\":\"new_process\",\"job_id\":" + jobId + ",\"pid\":" + pid + "}");
            }
            else if (msg == JOB_OBJECT_MSG_EXIT_PROCESS || msg == JOB_OBJECT_MSG_ABNORMAL_EXIT_PROCESS)
            {
                bool abnormal = msg == JOB_OBJECT_MSG_ABNORMAL_EXIT_PROCESS;
                WriteLine("{\"event\":\"process_exit\",\"job_id\":" + jobId + ",\"pid\":" + pid + ",\"abnormal\":" + (abnormal ? "true" : "false") + "}");
            }
            else if (msg == JOB_OBJECT_MSG_ACTIVE_PROCESS_ZERO)
            {
                WriteLine("{\"event\":\"active_process_zero\",\"job_id\":" + jobId + "}");
            }
            else if (msg == JOB_OBJECT_MSG_ACTIVE_PROCESS_LIMIT)
            {
                WriteLine("{\"event\":\"active_process_limit\",\"job_id\":" + jobId + "}");
            }
        }
    }
}
'@

try {
  Add-Type -TypeDefinition $source -Language CSharp -ErrorAction Stop
} catch {
  $reason = ($_.Exception.Message -replace "`r?`n", ' ' -replace '"', "'")
  [Console]::Out.WriteLine('{"event":"fatal","reason":"add_type_failed:' + $reason + '"}')
  [Console]::Out.Flush()
  exit 1
}

[WinJobHost]::WriteLine('{"event":"ready","native":true,"protocol":"win-job-object/1"}')

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $line = $line.Trim()
  if (-not $line) { continue }
  try { $req = $line | ConvertFrom-Json } catch {
    [WinJobHost]::WriteLine('{"ok":false,"reason":"bad_json"}')
    continue
  }
  $id = 0
  if ($null -ne $req.id) { $id = [int]$req.id }
  $op = [string]$req.op
  switch ($op) {
    'arm' {
      $pidValue = 0
      $memValue = 0
      $cpuValue = 0
      if ($null -ne $req.pid) { $pidValue = [int]$req.pid }
      if ($null -ne $req.memoryMb) { $memValue = [int]$req.memoryMb }
      if ($null -ne $req.cpuPercent) { $cpuValue = [int]$req.cpuPercent }
      [WinJobHost]::WriteLine([WinJobHost]::Arm($id, $pidValue, $memValue, $cpuValue))
    }
    'query' { [WinJobHost]::WriteLine([WinJobHost]::Query($id)) }
    'terminate' { [WinJobHost]::WriteLine([WinJobHost]::Terminate($id)) }
    'close' {
      [WinJobHost]::WriteLine([WinJobHost]::Close($id))
      exit 0
    }
    'exit' { exit 0 }
    default { [WinJobHost]::WriteLine('{"id":' + $id + ',"ok":false,"reason":"unknown_op"}') }
  }
}
exit 0
