using System;
using System.IO;
using BetterGenshinImpact.Core.Config;
using BetterGenshinImpact.GameTask.MapMask.Track;
using Microsoft.Extensions.Logging.Abstractions;

namespace BetterGenshinImpact.EnglishTest;

/// <summary>
/// Creates an isolated recorder for each test. The dispatcher shares its
/// recorder with the map trigger, so the test owns its lifetime.
/// </summary>
internal static class DispatcherTestRecorder
{
    /// <summary>Use the test’s config and keep recordings outside the user's map directory.</summary>
    internal static MapTrackRecorder Create(AllConfig config) =>
        new(config, Path.Combine(Path.GetTempPath(), "BetterGI.DispatcherTests", Path.GetRandomFileName()),
            TimeProvider.System, NullLogger<MapTrackRecorder>.Instance);
}
