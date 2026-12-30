using System;
using System.Security.Principal;

namespace BetterGenshinImpact.Service.ChildSession;

/// <summary>The app and the unelevated setup tool use the same account-scoped target.</summary>
internal static class VerifiedLoginTarget
{
    /// <summary>Address only the verified login for the Windows account running this process.</summary>
    public static string ForUser(WindowsIdentity identity)
    {
        var sid = identity.User ?? throw new InvalidOperationException("No Windows account SID.");
        return $"BetterGI/VerifiedRdp/{sid.Value}";
    }
}
