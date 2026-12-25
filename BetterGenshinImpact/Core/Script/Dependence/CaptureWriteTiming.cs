using System;
using System.Collections.Generic;
using System.Diagnostics;
using Newtonsoft.Json;

namespace BetterGenshinImpact.Core.Script.Dependence;

/// <summary>Distinguish a slow screenshot from slow game recognition in an observation receipt.</summary>
internal sealed class CaptureWriteTiming
{
    /// <summary>Include time spent waiting for a worker.</summary>
    private readonly long _start = Stopwatch.GetTimestamp();

    /// <summary>A few named steps per image, kept only for the duration of that write.</summary>
    private readonly List<(string Name, long End)> _steps = new(10);

    /// <summary>Record without formatting on the capture path.</summary>
    internal void Finished(string step) => _steps.Add((step, Stopwatch.GetTimestamp()));

    /// <summary>Return the outcome and elapsed milliseconds, without paths or image contents.</summary>
    internal string Report(bool saved)
    {
        Finished("completion");
        var times = new Dictionary<string, double>(_steps.Count);
        var start = _start;
        foreach (var (name, end) in _steps)
        {
            times[name] = Math.Round(Stopwatch.GetElapsedTime(start, end).TotalMilliseconds, 3);
            start = end;
        }
        return JsonConvert.SerializeObject(new { saved, elapsedMs = times });
    }
}
