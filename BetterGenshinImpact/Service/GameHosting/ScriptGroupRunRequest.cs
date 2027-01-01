using System.Collections.Generic;
using System.Text.Json.Serialization;

namespace BetterGenshinImpact.Service.GameHosting;

/// <summary>
/// 让后台进程连续执行旧调度器的配置组。
/// </summary>
/// <param name="Names">配置组名称，按顺序执行</param>
/// <param name="Loop">是否循环执行</param>
public sealed record ScriptGroupRunRequest(IReadOnlyList<string> Names, bool Loop)
{
    /// <summary>无人值守执行时，每个名称必须唯一匹配，不能跳过缺失的配置组。</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool RequireExactNames { get; init; }
}
