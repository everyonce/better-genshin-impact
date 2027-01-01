using System;
using System.Linq;
using System.Net;
using System.Net.Sockets;

namespace BetterGenshinImpact.GameTask.AutoCombo.ComboBuild;

/// <summary>Validates Auto Combo's OpenAI-compatible endpoint transport boundary.</summary>
public static class AutoComboEndpointValidator
{
    /// <summary>
    /// Returns a user-facing validation error, or null when allowed. The resolver overload keeps DNS policy
    /// deterministic in tests and requires every resolved address to be private or loopback.
    /// </summary>
    public static string? GetValidationError(
        Uri endpoint,
        out bool isPrivateOrLoopback,
        Func<string, IPAddress[]>? resolveHost = null)
    {
        isPrivateOrLoopback = false;
        if (!endpoint.IsAbsoluteUri)
        {
            return "an absolute HTTP or HTTPS URL is required";
        }
        if (!string.IsNullOrEmpty(endpoint.UserInfo))
        {
            return "the URL contains credentials that belong in the API key field";
        }

        if (endpoint.Scheme == Uri.UriSchemeHttps)
        {
            // HTTPS is accepted without DNS lookups so public endpoints remain usable offline at validation time.
            if (IPAddress.TryParse(endpoint.DnsSafeHost.Trim('[', ']'), out var httpsLiteral))
            {
                isPrivateOrLoopback = IsPrivateOrLoopback(httpsLiteral);
            }
            else
            {
                isPrivateOrLoopback = string.Equals(endpoint.Host, "localhost", StringComparison.OrdinalIgnoreCase);
            }
            return null;
        }

        if (endpoint.Scheme != Uri.UriSchemeHttp)
        {
            return "only HTTPS or private-network HTTP URLs are supported";
        }

        if (IPAddress.TryParse(endpoint.DnsSafeHost.Trim('[', ']'), out var literal))
        {
            isPrivateOrLoopback = IsPrivateOrLoopback(literal);
            return isPrivateOrLoopback ? null : "HTTP is allowed only for loopback or private LAN addresses";
        }

        if (string.Equals(endpoint.Host, "localhost", StringComparison.OrdinalIgnoreCase))
        {
            isPrivateOrLoopback = true;
            return null;
        }

        IPAddress[] addresses;
        try
        {
            addresses = (resolveHost ?? Dns.GetHostAddresses)(endpoint.DnsSafeHost);
        }
        catch (Exception ex) when (ex is SocketException or ArgumentException)
        {
            return $"could not resolve host '{endpoint.DnsSafeHost}' to verify that HTTP stays on a private LAN ({ex.Message})";
        }

        if (addresses.Length == 0)
        {
            return $"host '{endpoint.DnsSafeHost}' did not resolve to an address on your private network";
        }

        isPrivateOrLoopback = addresses.All(IsPrivateOrLoopback);
        return isPrivateOrLoopback
            ? null
            : $"host '{endpoint.DnsSafeHost}' resolves to a non-private address; HTTP is allowed only for loopback or private LAN addresses";
    }

    private static bool IsPrivateOrLoopback(IPAddress address)
    {
        if (address.IsIPv4MappedToIPv6)
        {
            address = address.MapToIPv4();
        }

        if (IPAddress.IsLoopback(address))
        {
            return true;
        }

        var bytes = address.GetAddressBytes();
        if (address.AddressFamily == AddressFamily.InterNetwork)
        {
            return bytes[0] == 10 ||
                   (bytes[0] == 172 && bytes[1] >= 16 && bytes[1] <= 31) ||
                   (bytes[0] == 192 && bytes[1] == 168);
        }

        return address.AddressFamily == AddressFamily.InterNetworkV6 &&
               (bytes[0] & 0xFE) == 0xFC; // Unique Local Address fc00::/7
    }
}
