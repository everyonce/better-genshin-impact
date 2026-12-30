using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security;
using System.Security.Principal;
using BetterGenshinImpact.Service.ChildSession;
using Microsoft.Win32.SafeHandles;

namespace BetterGI.LoginSetup;

/// <summary>Verify the entered secret with Windows before passing it to Credential Manager.</summary>
internal static class VerifiedLogin
{
    /// <summary>Ask Windows to authenticate the same credential the child desktop needs.</summary>
    [DllImport("advapi32.dll", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool LogonUserW(string user, string domain, nint password,
        uint type, uint provider, out SafeAccessTokenHandle token);

    /// <summary>Store a generic credential in the current user's vault.</summary>
    [DllImport("advapi32.dll", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredWriteW(in NativeCredential credential, uint flags);

    /// <summary>Never persist a password that has not authenticated this exact account.</summary>
    public static void Save(WindowsIdentity owner, SecureString password)
    {
        var account = owner.Name.Split('\\');
        if (account.Length != 2 || password.Length is 0 or > 1280)
            throw new ArgumentException("Expected an account name and a nonempty Windows password.");

        // Allocate a native Unicode buffer only for the two Windows calls below.
        var buffer = Marshal.SecureStringToGlobalAllocUnicode(password);
        try
        {
            const uint interactiveLogon = 2;
            var valid = LogonUserW(account[1], account[0], buffer, interactiveLogon, 0, out var token);
            var error = Marshal.GetLastPInvokeError();
            using (token)
            {
                if (!valid) throw new Win32Exception(error);
                using var authenticated = new WindowsIdentity(token.DangerousGetHandle());
                if (owner.User is null || !owner.User.Equals(authenticated.User))
                    throw new SecurityException("Windows returned a different account.");

                // Target a separate vault entry. Never touch the original saved login.
                var credential = new NativeCredential
                {
                    Type = 1, // CRED_TYPE_GENERIC
                    Persist = 2, // CRED_PERSIST_LOCAL_MACHINE
                    TargetName = VerifiedLoginTarget.ForUser(owner),
                    UserName = owner.Name,
                    Blob = buffer,
                    BlobSize = (uint)password.Length * sizeof(char)
                };
                if (!CredWriteW(in credential, 0))
                    throw new Win32Exception(Marshal.GetLastPInvokeError());
            }
        }
        finally
        {
            Marshal.ZeroFreeGlobalAllocUnicode(buffer);
        }
    }
}
