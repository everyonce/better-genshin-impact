using System;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using BetterGenshinImpact.Pulonia.Models;
using Newtonsoft.Json.Linq;
using Newtonsoft.Json;

namespace BetterGenshinImpact.Pulonia.Services;

/// <summary>主程序的运行调度状态 <c>User/Pulonia/schedule.json</c>。</summary>
public sealed partial class PuloniaTaskStore
{
    /// <summary>运行调度状态的文件名。</summary>
    internal const string RunScheduleFileName = "schedule.json";

    /// <summary>运行调度状态的完整路径。</summary>
    internal string RunSchedulePath => Path.Combine(RootDirectory, RunScheduleFileName);

    /// <summary>
    /// 读取运行调度状态。正式文件损坏时用备份。
    /// </summary>
    /// <param name="ct">取消令牌</param>
    /// <returns>状态，还没有保存过或都读不出时为 null；读取有问题时的说明，正常时为 null</returns>
    public async Task<(PuloniaRunScheduleState? State, string? Problem)> LoadRunScheduleAsync(CancellationToken ct = default)
    {
        // Do not launch scheduled jobs over a shared queue that still has unresolved work.
        await ReadSharedSequenceAsync(ct).ConfigureAwait(false);
        string? problem = null;
        foreach (var path in new[] { RunSchedulePath, RunSchedulePath + ".bak" })
        {
            try
            {
                if (await ReadIfExistsAsync(path, ct).ConfigureAwait(false) is { } json)
                    return (ReadRunSchedule(json), problem);
            }
            catch (Exception ex) when (ex is JsonException or PuloniaTaskValidationException)
            {
                problem ??= ex.Message;
            }
        }
        return (null, problem);
    }

    /// <summary>保存运行调度状态，上一版保留为备份。只由主程序写入，由调用方保证先后顺序。</summary>
    /// <param name="json">序列化后的状态</param>
    /// <param name="ct">取消令牌</param>
    public Task SaveRunScheduleAsync(string json, CancellationToken ct = default) => WriteAtomicallyAsync(RunSchedulePath, json, ct);

    /// <summary>读取并校验运行调度状态。</summary>
    private static PuloniaRunScheduleState ReadRunSchedule(string json)
    {
        var state = PuloniaTaskJson.Read<PuloniaRunScheduleState>(json, RequireSupportedSchedule);
        if (state.Triggers.GroupBy(item => (item.PlanId, item.TriggerId)).Any(group => group.Count() > 1))
            throw new PuloniaTaskValidationException(RunScheduleFileName, "触发器进度重复。");
        foreach (var run in state.Groups.SelectMany(group => group.Runs))
        {
            PuloniaTaskValidator.ValidateId(run.RunId, RunScheduleFileName);
            PuloniaTaskValidator.ValidateId(run.AccountId, RunScheduleFileName);
        }
        return state;
    }

    /// <summary>
    /// Check the version before deserializing jobs. New fields in a future version
    /// must never be mistaken for corruption and replaced with an older backup.
    /// </summary>
    private static void RequireSupportedSchedule(JObject header)
    {
        var supported = PuloniaRunScheduleState.CurrentSchemaVersion;
        foreach (var property in header.Properties())
        {
            if (!string.Equals(property.Name, "schema_version", StringComparison.OrdinalIgnoreCase)) continue;
            if (property.Value.Type == JTokenType.Integer && JToken.DeepEquals(property.Value, new JValue(supported))) continue;
            var format = property.Value.Type == JTokenType.Integer ? property.Value.ToString(Formatting.None) : "unknown";
            if (format.Length > 10) format = "unknown";
            throw new NotSupportedException(
                $"This version of BetterGI reads schedule format {supported}. " +
                $"The saved {RunScheduleFileName} uses format {format}. Its jobs and backup have been kept.");
        }
    }
}
