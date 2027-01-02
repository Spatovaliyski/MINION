import { MARKER_VARIABLE } from './processTree.ts';

/**
 * Runs inside Windows PowerShell 5.1, which is part of every Windows 10 and 11. It gives us what Node
 * can't: creation times and parents of all processes in a few milliseconds, a kill that can't hit a
 * process that reused the pid, the keep-awake flag and the number of cores. C# 5 and ASCII only: that is what the
 * built-in compiler takes.
 *
 * It reads the environment of other processes for one variable only, MARKER_VARIABLE, and never returns
 * anything else from it.
 *
 * Protocol, one line each way: "<id> <verb> [argument]" -> "<id> ok|error <text>".
 */
export const WINDOWS_HELPER_SOURCE = `
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class OrcHelper {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Entry {
    public uint size, usage, pid; public IntPtr heap; public uint module, threads, parent; public int priority; public uint flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string file;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct Memory {
    public uint size, faults;
    public UIntPtr peakWorkingSet, workingSet, peakPaged, paged, peakNonPaged, nonPaged, pagefile, peakPagefile;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct Basic { public IntPtr exitStatus, peb, affinity, priority, pid, parent; }
  [StructLayout(LayoutKind.Sequential)]
  struct Power { public byte mains, battery, percent, saver; public uint left, full; }

  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32FirstW")] static extern bool First(IntPtr snapshot, ref Entry entry);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32NextW")] static extern bool Next(IntPtr snapshot, ref Entry entry);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
  [DllImport("kernel32.dll", EntryPoint = "K32GetProcessMemoryInfo")] static extern bool GetMemory(IntPtr process, ref Memory memory, uint size);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr process, IntPtr address, byte[] buffer, IntPtr size, out IntPtr read);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int kind, ref Basic info, int size, IntPtr length);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
  [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint state);
  [DllImport("kernel32.dll")] static extern bool GetSystemPowerStatus(ref Power power);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetLogicalProcessorInformationEx(int kind, IntPtr buffer, ref uint length);

  const uint LIMITED = 0x1000, READ = 0x0410, TERMINATE = 0x0001, SYNCHRONIZE = 0x00100000;

  static byte[] Read(IntPtr process, long address, long size) {
    byte[] buffer = new byte[size];
    IntPtr read;
    if (address == 0 || !ReadProcessMemory(process, new IntPtr(address), buffer, new IntPtr(size), out read) || read.ToInt64() != size) return null;
    return buffer;
  }

  // The offsets are those of 64-bit Windows, on Intel and ARM alike.
  static string Marker(uint pid) {
    IntPtr process = OpenProcess(READ, false, pid);
    if (process == IntPtr.Zero) return "";
    try {
      Basic basic = new Basic();
      if (IntPtr.Size != 8 || NtQueryInformationProcess(process, 0, ref basic, Marshal.SizeOf(basic), IntPtr.Zero) != 0) return "";
      byte[] pointer = Read(process, basic.peb.ToInt64() + 0x20, 8);
      if (pointer == null) return "";
      long parameters = BitConverter.ToInt64(pointer, 0);
      byte[] address = Read(process, parameters + 0x80, 8);
      byte[] length = Read(process, parameters + 0x3F0, 8);
      if (address == null || length == null) return "";
      long size = BitConverter.ToInt64(length, 0);
      if (size <= 0 || size > 1 << 20) return "";
      byte[] block = Read(process, BitConverter.ToInt64(address, 0), size);
      if (block == null) return "";
      foreach (string entry in Encoding.Unicode.GetString(block).Split('\\0')) {
        if (!entry.StartsWith("${MARKER_VARIABLE}=", StringComparison.OrdinalIgnoreCase)) continue;
        string value = entry.Substring(${MARKER_VARIABLE.length + 1});
        foreach (char c in value) if (!(c == '-' || (c < 128 && char.IsLetterOrDigit(c)))) return "";
        return value;
      }
      return "";
    } finally { CloseHandle(process); }
  }

  static string Snapshot() {
    IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
    if (snapshot == new IntPtr(-1)) throw new Exception("no process snapshot, error " + Marshal.GetLastWin32Error());
    StringBuilder text = new StringBuilder();
    try {
      Entry entry = new Entry();
      entry.size = (uint)Marshal.SizeOf(entry);
      for (bool more = First(snapshot, ref entry); more; more = Next(snapshot, ref entry)) {
        IntPtr process = OpenProcess(LIMITED, false, entry.pid);
        if (process == IntPtr.Zero) { // Another user's: listed, but with no creation time it matches nothing.
          text.Append(entry.pid).Append(',').Append(entry.parent).Append(",0,0,;");
          continue;
        }
        long created, exited, kernel, user;
        Memory memory = new Memory();
        memory.size = (uint)Marshal.SizeOf(memory);
        bool known = GetProcessTimes(process, out created, out exited, out kernel, out user);
        GetMemory(process, ref memory, memory.size);
        CloseHandle(process);
        if (!known || exited != 0) continue; // Exited, but somebody still holds a handle.
        text.Append(entry.pid).Append(',').Append(entry.parent).Append(',').Append(created).Append(',')
          .Append(memory.workingSet.ToUInt64()).Append(',').Append(Marker(entry.pid)).Append(';');
      }
    } finally { CloseHandle(snapshot); }
    return text.ToString();
  }

  static string Kill(string list) {
    List<IntPtr> waiting = new List<IntPtr>();
    foreach (string item in list.Split(',')) {
      string[] parts = item.Split(':');
      IntPtr process = OpenProcess(LIMITED | TERMINATE | SYNCHRONIZE, false, uint.Parse(parts[0]));
      if (process == IntPtr.Zero) continue;
      long created, exited, kernel, user;
      // The open handle keeps the pid from being reused between this check and the kill.
      if (GetProcessTimes(process, out created, out exited, out kernel, out user) && created == long.Parse(parts[1])) {
        TerminateProcess(process, 1);
        waiting.Add(process);
      } else CloseHandle(process);
    }
    foreach (IntPtr process in waiting) { WaitForSingleObject(process, 2000); CloseHandle(process); }
    return "";
  }

  // ES_CONTINUOUS, with ES_SYSTEM_REQUIRED while awake. It belongs to this thread and ends with it.
  // Only a clear 0 means the battery: a PC without one says 1, and some say that they don't know.
  static string Awake(string when) {
    Power power = new Power();
    bool on = when == "on" || (when == "mains" && !(GetSystemPowerStatus(ref power) && power.mains == 0));
    if (SetThreadExecutionState(on ? 0x80000001 : 0x80000000) == 0) throw new Exception("keep-awake was refused");
    return "";
  }

  // One entry for each core, whatever number of threads it has. Each begins with its kind and its size, 4 bytes each.
  static string Cores() {
    uint length = 0;
    GetLogicalProcessorInformationEx(0, IntPtr.Zero, ref length);
    IntPtr buffer = Marshal.AllocHGlobal((int)length);
    try {
      if (!GetLogicalProcessorInformationEx(0, buffer, ref length)) throw new Exception("no list of cores, error " + Marshal.GetLastWin32Error());
      int count = 0;
      for (int at = 0; at < length; at += Marshal.ReadInt32(buffer, at + 4)) count++;
      return count.ToString();
    } finally { Marshal.FreeHGlobal(buffer); }
  }

  public static void Run() {
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      string[] parts = line.Split(' ');
      string answer;
      try {
        if (parts[1] == "snapshot") answer = "ok " + Snapshot();
        else if (parts[1] == "kill") answer = "ok " + Kill(parts[2]);
        else if (parts[1] == "awake") answer = "ok " + Awake(parts[2]);
        else if (parts[1] == "cores") answer = "ok " + Cores();
        else answer = "error unknown request";
      } catch (Exception e) { answer = "error " + e.Message.Replace('\\r', ' ').Replace('\\n', ' '); }
      Console.Out.Write(parts[0] + " " + answer + "\\n");
      Console.Out.Flush();
    }
  }
}
`;
