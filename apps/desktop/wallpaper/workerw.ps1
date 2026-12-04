$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Threading;

public static class DesktopWallpaper {
    private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);
    [StructLayout(LayoutKind.Sequential)] private struct POINT { public int X; public int Y; }
    [DllImport("user32.dll", SetLastError=true)] private static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll", SetLastError=true)] private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
    [DllImport("user32.dll", SetLastError=true)] private static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll", SetLastError=true)] private static extern IntPtr SetParent(IntPtr child, IntPtr parent);
    [DllImport("user32.dll")] private static extern IntPtr GetParent(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll", EntryPoint="GetWindowLongPtr", SetLastError=true)] private static extern IntPtr GetWindowLongPtr64(IntPtr hwnd, int index);
    [DllImport("user32.dll", EntryPoint="SetWindowLongPtr", SetLastError=true)] private static extern IntPtr SetWindowLongPtr64(IntPtr hwnd, int index, IntPtr value);
    [DllImport("user32.dll", EntryPoint="GetWindowLong", SetLastError=true)] private static extern IntPtr GetWindowLong32(IntPtr hwnd, int index);
    [DllImport("user32.dll", EntryPoint="SetWindowLong", SetLastError=true)] private static extern IntPtr SetWindowLong32(IntPtr hwnd, int index, IntPtr value);
    [DllImport("user32.dll", SetLastError=true)] private static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll", SetLastError=true)] private static extern bool ScreenToClient(IntPtr hwnd, ref POINT point);
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
    [DllImport("user32.dll", SetLastError=true)] private static extern bool SetProcessDpiAwarenessContext(IntPtr context);

    public static void Attach(long handle) {
        // Use physical virtual-screen coordinates even with mixed display scaling.
        try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); }
        catch (EntryPointNotFoundException) { SetProcessDPIAware(); }
        IntPtr window = new IntPtr(handle);
        if (!IsWindow(window)) throw new InvalidOperationException("The wallpaper window no longer exists.");
        IntPtr progman = FindWindow("Progman", null);
        if (progman == IntPtr.Zero) throw new InvalidOperationException("Windows Explorer's desktop is unavailable.");
        IntPtr ignored;
        SendMessageTimeout(progman, 0x052c, IntPtr.Zero, IntPtr.Zero, 2, 1000, out ignored);
        IntPtr worker = IntPtr.Zero;
        for (int attempt = 0; attempt < 30 && worker == IntPtr.Zero; attempt++) {
            EnumWindows(delegate(IntPtr top, IntPtr unused) {
                if (FindWindowEx(top, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero) {
                    worker = FindWindowEx(IntPtr.Zero, top, "WorkerW", null);
                    return false;
                }
                return true;
            }, IntPtr.Zero);
            if (worker == IntPtr.Zero) Thread.Sleep(100);
        }
        if (worker == IntPtr.Zero) throw new InvalidOperationException("A compatible WorkerW desktop layer was not found. This Windows shell may not support video wallpaper.");

        // Convert Electron's top-level window to a child before reparenting it.
        IntPtr style = IntPtr.Size == 8 ? GetWindowLongPtr64(window, -16) : GetWindowLong32(window, -16);
        long childStyle = (style.ToInt64() & ~0x80000000L) | 0x40000000L;
        if (IntPtr.Size == 8) SetWindowLongPtr64(window, -16, new IntPtr(childStyle));
        else SetWindowLong32(window, -16, new IntPtr(unchecked((int)childStyle)));
        long appliedStyle = (IntPtr.Size == 8 ? GetWindowLongPtr64(window, -16) : GetWindowLong32(window, -16)).ToInt64();
        if ((appliedStyle & 0xc0000000L) != 0x40000000L)
            throw new InvalidOperationException("Could not prepare the wallpaper window for the desktop.");
        SetParent(window, worker);
        if (GetParent(window) != worker) throw new Win32Exception(Marshal.GetLastWin32Error(), "Could not attach the wallpaper to WorkerW.");
        POINT origin = new POINT { X = GetSystemMetrics(76), Y = GetSystemMetrics(77) };
        int width = GetSystemMetrics(78), height = GetSystemMetrics(79);
        if (width <= 0 || height <= 0 || !ScreenToClient(worker, ref origin))
            throw new InvalidOperationException("Could not determine the desktop dimensions.");
        // HWND_BOTTOM, SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_FRAMECHANGED.
        if (!SetWindowPos(window, new IntPtr(1), origin.X, origin.Y, width, height, 0x0050 | 0x0020))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Could not position the wallpaper.");
    }
}
'@
