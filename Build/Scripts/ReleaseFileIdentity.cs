using Microsoft.Win32.SafeHandles;
using System.IO;
using System.Runtime.InteropServices;

namespace BetterGI.Build;

/// <summary>Identify hard links without reading large CUDA binaries during release cleanup.</summary>
public static class ReleaseFileIdentity
{
    /// <summary>FILE_ID_INFO returned by Windows for one open file.</summary>
    [StructLayout(LayoutKind.Sequential)]
    private struct Identity
    {
        /// <summary>Volume containing the file.</summary>
        public ulong Volume;

        /// <summary>Lower half of the file's 128-bit identifier.</summary>
        public ulong Low;

        /// <summary>Upper half of the file's 128-bit identifier.</summary>
        public ulong High;
    }

    /// <summary>Ask Windows for file metadata.</summary>
    [DllImport("kernel32.dll", ExactSpelling = true)]
    private static extern bool GetFileInformationByHandleEx(SafeFileHandle file, int kind, out Identity identity, int size);

    /// <summary>Return a common key for hard links, or an empty key if Windows did not supply an identity.</summary>
    public static string Read(string path)
    {
        const int fileIdInfo = 18;
        using var handle = File.OpenHandle(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        return GetFileInformationByHandleEx(handle, fileIdInfo, out var id, Marshal.SizeOf<Identity>())
            && (id.Low != 0 || id.High != 0)
            ? $"{id.Volume:X16}-{id.High:X16}{id.Low:X16}"
            : string.Empty;
    }
}
