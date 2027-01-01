using System;
using System.IO;
using System.Text.RegularExpressions;

namespace BetterGenshinImpact.Service.Instance;

/// <summary>Bound cross-build operations to the user's numbered BetterGI releases.</summary>
internal static class PortableRelease
{
    /// <summary>Require existing local releases under the same staging root.</summary>
    internal static void CheckPair(string current, string target)
    {
        var currentRelease = Directory.GetParent(current)
            ?? throw new InvalidOperationException("Current installation has no release directory.");
        var artifactRoot = currentRelease.Parent
            ?? throw new InvalidOperationException("Current installation has no staging root.");
        var targetRelease = Directory.GetParent(target);
        if (!string.Equals(Path.GetFileName(current), "BetterGI-English-win-x64", StringComparison.OrdinalIgnoreCase)
            || !Regex.IsMatch(currentRelease.Name, @"^release-r[0-9]+$", RegexOptions.CultureInvariant)
            || !string.Equals(Path.GetFileName(target), "BetterGI-English-win-x64", StringComparison.OrdinalIgnoreCase)
            || targetRelease?.Parent is null
            || !Regex.IsMatch(targetRelease.Name, @"^release-r[0-9]+$", RegexOptions.CultureInvariant)
            || !string.Equals(targetRelease.Parent.FullName, artifactRoot.FullName, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Expected this installation or a sibling numbered portable release.");

        // Resolve no links: the target must stay in the explicitly selected local staging tree.
        RequireLocalDirectory(current);
        RequireLocalDirectory(target);
    }

    /// <summary>Reject network paths and junctions on the way to either executable.</summary>
    private static void RequireLocalDirectory(string path)
    {
        var root = Path.GetPathRoot(path);
        if (!Path.IsPathFullyQualified(path) || path.StartsWith(@"\\", StringComparison.Ordinal) ||
            string.IsNullOrEmpty(root) || new DriveInfo(root).DriveType == DriveType.Network)
        {
            throw new InvalidOperationException("The release must be on a local drive.");
        }

        for (var directory = new DirectoryInfo(path); directory is not null; directory = directory.Parent)
        {
            if (!directory.Exists || directory.Attributes.HasFlag(FileAttributes.ReparsePoint))
                throw new InvalidOperationException("A release directory is missing or contains a filesystem link.");
        }
    }
}
