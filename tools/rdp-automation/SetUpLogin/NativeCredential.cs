using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

namespace BetterGI.LoginSetup;

/// <summary>Native Unicode layout for CredWriteW.</summary>
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
internal struct NativeCredential
{
    /// <summary>Optional storage and user-name flags.</summary>
    internal uint Flags;

    /// <summary>Windows credential type.</summary>
    internal uint Type;

    /// <summary>Account-specific vault entry.</summary>
    internal string TargetName;

    /// <summary>Optional Unicode comment.</summary>
    internal nint Comment;

    /// <summary>Last written time supplied by Windows.</summary>
    internal FILETIME Written;

    /// <summary>Size in bytes, excluding the null terminator.</summary>
    internal uint BlobSize;

    /// <summary>Native UTF-16 secret buffer owned and cleared by the caller.</summary>
    internal nint Blob;

    /// <summary>Whether the credential survives sign-out.</summary>
    internal uint Persist;

    /// <summary>Number of optional attributes.</summary>
    internal uint AttributeCount;

    /// <summary>Pointer to optional attributes.</summary>
    internal nint Attributes;

    /// <summary>Optional alternative target.</summary>
    internal nint Alias;

    /// <summary>Canonical Windows logon name.</summary>
    internal string UserName;
}
