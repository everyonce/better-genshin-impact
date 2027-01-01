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

    /// <summary>True only for the read-ahead arm of an explicitly requested comparison.</summary>
    internal bool ReadAhead { get; init; }

    /// <summary>Tracks where rotation spends its time without double counting total write time.</summary>
    private readonly Dictionary<string, long> _rotationTicks = new();

    /// <summary>Number of pairs considered for retirement, including files found busy or changed.</summary>
    internal int RetirementAttempts { get; set; }

    /// <summary>Accumulate across pairs. Advance the caller's timestamp to the next operation.</summary>
    internal void MarkRotation(string operation, ref long start)
    {
        long end = Stopwatch.GetTimestamp();
        _rotationTicks[operation] = _rotationTicks.GetValueOrDefault(operation) + (end - start);
        start = end;
    }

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
        // Rotation details overlap elapsedMs.rotation and are deliberately reported separately.
        var rotation = new Dictionary<string, double>(_rotationTicks.Count);
        foreach (var (name, ticks) in _rotationTicks)
            rotation[name] = Math.Round(1000d * ticks / Stopwatch.Frequency, 3);
        return JsonConvert.SerializeObject(new
        {
            saved,
            elapsedMs = times,
            retention = new { readAhead = ReadAhead, attempts = RetirementAttempts, ms = rotation }
        });
    }
}
