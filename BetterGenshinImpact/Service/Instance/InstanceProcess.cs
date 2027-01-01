using System;
using System.IO;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using Vanara.PInvoke;
using static Vanara.PInvoke.Kernel32;

namespace BetterGenshinImpact.Service.Instance;

/// <summary>Keep a handle to the same Windows process throughout an identity check or shutdown.</summary>
internal sealed class InstanceProcess : IDisposable
{
    /// <summary>The process we checked, even if Windows later reuses its PID.</summary>
    private readonly SafeHPROCESS _handle;

    /// <summary>Take ownership of an open process handle.</summary>
    private InstanceProcess(SafeHPROCESS handle)
    {
        _handle = handle;
    }

    /// <summary>Return null if the PID is gone. Report an access failure to the caller.</summary>
    internal static InstanceProcess? Open(int pid, bool forShutdown = false)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(pid);
        var access = (uint)ProcessAccess.PROCESS_QUERY_LIMITED_INFORMATION | (uint)ACCESS_MASK.SYNCHRONIZE;
        if (forShutdown)
        {
            access |= (uint)ProcessAccess.PROCESS_TERMINATE;
        }

        var handle = OpenProcess(access, false, (uint)pid);
        if (!handle.IsInvalid)
        {
            return new InstanceProcess(handle);
        }

        var error = Marshal.GetLastPInvokeError();
        handle.Dispose();
        return error == (int)Win32Error.ERROR_INVALID_PARAMETER ? null : throw new Win32Exception(error);
    }

    /// <summary>Test whether this process has exited, optionally allowing time for a graceful shutdown.</summary>
    internal bool Wait(uint milliseconds = 0)
    {
        return WaitForSingleObject(_handle, milliseconds) switch
        {
            WAIT_STATUS.WAIT_OBJECT_0 => true,
            WAIT_STATUS.WAIT_TIMEOUT => false,
            _ => throw new Win32Exception()
        };
    }

    /// <summary>Used as a last resort only for a worker that the primary owns.</summary>
    internal void Terminate()
    {
        if (!TerminateProcess(_handle, 1))
        {
            var error = Marshal.GetLastPInvokeError();
            if (!Wait())
            {
                throw new Win32Exception(error);
            }
        }
    }

    /// <summary>The Windows creation time, comparable with Process.StartTime in any time zone.</summary>
    internal DateTimeOffset Created
    {
        get
        {
            if (!GetProcessTimes(_handle, out var created, out _, out _, out _))
            {
                throw new Win32Exception();
            }

            var time = ((long)created.dwHighDateTime << 32) | (uint)created.dwLowDateTime;
            return DateTime.FromFileTimeUtc(time);
        }
    }

    /// <summary>The full path of the image as reported by Windows.</summary>
    internal string Image
    {
        get
        {
            const int maxPath = 32768;
            var name = new StringBuilder(maxPath);
            uint size = maxPath;
            if (!QueryFullProcessImageName(_handle, PROCESS_NAME.PROCESS_NAME_WIN32, name, ref size))
            {
                throw new Win32Exception();
            }

            return name.ToString();
        }
    }

    /// <summary>Only share a profile with the same account at the same elevation.</summary>
    internal bool IsSameUserAndElevation()
    {
        // Compare process tokens. An impersonating thread may have a different identity.
        var own = SafeHPROCESS.Current;
        using var us = AdvApi32.SafeHTOKEN.FromProcess(own, AdvApi32.TokenAccess.TOKEN_QUERY);
        using var peer = AdvApi32.SafeHTOKEN.FromProcess(_handle, AdvApi32.TokenAccess.TOKEN_QUERY);
        using var localIdentity = new WindowsIdentity(us.DangerousGetHandle());
        using var peerIdentity = new WindowsIdentity(peer.DangerousGetHandle());
        return localIdentity.User is { } sid && sid == peerIdentity.User && us.IsElevated == peer.IsElevated;
    }

    /// <summary>Return a peer's installation directory after verifying its path and Windows token.</summary>
    internal string VerifyBetterGiPeer()
    {
        if (Environment.ProcessPath is not { } local || !IsSameUserAndElevation())
        {
            throw new InvalidOperationException("Expected another BetterGI instance at the same elevation.");
        }

        var remote = Image;
        var directory = Path.GetDirectoryName(remote);
        if (directory is null || !string.Equals(Path.GetFileName(remote), Path.GetFileName(local), StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException("Expected a BetterGI executable.");
        }

        if (!string.Equals(remote, local, StringComparison.OrdinalIgnoreCase))
        {
            PortableRelease.CheckPair(Path.GetDirectoryName(local)!, directory);
        }

        return directory;
    }

    /// <summary>Verify the Windows session while the process is still alive.</summary>
    internal bool InSession(int sessionId)
    {
        var pid = GetProcessId(_handle);
        return pid > 0 && ProcessIdToSessionId(pid, out var session) && session == sessionId && !Wait();
    }

    /// <summary>Release the pinned handle.</summary>
    public void Dispose() => _handle.Dispose();
}
